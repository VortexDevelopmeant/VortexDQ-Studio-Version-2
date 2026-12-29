"""Runs the service against a stand-in for Kick. Needs openssl. Run: python3 test_kick.py"""
import base64
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

calls = []
work = tempfile.TemporaryDirectory()
KEY = os.path.join(work.name, "key.pem")
subprocess.run(["openssl", "genrsa", "-out", KEY, "2048"], check=True, capture_output=True)
PUBLIC = subprocess.run(["openssl", "rsa", "-in", KEY, "-pubout"], check=True, capture_output=True, text=True).stdout


class Kick(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_ANY(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
        calls.append((self.command, self.path, body))
        token = (self.headers.get("Authorization") or "")[7:]
        if self.path == "/oauth/token":
            good = "code=good" in body or "refresh_token=good" in body
            return self.reply(200 if good else 400, {"access_token": "at", "refresh_token": "rt", "expires_in": 7200, "scope": "x"})
        if self.path == "/public-key":
            return self.reply(200, {"data": {"public_key": PUBLIC}})
        if self.path == "/users":
            return self.reply(200, {"data": [{"user_id": 7}]}) if token == "seven" else self.reply(401, {})
        if self.path.startswith("/events/subscriptions"):
            return self.reply(200, {"data": [{"subscription_id": "s1"}, {"subscription_id": "s2"}]})
        self.reply(404, {})

    do_GET = do_POST = do_DELETE = do_ANY


kick = ThreadingHTTPServer(("127.0.0.1", 0), Kick)
threading.Thread(target=kick.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{kick.server_address[1]}"
PORT = 15079
service = subprocess.Popen([sys.executable, "-I", "-B", os.path.join(os.path.dirname(os.path.abspath(__file__)), "kick.py")], env={
    "KICK_PORT": str(PORT), "KICK_CLIENT_ID": "id", "KICK_CLIENT_SECRET": "hush", "KICK_ID": base, "KICK_API": base, "KICK_LINGER": "0.5"})


def ask(path, body=None, headers=None):
    data = body if isinstance(body, bytes) or body is None else json.dumps(body).encode()
    request = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", data=data, headers=headers or {})
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()


def event(number, channel=7, kind="chat.message.sent", stamp=None, sign=None):
    raw = json.dumps({"broadcaster": {"user_id": channel}, "content": f"hi {number}"}).encode()
    stamp = stamp or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.123Z")
    signed = f"m{number}.{stamp}.".encode() + raw
    signature = subprocess.run(["openssl", "dgst", "-sha256", "-sign", KEY], input=signed, check=True, capture_output=True).stdout
    return ask("/webhook", raw, {
        "Kick-Event-Message-Id": f"m{number}", "Kick-Event-Message-Timestamp": stamp, "Kick-Event-Type": kind,
        "Kick-Event-Signature": base64.b64encode(signature if sign is None else sign).decode()})[0]


try:
    for _ in range(50):
        try:
            ask("/nothing")
            break
        except OSError:
            time.sleep(0.1)

    status, text = ask("/token", {"grant_type": "authorization_code", "code": "good", "code_verifier": "v", "redirect_uri": "http://evil"})
    assert status == 200 and json.loads(text) == {"access_token": "at", "refresh_token": "rt", "expires_in": 7200}, text
    assert "client_secret=hush" in calls[-1][2] and "localhost%3A17595" in calls[-1][2] and "evil" not in calls[-1][2]
    assert ask("/token", {"grant_type": "refresh_token", "refresh_token": "good"})[0] == 200
    status, text = ask("/token", {"grant_type": "refresh_token", "refresh_token": "old"})
    assert status == 400 and "hush" not in text
    for bad in ({}, [], {"grant_type": "client_credentials"}, {"grant_type": "refresh_token"}, b"{"):
        assert ask("/token", bad)[0] == 400, bad
    print("sign-in ok")

    assert ask("/events")[0] == 401
    assert ask("/events", headers={"Authorization": "Bearer other"})[0] == 401
    stream = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{PORT}/events", headers={"Authorization": "Bearer seven"}), timeout=5)
    assert stream.readline() == b": ready\n" and stream.readline() == b"\n"
    assert calls[-1][:2] == ("POST", "/events/subscriptions") and "kicks.gifted" in calls[-1][2]

    assert event(1) == 200
    assert event(1) == 200, "Kick may send it twice"
    assert event(2, channel=8) == 200, "someone else's channel"
    assert event(3, stamp="2020-01-01T00:00:00Z") == 200, "too old"
    assert event(4, sign=b"\x01" * 256) == 401
    assert event(5, sign=b"") == 401
    assert event(6, kind="moderation.banned") == 200, "not asked for"
    assert event(7) == 200
    got = [json.loads(line[6:])["event"]["content"] for line in (stream.readline(), stream.readline(), stream.readline()) if line.startswith(b"data: ")]
    assert got == ["hi 1", "hi 7"], got
    print("events ok")

    stream.close()
    for number in range(8, 60):  # it notices when it writes
        event(number)
        time.sleep(0.05)
        if calls[-1][0] == "DELETE":
            break
    assert calls[-1][:2] == ("DELETE", "/events/subscriptions?id=s1&id=s2"), calls[-1]
    print("stops ok")
finally:
    service.terminate()
