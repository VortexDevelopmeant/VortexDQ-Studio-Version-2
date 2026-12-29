"""Runs the service against a stand-in for the account service."""
import json, os, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
NAMES = {"ta": ("1", "Anna"), "tb": ("2", "bob@example.com"), "tc": ("3", "")}
LINK = "https://vortexdq.com/studio/join#studio-1." + "x" * 43


class Accounts(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        known = NAMES.get(self.headers["Authorization"][7:])
        body = json.dumps({"data": {"id": known[0], "displayName": known[1], "email": "secret@example.com"}} if known else {}).encode()
        self.send_response(200 if known else 401)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def call(token, path="", body=None):
    request = urllib.request.Request(
        "http://127.0.0.1:15078/v1/friends" + path,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {token}"} if token else {},
    )
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


accounts = HTTPServer(("127.0.0.1", 15060), Accounts)
threading.Thread(target=accounts.serve_forever, daemon=True).start()
with tempfile.TemporaryDirectory() as folder:
    env = {"PATH": "/usr/bin:/bin", "STATE_DIRECTORY": folder, "FRIENDS_PORT": "15078", "FRIENDS_ACCOUNTS": "http://127.0.0.1:15060/"}
    service = subprocess.Popen([sys.executable, "-I", "-B", HERE + "/friends.py"], env=env, stdout=subprocess.DEVNULL)
    try:
        time.sleep(0.8)
        assert call("")[0] == 401 and call("nobody")[0] == 401
        a, b, c = (call(t)[1] for t in ("ta", "tb", "tc"))
        assert len({a["code"], b["code"], c["code"]}) == 3
        assert call("ta", "/request", {"code": "WRONG-CODE1"})[0] == 404
        assert call("ta", "/request", {"code": a["code"]})[0] == 400
        assert call("ta", "/request", {"code": b["code"].lower()})[0] == 200
        incoming = call("tb")[1]["incoming"]
        assert [p["name"] for p in incoming] == ["Anna"]
        anna = incoming[0]["id"]
        bob = call("ta")[1]["outgoing"][0]
        assert bob["name"] == "bob", bob  # never an email address
        # Nobody but Bob can say yes, and nothing works before that
        assert call("ta", "/answer", {"id": bob["id"], "accept": True})[0] == 404
        assert call("tc", "/answer", {"id": anna, "accept": True})[0] == 404
        assert call("ta", "/invite", {"id": bob["id"], "url": LINK})[0] == 404
        assert call("tb", "/answer", {"id": anna, "accept": True})[1]["friends"][0]["online"] is True
        assert call("tb", "/ask", {"id": anna})[0] == 200
        assert [n["kind"] for n in call("ta")[1]["notes"]] == ["ask"]
        for bad in ("https://evil.example/", LINK + "/../x", "javascript:alert(1)", None):
            assert call("ta", "/invite", {"id": bob["id"], "url": bad})[0] == 400
        assert call("ta", "/invite", {"id": bob["id"], "url": LINK})[0] == 200
        assert call("ta")[1]["notes"] == []  # answered
        assert call("tb")[1]["notes"][0]["url"] == LINK and call("tc")[1]["notes"] == []
        assert call("tc", "/invite", {"id": bob["id"], "url": LINK})[0] == 404
        assert call("ta", "/remove", {"id": bob["id"]})[1]["friends"] == [] and call("tb")[1]["notes"] == []
        # Both asking each other makes friends at once
        call("ta", "/request", {"code": c["code"]})
        assert len(call("tc", "/request", {"code": a["code"]})[1]["friends"]) == 1
        for bad in ({"id": 5}, {"id": None}, {"id": "' OR 1=1 --"}):
            assert call("ta", "/ask", bad)[0] == 404
        codes = [call("tb", "/request", {"code": "AAAAAAAAA"})[0] for _ in range(22)]
        assert codes[0] == 404 and codes[-1] == 429
        assert "example.com" not in json.dumps([call(t)[1] for t in NAMES])
        print("all friends tests passed")
    finally:
        service.terminate()
