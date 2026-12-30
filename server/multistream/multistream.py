"""VortexDQ multistream service (127.0.0.1:5077).

Studio sends one stream to the media server (MediaMTX). This service copies it to every platform
the user picked. MediaMTX and its settings are not changed.

  POST   /v1/multistream/sessions   {display, targets: [{name, url, platform}], shift}  account token
  POST   /v1/multistream/switch     take over the stream of another device  account token
  GET    /v1/multistream/live       whether there is one to take over        account token
  GET    /v1/multistream/session    state of the stream and each target  session token
  DELETE /v1/multistream/session                                        session token

Stream Shift: a stream that was started with `shift` can move to another device of the same account.
The new device gets a session with the same targets. The old one keeps streaming until the picture
of the new one arrives.

The target addresses contain stream keys. They are only kept in memory, are gone when the session
ends, and are never logged.
"""
import hashlib
import json
import os
import re
import secrets
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

ENV = os.environ.get
PORT = int(ENV("MULTISTREAM_PORT", "5077"))
ACCOUNTS = ENV("MULTISTREAM_ACCOUNTS", "http://127.0.0.1:5080")
MEDIA_API = ENV("MULTISTREAM_MEDIA_API", "http://127.0.0.1:9997")
MEDIA_RTMP = ENV("MULTISTREAM_MEDIA_RTMP", "rtmp://127.0.0.1:1935")
PUBLIC_RTMP = ENV("MULTISTREAM_PUBLIC_RTMP", "rtmp://srt.vortexdq.com:1935/")
CA_FILE = ENV("MULTISTREAM_CA_FILE", "/etc/ssl/certs/ca-certificates.crt")
USAGE_FILE = os.path.join(ENV("STATE_DIRECTORY", "."), "usage.json")

# Limits, so a few people can't use up the connection of the server
MAX_TARGETS = int(ENV("MULTISTREAM_MAX_TARGETS", "4"))  # per stream
MAX_TOTAL_TARGETS = int(ENV("MULTISTREAM_MAX_TOTAL_TARGETS", "24"))  # everyone together
MAX_KBPS = int(ENV("MULTISTREAM_MAX_KBPS", "10000"))
PLATFORM_KBPS = {"kick": 8200}  # Kick cuts off a stream above 8.5 Mbps
DAILY_GB = float(ENV("MULTISTREAM_DAILY_GB", "150"))  # sent to platforms, per user

START_TIMEOUT = float(ENV("MULTISTREAM_START_TIMEOUT", "300"))
LOST_TIMEOUT = float(ENV("MULTISTREAM_LOST_TIMEOUT", "90"))
MAX_SESSION = 12 * 3600
STALL_TIMEOUT = 25
MAX_FAILURES = int(ENV("MULTISTREAM_MAX_FAILURES", "8"))

# Only addresses that belong to streaming platforms. Anything else would let someone aim our
# bandwidth at a victim, or reach services inside this server.
ALLOWED_HOSTS = tuple(
    ENV(
        "MULTISTREAM_HOSTS",
        "twitch.tv,contribute.live-video.net,global-contribute.live-video.net,stream.kick.com,"
        "rtmp.youtube.com,rtmps.youtube.com,"
        "live-api-s.facebook.com,rtmp-api.facebook.com,edgetee-upload.instagram.com,"
        "live-upload.instagram.com,tiktokcdn.com,tiktokcdn-us.com,tiktokcdn-eu.com,"
        "pscp.tv,trovo.live,dlive.tv,rumble.com",
    ).split(",")
)


ALLOWED_PORTS = (None, *map(int, ENV("MULTISTREAM_PORTS", "443,1935").split(",")))


class Refused(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def log(text):
    print(text, flush=True)


def check_target(target):
    name = target.get("name") if isinstance(target, dict) else None
    url = target.get("url") if isinstance(target, dict) else None
    if not isinstance(name, str) or not 0 < len(name) <= 60 or not isinstance(url, str):
        raise Refused(400, "invalid_target", "A destination is incomplete.")
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        parts, port = None, None
    host = (parts.hostname or "").rstrip(".") if parts else ""
    if (
        len(url) > 1024
        or not re.fullmatch(r"[!-~]+", url)
        or "\\" in url
        or not parts
        or parts.scheme not in ("rtmp", "rtmps")
        or "@" in parts.netloc
        or port not in ALLOWED_PORTS
        or len(parts.path) < 3
    ):
        raise Refused(400, "invalid_target", f"The address or stream key of {name} is not valid.")
    if not any(host == allowed or host.endswith("." + allowed) for allowed in ALLOWED_HOSTS):
        raise Refused(400, "unknown_platform", f"Multistreaming to {name} is not supported.")
    platform = target.get("platform")
    if not isinstance(platform, str) or not re.fullmatch(r"[a-z]{1,20}", platform):
        platform = "relay"
    return Target(name, url, platform)


def call(url, body=None, headers=None, timeout=5):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(
        url, data=data, headers={"Content-Type": "application/json", **(headers or {})}
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read() or b"null")


class Usage:
    """Bytes sent per user today. Holds no keys, so it can be on disk."""

    def __init__(self):
        self.day, self.rooms, self.saved = "", {}, 0.0
        try:
            with open(USAGE_FILE, encoding="utf-8") as file:
                data = json.load(file)
            self.day, self.rooms = data["day"], data["rooms"]
        except (OSError, ValueError, KeyError):
            pass
        self.roll()

    def roll(self):
        today = time.strftime("%Y-%m-%d", time.gmtime())
        if today != self.day:
            self.day, self.rooms = today, {}

    def add(self, room, amount):
        self.roll()
        self.rooms[room] = self.rooms.get(room, 0) + amount

    def is_used_up(self, room):
        self.roll()
        return self.rooms.get(room, 0) >= DAILY_GB * 1e9

    def save(self, force=False):
        if not force and time.monotonic() - self.saved < 30:
            return
        self.saved = time.monotonic()
        try:
            with open(USAGE_FILE + ".new", "w", encoding="utf-8") as file:
                json.dump({"day": self.day, "rooms": self.rooms}, file)
            os.replace(USAGE_FILE + ".new", USAGE_FILE)
        except OSError as error:
            log(f"usage could not be saved: {error.strerror}")


PUSH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "push.py")


class Target:
    def __init__(self, name, url, platform="relay"):
        self.name, self.url, self.platform = name, url, platform
        self.state = "waiting"  # waiting, connecting, live, retrying, failed
        self.process = None
        self.reason = ""  # why it failed: unreachable, certificate or refused
        self.failures = 0
        self.drops = 0  # times it was cut off after it worked
        self.kbps = 0
        self.retry_at = 0.0
        self.started = self.heard = 0.0

    def start(self, source_url):
        self.process = subprocess.Popen(
            [sys.executable, "-I", "-B", PUSH],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env={"PATH": "/usr/bin:/bin"},
        )
        self.started = self.heard = time.monotonic()
        self.state = "retrying" if self.failures else "connecting"
        process = self.process
        try:
            process.stdin.write(f"{source_url}\n{self.url}\n{CA_FILE}\n".encode())
            process.stdin.close()
        except OSError:
            pass  # It ended already, which `check` will see
        threading.Thread(target=self.listen, args=(process,), daemon=True).start()

    def listen(self, process):
        for line in process.stdout:
            if self.process is not process:
                continue
            word = line.decode().strip()
            if word == "sending":
                self.heard = time.monotonic()
            elif word in ("unreachable", "certificate", "refused"):
                self.reason = word
            elif re.fullmatch(r"end (source|target) \d+ \d+ \w+", word):
                _, side, seconds, kbps, error = word.split()
                self.kbps = int(kbps)
                log(f"{self.platform}: {side} ended it after {seconds} s at {kbps} kbps ({error})")
        process.stdout.close()

    def check(self):
        now = time.monotonic()
        if self.process.poll() is None:
            if now - self.heard > STALL_TIMEOUT:
                self.process.kill()
            elif self.heard - self.started > 6:
                # Platforms accept a wrong key at first and hang up a moment later
                self.state, self.failures, self.reason = "live", 0, ""
            return
        self.process.wait()
        self.process = None
        if self.state == "live":
            self.drops += 1
            limit = PLATFORM_KBPS.get(self.platform)
            if limit and self.kbps > limit:
                self.reason = "bitrate"
        self.failures += 1
        self.state = "failed" if self.failures >= MAX_FAILURES else "retrying"
        self.retry_at = now + min(30, 2**self.failures)

    def stop(self):
        process, self.process = self.process, None
        if process:
            process.kill()
            process.wait()


class Session:
    def __init__(self, room, display, path, read_token, targets, shift=False, previous=None):
        self.room, self.display, self.path = room, display, path
        self.source = f"{MEDIA_RTMP}/{path}?user=multistream&pass={read_token}"
        self.targets = targets
        self.shift = shift
        self.previous = previous  # the session this one takes over from
        self.state, self.reason = "waiting", ""
        self.created = self.seen = time.monotonic()
        self.received = None
        self.rates = []

    def end(self, reason):
        if self.state == "ended":
            return
        for target in self.targets:
            target.stop()
            target.url = ""
        self.source = ""
        self.previous = None
        self.state, self.reason, self.seen = "ended", reason, time.monotonic()
        log(f"session {self.path} ended: {reason}")

    def view(self):
        return {
            "state": self.state,
            "reason": self.reason,
            "targets": [
                {"name": t.name, "state": t.state, "reason": t.reason, "drops": t.drops}
                for t in self.targets
            ],
        }


class Multistream:
    def __init__(self):
        self.lock = threading.RLock()
        self.sessions = {}  # hash of the session token -> session
        self.usage = Usage()
        self.rooms = {}  # hash of an account token -> (until, room)
        self.last_tick = time.monotonic()

    def active(self):
        return [s for s in self.sessions.values() if s.state != "ended"]

    def create(self, authorization, address, body):
        display = body.get("display")
        targets = body.get("targets")
        if display not in ("horizontal", "vertical") or not isinstance(targets, list) or not targets:
            raise Refused(400, "invalid_request", "Pick at least one destination.")
        if len(targets) > MAX_TARGETS:
            raise Refused(
                400, "too_many_targets", f"You can stream to {MAX_TARGETS} destinations at a time."
            )
        targets = [check_target(target) for target in targets]

        room, path, publish, read = self.credentials(authorization, address)
        with self.lock:
            # A new stream replaces the previous one, for example after Studio crashed
            old = [s for s in self.active() if s.room == room and s.display == display]
            self.check_limits(room, old, len(targets))
            for session in old:
                session.end("replaced")
            return self.open(
                Session(room, display, path, read, targets, body.get("shift") is True), publish
            )

    def switch(self, authorization, address):
        """Starts taking over the stream of another device"""
        room, path, publish, read = self.credentials(authorization, address)
        with self.lock:
            live = self.shiftable(room)
            if not live:
                raise Refused(404, "not_live", "There is no stream to switch to this device.")
            # Someone who tries again, or a third device
            for session in self.active():
                if session.previous is live:
                    session.end("replaced")
            self.check_limits(room, [live], len(live.targets))
            targets = [Target(t.name, t.url, t.platform) for t in live.targets]
            return self.open(
                Session(room, live.display, path, read, targets, True, live), publish
            )

    def live(self, authorization, address):
        key = digest(authorization)
        now = time.monotonic()
        with self.lock:
            self.rooms = {k: v for k, v in self.rooms.items() if v[0] > now}
            known = self.rooms.get(key)
        if known:
            room = known[1]
        else:
            room = self.credentials(authorization, address)[0]
            with self.lock:
                self.rooms[key] = (now + 300, room)
        with self.lock:
            session = self.shiftable(room)
            targets = session.targets if session else []
            return {
                "isLive": bool(session),
                "targets": [{"name": t.name, "platform": t.platform} for t in targets],
            }

    def shiftable(self, room):
        return next(
            (s for s in self.active() if s.room == room and s.shift and s.state == "live"), None
        )

    def check_limits(self, room, old, count):
        if self.usage.is_used_up(room):
            raise Refused(
                429, "daily_limit", "You have used up multistreaming for today. Try again tomorrow."
            )
        # One that takes over does not add targets, it gets those of the other
        others = [s for s in self.active() if s not in old and not s.previous]
        if sum(len(s.targets) for s in others) + count > MAX_TOTAL_TARGETS:
            raise Refused(503, "busy", "Multistreaming is full right now. Try again later.")

    def credentials(self, authorization, address):
        """Checks who this is, and gets tokens that are only valid for one stream"""
        name = "ms" + secrets.token_hex(6)
        try:
            answer = call(
                ACCOUNTS + "/v1/media/credentials",
                {"streams": [{"name": name, "action": a} for a in ("publish", "read")]},
                {"Authorization": authorization, "X-Forwarded-For": address},
            )
        except urllib.error.HTTPError as error:
            if error.code == 401:
                raise Refused(401, "unauthorized", "Sign in again.") from None
            raise Refused(503, "unavailable", "Multistreaming is not available right now.") from None
        except (OSError, ValueError):
            raise Refused(503, "unavailable", "Multistreaming is not available right now.") from None
        publish, read = answer["credentials"]
        return answer["room"], publish["name"], publish["token"], read["token"]

    def open(self, session, publish_token):
        token = secrets.token_urlsafe(32)
        self.sessions[digest(token)] = session
        log(f"session {session.path} created with {len(session.targets)} targets")
        return {
            "token": token,
            "server": PUBLIC_RTMP,
            "key": f"{session.path}?user=studio&pass={publish_token}",
            "maxKbps": MAX_KBPS,
        }

    def find(self, token):
        session = self.sessions.get(digest(token))
        if not session:
            raise Refused(404, "not_found", "This multistream has ended.")
        return session

    def tick(self):
        with self.lock:
            sessions = self.active()
        paths = {}
        if sessions:
            try:
                items = call(MEDIA_API + "/v3/paths/list?itemsPerPage=1000")["items"]
                paths = {item["name"]: item for item in items if item.get("ready")}
            except (OSError, ValueError, KeyError):
                return  # Running copies go on without the API
        now = time.monotonic()
        with self.lock:
            elapsed = max(0.5, now - self.last_tick)
            self.last_tick = now
            for session in self.active():
                self.update(session, paths.get(session.path), now, elapsed)
            for key, session in list(self.sessions.items()):
                if session.state == "ended" and now - session.seen > 600:
                    del self.sessions[key]
            self.usage.save()

    def update(self, session, path, now, elapsed):
        if now - session.created > MAX_SESSION:
            return session.end("too_long")
        if not path:
            for target in session.targets:
                if target.process and target.process.poll() is not None:
                    target.stop()
                    target.state = "waiting"
            session.received = None
            if session.state == "waiting":
                if now - session.created > START_TIMEOUT:
                    session.end("not_started")
            elif now - session.seen > LOST_TIMEOUT:
                session.end("stopped")
            return None

        if session.previous:
            # The picture of the new device is here, so the platforms can get that one
            session.previous.end("moved")
            session.previous = None
        session.state, session.seen = "live", now
        received = path.get("bytesReceived", 0)
        if session.received is not None and received >= session.received:
            amount = received - session.received
            running = sum(1 for t in session.targets if t.process)
            self.usage.add(session.room, amount * running)
            session.rates = (session.rates + [amount * 8 / 1000 / elapsed])[-20:]
        session.received = received

        # An average, because a stream may go over it for a moment
        if len(session.rates) == 20 and sum(session.rates) / 20 > MAX_KBPS * 1.15:
            return session.end("bitrate")
        if self.usage.is_used_up(session.room):
            return session.end("daily_limit")

        for target in session.targets:
            if target.process:
                target.check()
            elif target.state != "failed" and now >= target.retry_at:
                target.start(session.source)
        return None

    def run(self):
        while True:
            try:
                self.tick()
            except Exception as error:  # Keep the other streams going. Type only: no addresses.
                log(f"tick failed: {type(error).__name__}")
            time.sleep(1)

    def close(self):
        with self.lock:
            for session in self.active():
                session.end("restart")
            self.usage.save(force=True)


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


class Handler(BaseHTTPRequestHandler):
    server_version = "vdq-multistream"
    sys_version = ""
    timeout = 15
    service = None

    def log_message(self, *args):
        pass

    def reply(self, status, body=None):
        data = b"" if body is None else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def handle_request(self, action):
        try:
            self.reply(*action())
        except Refused as refused:
            self.reply(refused.status, {"code": refused.code, "message": refused.message})
        except (KeyError, TypeError, ValueError) as error:
            log(f"request failed: {type(error).__name__}")
            self.reply(400, {"code": "invalid_request", "message": "The request is not valid."})

    def bearer(self):
        header = self.headers.get("Authorization", "")
        if not header.startswith("Bearer "):
            raise Refused(401, "unauthorized", "Sign in again.")
        return header[7:].strip()

    def do_POST(self):
        def action():
            address = self.headers.get("X-Forwarded-For", "127.0.0.1")
            if self.path == "/v1/multistream/switch":
                return 201, self.service.switch("Bearer " + self.bearer(), address)
            if self.path != "/v1/multistream/sessions":
                raise Refused(404, "not_found", "Not found.")
            token = self.bearer()
            length = int(self.headers.get("Content-Length") or 0)
            if not 0 < length <= 16384:
                raise Refused(400, "invalid_request", "The request is not valid.")
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise Refused(400, "invalid_request", "The request is not valid.")
            return 201, self.service.create("Bearer " + token, address, body)

        self.handle_request(action)

    def do_GET(self):
        def action():
            if self.path == "/healthz":
                return 200, {"status": "ok"}
            if self.path == "/v1/multistream/live":
                address = self.headers.get("X-Forwarded-For", "127.0.0.1")
                return 200, self.service.live("Bearer " + self.bearer(), address)
            if self.path != "/v1/multistream/session":
                raise Refused(404, "not_found", "Not found.")
            with self.service.lock:
                return 200, self.service.find(self.bearer()).view()

        self.handle_request(action)

    def do_DELETE(self):
        def action():
            if self.path != "/v1/multistream/session":
                raise Refused(404, "not_found", "Not found.")
            with self.service.lock:
                self.service.find(self.bearer()).end("stopped")
            return 200, {"status": "stopped"}

        self.handle_request(action)


def main():
    service = Handler.service = Multistream()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.daemon_threads = True
    threading.Thread(target=service.run, daemon=True).start()

    def stop(*_):
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    log(f"listening on 127.0.0.1:{PORT}")
    server.serve_forever()
    service.close()


if __name__ == "__main__":
    main()
