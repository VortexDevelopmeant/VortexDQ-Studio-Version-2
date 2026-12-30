"""TikTok sign-in for VortexDQ Studio (127.0.0.1:5082).

  GET  /client   the public key of our app at TikTok, and whether TikTok has approved it
  POST /token    finishes a sign-in or renews it. TikTok wants the app's secret for that, and a
                 secret can not be inside an app that everyone can download.
  POST /revoke   takes the permission back when someone disconnects

Tokens only pass through: nothing is stored or logged. Videos never come here, Studio sends them
to TikTok itself.
"""
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ENV = os.environ.get
PORT = int(ENV("TIKTOK_PORT", "5082"))
KEY, SECRET = ENV("TIKTOK_CLIENT_KEY", "").strip(), ENV("TIKTOK_CLIENT_SECRET", "").strip()
APPROVED = ENV("TIKTOK_APPROVED", "") == "yes"
API = ENV("TIKTOK_API", "https://open.tiktokapis.com/v2")
REDIRECT = "http://localhost:17595/callback/"
SAFE = re.compile(r"[\x21-\x7e]{1,4096}")
FIELDS = {"authorization_code": ("code", "code_verifier"), "refresh_token": ("refresh_token",)}
ANSWER = ("access_token", "refresh_token", "expires_in", "scope")


class Refused(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status, self.message = status, message


def ask(path, form):
    """TikTok also answers 200 when something is wrong, with an error in it."""
    data = urllib.parse.urlencode({"client_key": KEY, "client_secret": SECRET, **form}).encode()
    request = urllib.request.Request(f"{API}{path}", data=data, headers={
        "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json",
        "User-Agent": "VortexDQ-Studio"})
    try:
        with urllib.request.urlopen(request, timeout=12) as response:
            text = response.read(1 << 18)
            answer = json.loads(text) if text else {}
    except urllib.error.HTTPError as error:
        status = error.code if error.code in (400, 401, 403, 429) else 502
        raise Refused(status, f"TikTok answered {error.code}") from None
    except (OSError, ValueError):
        raise Refused(502, "TikTok can not be reached") from None
    if not isinstance(answer, dict):
        raise Refused(502, "TikTok gave a strange answer")
    if answer.get("error"):
        # Only the short code: the description could hold what was sent
        code = str(answer["error"])
        raise Refused(400, f"TikTok: {code}" if re.fullmatch(r"[a-z_]{1,60}", code) else "TikTok refused it")
    return answer


def pick(data, names):
    form = {}
    for name in names:
        value = data.get(name)
        if not isinstance(value, str) or not SAFE.fullmatch(value):
            raise Refused(400, f"{name} is missing")
        form[name] = value
    return form


def token(data):
    """Only for our own app: the address to go back to is fixed, and the client is always us."""
    grant = data.get("grant_type")
    if grant not in FIELDS:
        raise Refused(400, "Unknown grant type")
    form = {"grant_type": grant, **pick(data, FIELDS[grant])}
    if grant == "authorization_code":
        form["redirect_uri"] = REDIRECT
    answer = ask("/oauth/token/", form)
    if not answer.get("access_token"):
        raise Refused(502, "TikTok gave a strange answer")
    return {name: answer[name] for name in ANSWER if name in answer}


def revoke(data):
    ask("/oauth/revoke/", pick(data, ("token",)))
    return {"ok": True}


class Handler(BaseHTTPRequestHandler):
    server_version, sys_version = "VortexDQ", ""
    timeout = 20

    def log_message(self, *_):
        pass

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/client":
            return self.reply(404, {"message": "Not found"})
        self.reply(200, {"client_key": KEY if SECRET else "", "approved": APPROVED})

    def do_POST(self):
        work = {"/token": token, "/revoke": revoke}.get(self.path)
        if not work:
            return self.reply(404, {"message": "Not found"})
        try:
            size = int(self.headers.get("Content-Length") or 0)
            if not 0 < size <= 16384:
                raise Refused(400, "Nothing was sent")
            text = self.rfile.read(size).decode()
            data = dict(urllib.parse.parse_qsl(text))
            if not KEY or not SECRET:
                raise Refused(503, "TikTok is not set up yet")
            self.reply(200, work(data))
        except Refused as refused:
            self.reply(refused.status, {"message": refused.message})
        except (ValueError, UnicodeDecodeError):
            self.reply(400, {"message": "This was not understood"})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64


if __name__ == "__main__":
    Server(("127.0.0.1", PORT), Handler).serve_forever()
