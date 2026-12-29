"""Kick for VortexDQ Studio (127.0.0.1:5079).

  POST /token     finishes a sign-in or renews it. Kick wants the app's secret for that, and a
                  secret can not be inside an app that everyone can download.
  POST /webhook   Kick sends chat, follows, subscriptions and gifts here
  GET  /events    Studio listens here for its own channel, with the user's Kick token

Tokens and messages only pass through: nothing is stored or logged. Kick is asked for the events of
a channel while its Studio is listening, and told to stop a minute after it is gone.
"""
import base64
import hashlib
import json
import os
import queue
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ENV = os.environ.get
PORT = int(ENV("KICK_PORT", "5079"))
CLIENT_ID, CLIENT_SECRET = ENV("KICK_CLIENT_ID", ""), ENV("KICK_CLIENT_SECRET", "")
ID, API = ENV("KICK_ID", "https://id.kick.com"), ENV("KICK_API", "https://api.kick.com/public/v1")
REDIRECT = "http://localhost:17595/callback"
EVENTS = (
    "chat.message.sent", "channel.followed", "channel.subscription.new",
    "channel.subscription.renewal", "channel.subscription.gifts", "kicks.gifted",
)
MAX_LISTENERS, MAX_PER_CHANNEL = 400, 3
LINGER = float(ENV("KICK_LINGER", "60"))
PING = 20
MAX_AGE = 600  # seconds an event may be old
SAFE = re.compile(r"[\x21-\x7e]{1,4096}")


class Refused(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status, self.message = status, message


def call(url, token=None, form=None, body=None, method=None):
    headers = {"Accept": "application/json", "User-Agent": "VortexDQ-Studio"}
    data = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if form is not None:
        data = urllib.parse.urlencode(form).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=12) as response:
            text = response.read(1 << 20)
            return json.loads(text) if text else {}
    except urllib.error.HTTPError as error:
        # Kick's own words are not passed on, they could hold what was sent
        status = error.code if error.code in (400, 401, 403, 429) else 502
        raise Refused(status, f"Kick answered {error.code}") from None
    except (OSError, ValueError):
        raise Refused(502, "Kick can not be reached") from None


def exchange(data):
    """Only for our own app: the redirect is fixed, and the client is always us."""
    form = {"client_id": CLIENT_ID, "client_secret": CLIENT_SECRET}
    wanted = {
        "authorization_code": ("code", "code_verifier"),
        "refresh_token": ("refresh_token",),
    }.get(data.get("grant_type"))
    if not wanted:
        raise Refused(400, "Unknown grant type")
    form["grant_type"] = data["grant_type"]
    if data["grant_type"] == "authorization_code":
        form["redirect_uri"] = REDIRECT
    for name in wanted:
        value = data.get(name)
        if not isinstance(value, str) or not SAFE.fullmatch(value):
            raise Refused(400, f"{name} is missing")
        form[name] = value
    answer = call(f"{ID}/oauth/token", form=form)
    return {key: answer[key] for key in ("access_token", "refresh_token", "expires_in") if key in answer}


class PublicKey:
    """RSA PKCS#1 v1.5 with SHA-256, for signatures made by Kick."""

    PREFIX = bytes.fromhex("3031300d060960864801650304020105000420")

    def __init__(self):
        self.key, self.fetched, self.lock = None, 0.0, threading.Lock()

    @staticmethod
    def parse(pem):
        der = base64.b64decode("".join(re.sub(r"-----[^-]+-----", "", pem).split()))

        def read(data, at):
            length, at = data[at + 1], at + 2
            if length & 0x80:
                size = length & 0x7F
                length, at = int.from_bytes(data[at:at + size], "big"), at + size
            return data[at:at + length], at + length

        outer, _ = read(der, 0)
        _, after = read(outer, 0)
        bits, _ = read(outer, after)
        numbers, _ = read(bits[1:], 0)
        n, after = read(numbers, 0)
        e, _ = read(numbers, after)
        return int.from_bytes(n, "big"), int.from_bytes(e, "big")

    def load(self, again=False):
        with self.lock:
            age = time.monotonic() - self.fetched
            # The key can change, but a stranger must not make us ask for it all the time
            if self.key is None or age > 86400 or (again and age > 300):
                answer = call(f"{API}/public-key")
                self.key = self.parse(answer["data"]["public_key"])
                self.fetched = time.monotonic()
            return self.key

    def check(self, signature, message):
        try:
            number = int.from_bytes(base64.b64decode(signature, validate=True), "big")
        except ValueError:
            return False
        for again in (False, True):
            n, e = self.load(again)
            size = (n.bit_length() + 7) // 8
            digest = self.PREFIX + hashlib.sha256(message).digest()
            expected = b"\x00\x01" + b"\xff" * (size - len(digest) - 3) + b"\x00" + digest
            if number < n and pow(number, e, n).to_bytes(size, "big") == expected:
                return True
        return False


class Channels:
    """Who listens to which channel, and the events Kick sends for it."""

    def __init__(self):
        self.lock = threading.Lock()
        self.listeners = {}  # channel -> queues
        self.tokens = {}  # channel -> a token of its owner, to stop the events with
        self.subscriptions = {}  # channel -> IDs at Kick
        self.seen = {}

    def join(self, channel, token):
        mailbox = queue.Queue(maxsize=500)
        with self.lock:
            if sum(map(len, self.listeners.values())) >= MAX_LISTENERS:
                raise Refused(503, "Too many listeners")
            mine = self.listeners.setdefault(channel, [])
            if len(mine) >= MAX_PER_CHANNEL:
                mine.pop(0).put_nowait(None)  # an old connection that has not noticed it is gone
            mine.append(mailbox)
            self.tokens[channel] = token
        try:
            self.subscribe(channel, token)
        except Refused:
            self.leave(channel, mailbox)
            raise
        return mailbox

    def subscribe(self, channel, token):
        with self.lock:
            if channel in self.subscriptions:
                return
            self.subscriptions[channel] = []
        try:
            answer = call(f"{API}/events/subscriptions", token, body={
                "events": [{"name": name, "version": 1} for name in EVENTS], "method": "webhook",
            })
        except Refused:
            with self.lock:
                self.subscriptions.pop(channel, None)
            raise
        found = [item.get("subscription_id") for item in answer.get("data") or []]
        with self.lock:
            self.subscriptions[channel] = [item for item in found if item]

    def leave(self, channel, mailbox):
        with self.lock:
            mine = self.listeners.get(channel, [])
            if mailbox in mine:
                mine.remove(mailbox)
            if mine:
                return
        # Studio reconnects after a hiccup, so wait before telling Kick
        timer = threading.Timer(LINGER, self.stop, (channel,))
        timer.daemon = True
        timer.start()

    def stop(self, channel):
        with self.lock:
            if self.listeners.get(channel):
                return
            self.listeners.pop(channel, None)
            ids, token = self.subscriptions.pop(channel, []), self.tokens.pop(channel, None)
        if ids and token:
            try:
                query = urllib.parse.urlencode([("id", item) for item in ids])
                call(f"{API}/events/subscriptions?{query}", token, method="DELETE")
            except Refused:
                pass  # Kick stops by itself when nobody wants the events

    def deliver(self, message_id, kind, event):
        now = time.monotonic()
        channel = str(((event.get("broadcaster") or {}).get("user_id")) or "")
        with self.lock:
            if len(self.seen) > 20000:
                self.seen = {k: v for k, v in self.seen.items() if now - v < MAX_AGE}
            if message_id in self.seen:
                return
            self.seen[message_id] = now
            mailboxes = list(self.listeners.get(channel, []))
        text = json.dumps({"type": kind, "event": event}, separators=(",", ":"))
        for mailbox in mailboxes:
            try:
                mailbox.put_nowait(text)
            except queue.Full:
                pass  # a listener that is stuck


KEY, CHANNELS = PublicKey(), Channels()


def age_of(timestamp):
    stamp = re.sub(r"\.\d+", "", timestamp).replace("Z", "+00:00")
    from datetime import datetime
    return abs(time.time() - datetime.fromisoformat(stamp).timestamp())


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version, sys_version = "vortexdq-kick", ""
    timeout = 30

    def log_message(self, *_):
        pass

    def answer(self, status, body=None):
        data = json.dumps(body).encode() if body is not None else b""
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def body(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if not 0 < length <= 262144:
            self.close_connection = True
            raise Refused(413, "Wrong size")
        return self.rfile.read(length)

    def handle_safely(self, action):
        try:
            action()
        except Refused as error:
            self.answer(error.status, {"message": error.message})
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            self.close_connection = True

    def do_POST(self):
        self.handle_safely({"/token": self.token, "/webhook": self.webhook}.get(self.path, self.missing))

    def do_GET(self):
        self.handle_safely({"/events": self.events}.get(self.path, self.missing))

    def missing(self):
        self.close_connection = True
        self.answer(404, {"message": "Not found"})

    def token(self):
        try:
            data = json.loads(self.body())
        except ValueError:
            data = None
        if not isinstance(data, dict):
            raise Refused(400, "Not valid JSON")
        self.answer(200, exchange(data))

    def webhook(self):
        raw, get = self.body(), lambda name: self.headers.get(f"Kick-Event-{name}") or ""
        message_id, stamp = get("Message-Id"), get("Message-Timestamp")
        signed = f"{message_id}.{stamp}.".encode() + raw
        if not message_id or not KEY.check(get("Signature"), signed):
            raise Refused(401, "Wrong signature")
        try:
            event = json.loads(raw)
            fresh = age_of(stamp) < MAX_AGE
        except ValueError:
            raise Refused(400, "Not an event") from None
        if fresh and isinstance(event, dict) and get("Type") in EVENTS:
            CHANNELS.deliver(message_id, get("Type"), event)
        self.answer(200, {})

    def events(self):
        self.close_connection = True
        token = (self.headers.get("Authorization") or "").removeprefix("Bearer ")
        if not SAFE.fullmatch(token):
            raise Refused(401, "Sign in again")
        # Whose token it is decides the channel, so nobody can listen to someone else's
        people = call(f"{API}/users", token).get("data") or []
        channel = str((people[0] if people else {}).get("user_id") or "")
        if not channel:
            raise Refused(401, "Sign in again")
        mailbox = CHANNELS.join(channel, token)
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(b": ready\n\n")
            while True:
                try:
                    text = mailbox.get(timeout=PING)
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                    continue
                if text is None:
                    return
                self.wfile.write(b"data: " + text.encode() + b"\n\n")
        except (OSError, TimeoutError):
            pass
        finally:
            CHANNELS.leave(channel, mailbox)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64


if __name__ == "__main__":
    if not CLIENT_ID or not CLIENT_SECRET:
        raise SystemExit("KICK_CLIENT_ID and KICK_CLIENT_SECRET are missing")
    Server(("127.0.0.1", PORT), Handler).serve_forever()
