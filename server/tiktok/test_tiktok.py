"""Runs the service against a stand-in for TikTok. Run: python3 test_tiktok.py"""
import json
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

calls = []


class TikTok(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"])).decode()
        calls.append((self.path, dict(urllib.parse.parse_qsl(body))))
        status, answer = 200, {"access_token": "at", "refresh_token": "rt", "expires_in": 86400, "scope": "s", "open_id": "private"}
        if "bad" in body:
            answer = {"error": "invalid_grant", "error_description": "bad code hush"}
        if "down" in body:
            status = 500
        data = b"" if self.path == "/oauth/revoke/" and status == 200 else json.dumps(answer).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


site = ThreadingHTTPServer(("127.0.0.1", 0), TikTok)
threading.Thread(target=site.serve_forever, daemon=True).start()
here = os.path.dirname(os.path.abspath(__file__))


def start(port, **env):
    process = subprocess.Popen([sys.executable, "-I", "-B", os.path.join(here, "tiktok.py")], env={
        "TIKTOK_PORT": str(port), "TIKTOK_API": f"http://127.0.0.1:{site.server_address[1]}", **env})
    for _ in range(50):
        try:
            ask(port, "/client")
            return process
        except urllib.error.URLError:
            time.sleep(0.1)
    raise SystemExit("The service did not start")


def ask(port, path, form=None):
    data = urllib.parse.urlencode(form).encode() if form is not None else None
    try:
        with urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data), timeout=5) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


ready = start(15082, TIKTOK_CLIENT_KEY="key", TIKTOK_CLIENT_SECRET="hush")
empty = start(15083)
try:
    assert ask(15082, "/client") == (200, {"client_key": "key", "approved": False})
    assert ask(15083, "/client") == (200, {"client_key": "", "approved": False})
    assert ask(15083, "/token", {"grant_type": "refresh_token", "refresh_token": "x"})[0] == 503

    status, answer = ask(15082, "/token", {"grant_type": "authorization_code", "code": "good", "code_verifier": "v", "redirect_uri": "http://evil", "client_key": "other"})
    assert status == 200 and set(answer) == {"access_token", "refresh_token", "expires_in", "scope"}, answer
    path, sent = calls[-1]
    assert path == "/oauth/token/" and sent["client_secret"] == "hush" and sent["client_key"] == "key"
    assert sent["redirect_uri"] == "http://localhost:17595/callback/"

    assert ask(15082, "/token", {"grant_type": "refresh_token", "refresh_token": "rt"})[0] == 200
    assert "redirect_uri" not in calls[-1][1]
    status, answer = ask(15082, "/token", {"grant_type": "refresh_token", "refresh_token": "bad"})
    assert status == 400 and answer == {"message": "TikTok: invalid_grant"}, answer
    assert ask(15082, "/token", {"grant_type": "refresh_token", "refresh_token": "down"})[0] == 502
    count = len(calls)
    assert ask(15082, "/token", {"grant_type": "client_credentials"})[0] == 400
    assert ask(15082, "/token", {"grant_type": "authorization_code", "code": "a b", "code_verifier": "v"})[0] == 400
    assert ask(15082, "/token", {"grant_type": "authorization_code", "code": "x" * 20000, "code_verifier": "v"})[0] == 400
    assert ask(15082, "/other", {"a": "b"})[0] == 404
    assert len(calls) == count
    assert ask(15082, "/revoke", {"token": "at"}) == (200, {"ok": True}) and calls[-1][1]["token"] == "at"
    print("all passed")
finally:
    ready.kill()
    empty.kill()
