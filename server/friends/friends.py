"""VortexDQ Studio friends service (127.0.0.1:5078).

  GET  /v1/friends           my code, friends, requests and notes. Also tells friends I am online.
  POST /v1/friends/request   {code}       ask someone to be friends, with the code they gave me
  POST /v1/friends/answer    {id, accept}
  POST /v1/friends/remove    {id}
  POST /v1/friends/invite    {id, url}    send a friend an invite link for my show
  POST /v1/friends/ask       {id}         ask a friend to let me into their show

Every call needs an account token. People find each other with a code, never by email, and only see
each other's name. `id` is a random number for this service, not the account ID.
"""
import hashlib
import json
import os
import re
import secrets
import sqlite3
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ENV = os.environ.get
PORT = int(ENV("FRIENDS_PORT", "5078"))
ACCOUNTS = ENV("FRIENDS_ACCOUNTS", "http://127.0.0.1:5060/agent09-api/api/v1/users/me")
DATABASE = os.path.join(ENV("STATE_DIRECTORY", "."), "friends.sqlite3")
ONLINE_FOR = 45
NOTE_LIFETIME = {"invite": 600, "ask": 120}
MAX_FRIENDS = 200
MAX_OPEN_REQUESTS = 50
CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
INVITE_URL = re.compile(r"https://vortexdq\.com/studio/join#[A-Za-z0-9._:-]{1,128}\.[A-Za-z0-9_-]{43}")

SCHEMA = """
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY, account TEXT NOT NULL UNIQUE, code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL, seen REAL NOT NULL);
CREATE TABLE IF NOT EXISTS links (
  a TEXT NOT NULL, b TEXT NOT NULL, accepted INTEGER NOT NULL, created REAL NOT NULL,
  PRIMARY KEY (a, b));
CREATE INDEX IF NOT EXISTS links_b ON links (b);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY, sender TEXT NOT NULL, receiver TEXT NOT NULL, kind TEXT NOT NULL,
  url TEXT NOT NULL, expires REAL NOT NULL, UNIQUE (sender, receiver, kind));
CREATE INDEX IF NOT EXISTS notes_receiver ON notes (receiver);
"""


class Refused(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


class Limiter:
    """At most `count` calls per `seconds` for each key."""

    def __init__(self, count, seconds):
        self.count, self.seconds, self.calls = count, seconds, {}
        self.lock = threading.Lock()

    def check(self, key):
        now = time.monotonic()
        with self.lock:
            if len(self.calls) > 20000:
                self.calls = {k: v for k, v in self.calls.items() if now - v[-1] < self.seconds}
            recent = [t for t in self.calls.get(key, []) if now - t < self.seconds]
            if len(recent) >= self.count:
                raise Refused(429, "too_many", "Too many tries. Wait a while and try again.")
            self.calls[key] = recent + [now]


class Accounts:
    """Asks the account service who a token belongs to, and remembers it for a minute."""

    def __init__(self):
        self.known, self.lock = {}, threading.Lock()

    def find(self, token):
        key, now = hashlib.sha256(token.encode()).hexdigest(), time.monotonic()
        with self.lock:
            hit = self.known.get(key)
            if hit and hit[0] > now:
                return hit[1]
        request = urllib.request.Request(ACCOUNTS, headers={"Authorization": f"Bearer {token}"})
        try:
            with urllib.request.urlopen(request, timeout=8) as response:
                data = json.loads(response.read())["data"]
        except urllib.error.HTTPError as error:
            if error.code in (401, 403):
                raise Refused(401, "invalid_token", "Sign in again.") from None
            raise Refused(503, "unavailable", "Friends can not be reached. Try again.") from None
        except (OSError, ValueError, KeyError, TypeError):
            raise Refused(503, "unavailable", "Friends can not be reached. Try again.") from None
        # Never fall back to the email address: friends would see it
        name = re.sub(r"[\x00-\x1f\x7f]", "", str(data.get("displayName") or "")).strip()[:60]
        if "@" in name:
            name = name.split("@")[0]
        account = (str(data["id"]), name or "Streamer")
        with self.lock:
            if len(self.known) > 5000:
                self.known = {k: v for k, v in self.known.items() if v[0] > now}
            self.known[key] = (now + 60, account)
        return account


class Friends:
    def __init__(self, path):
        self.lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(SCHEMA)
        self.adding = Limiter(20, 3600)
        self.calling = Limiter(30, 600)

    def one(self, sql, *values):
        return self.db.execute(sql, values).fetchone()

    def me(self, account, name):
        row = self.one("SELECT * FROM people WHERE account = ?", account)
        if row:
            self.db.execute(
                "UPDATE people SET name = ?, seen = ? WHERE id = ?", (name, time.time(), row["id"])
            )
            return row["id"]
        person = secrets.token_hex(12)
        while True:
            code = "".join(secrets.choice(CODE_LETTERS) for _ in range(10))
            if not self.one("SELECT 1 FROM people WHERE code = ?", code):
                break
        self.db.execute(
            "INSERT INTO people VALUES (?, ?, ?, ?, ?)", (person, account, code, name, time.time())
        )
        return person

    def link(self, me, other):
        return self.one(
            "SELECT * FROM links WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)", me, other, other, me
        )

    def count(self, person):
        return self.one(
            "SELECT count(*) FROM links WHERE accepted = 1 AND (a = ? OR b = ?)", person, person
        )[0]

    def require_friend(self, me, other):
        link = self.link(me, other) if isinstance(other, str) else None
        if not link or not link["accepted"]:
            raise Refused(404, "not_a_friend", "This person is not in your friends list.")

    def list(self, me, _):
        now = time.time()
        self.db.execute("DELETE FROM notes WHERE expires < ?", (now,))
        rows = self.db.execute(
            """SELECT p.id, p.name, p.seen, l.accepted, l.a FROM links l
               JOIN people p ON p.id = CASE WHEN l.a = ? THEN l.b ELSE l.a END
               WHERE l.a = ? OR l.b = ? ORDER BY p.name COLLATE NOCASE""",
            (me, me, me),
        ).fetchall()
        person = lambda row: {"id": row["id"], "name": row["name"]}
        notes = self.db.execute(
            """SELECT n.id, n.kind, n.url, p.id AS sender, p.name FROM notes n
               JOIN people p ON p.id = n.sender WHERE n.receiver = ?""",
            (me,),
        ).fetchall()
        code = self.one("SELECT code FROM people WHERE id = ?", me)["code"]
        return {
            "code": f"{code[:5]}-{code[5:]}",
            "friends": [
                {**person(row), "online": now - row["seen"] < ONLINE_FOR}
                for row in rows
                if row["accepted"]
            ],
            "incoming": [person(r) for r in rows if not r["accepted"] and r["a"] != me],
            "outgoing": [person(r) for r in rows if not r["accepted"] and r["a"] == me],
            "notes": [
                {"id": n["id"], "kind": n["kind"], "url": n["url"], "from": n["sender"], "name": n["name"]}
                for n in notes
            ],
        }

    def request(self, me, body):
        self.adding.check(me)
        code = re.sub(r"[^A-Z0-9]", "", str(body.get("code", ""))[:40].upper())
        other = self.one("SELECT id FROM people WHERE code = ?", code)
        if not other:
            raise Refused(404, "unknown_code", "Nobody has this code. Check it and try again.")
        other = other["id"]
        if other == me:
            raise Refused(400, "own_code", "This is your own code. Send it to a friend.")
        link = self.link(me, other)
        if link and (link["accepted"] or link["a"] == me):
            return self.list(me, {})
        if self.count(me) >= MAX_FRIENDS or self.count(other) >= MAX_FRIENDS:
            raise Refused(409, "full", "One of you has too many friends already.")
        if link:  # they asked me before
            self.db.execute("UPDATE links SET accepted = 1 WHERE a = ? AND b = ?", (other, me))
            return self.list(me, {})
        waiting = self.one("SELECT count(*) FROM links WHERE b = ? AND accepted = 0", other)[0]
        if waiting >= MAX_OPEN_REQUESTS:
            raise Refused(409, "full", "This person has too many open requests.")
        self.db.execute("INSERT INTO links VALUES (?, ?, 0, ?)", (me, other, time.time()))
        return self.list(me, {})

    def answer(self, me, body):
        other = body.get("id")
        link = self.link(me, other) if isinstance(other, str) else None
        # Only the one who was asked can answer
        if not link or link["accepted"] or link["b"] != me:
            raise Refused(404, "no_request", "This request is gone.")
        if body.get("accept") is True:
            if self.count(me) >= MAX_FRIENDS or self.count(other) >= MAX_FRIENDS:
                raise Refused(409, "full", "One of you has too many friends already.")
            self.db.execute("UPDATE links SET accepted = 1 WHERE a = ? AND b = ?", (other, me))
        else:
            self.db.execute("DELETE FROM links WHERE a = ? AND b = ?", (other, me))
        return self.list(me, {})

    def remove(self, me, body):
        other = body.get("id")
        if isinstance(other, str):
            for a, b in ((me, other), (other, me)):
                self.db.execute("DELETE FROM links WHERE a = ? AND b = ?", (a, b))
                self.db.execute("DELETE FROM notes WHERE sender = ? AND receiver = ?", (a, b))
        return self.list(me, {})

    def note(self, me, other, kind, url):
        self.require_friend(me, other)
        self.calling.check(me)
        self.db.execute(
            "INSERT OR REPLACE INTO notes VALUES (?, ?, ?, ?, ?, ?)",
            (secrets.token_hex(12), me, other, kind, url, time.time() + NOTE_LIFETIME[kind]),
        )
        return {"sent": True}

    def invite(self, me, body):
        url = body.get("url")
        if not isinstance(url, str) or not INVITE_URL.fullmatch(url):
            raise Refused(400, "invalid_url", "This is not an invite link.")
        result = self.note(me, body.get("id"), "invite", url)
        # The question this answers, if there was one
        self.db.execute(
            "DELETE FROM notes WHERE sender = ? AND receiver = ? AND kind = 'ask'", (body["id"], me)
        )
        return result

    def ask(self, me, body):
        return self.note(me, body.get("id"), "ask", "")


ACCOUNTS_CLIENT = Accounts()
GET = {"/v1/friends": "list"}
POST = {f"/v1/friends/{name}": name for name in ("request", "answer", "remove", "invite", "ask")}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 15
    friends = None

    def log_message(self, *_):
        pass

    def reply(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def handle_call(self, actions):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length > 4096 or length < 0:
                self.close_connection = True
                raise Refused(413, "too_large", "Too large.")
            raw = self.rfile.read(length)
            action = actions.get(self.path.split("?")[0])
            if not action:
                raise Refused(404, "not_found", "Not found.")
            token = self.headers.get("Authorization", "")
            if not token.startswith("Bearer ") or len(token) > 2048:
                raise Refused(401, "invalid_token", "Sign in again.")
            account = ACCOUNTS_CLIENT.find(token[7:].strip())
            try:
                body = json.loads(raw or b"{}")
            except ValueError:
                body = None
            if not isinstance(body, dict):
                raise Refused(400, "invalid_body", "Not valid.")
            with self.friends.lock:
                me = self.friends.me(*account)
                result = getattr(self.friends, action)(me, body)
            self.reply(200, result)
        except Refused as error:
            self.reply(error.status, {"error": error.code, "message": error.message})
        except sqlite3.Error as error:
            print(f"database: {type(error).__name__}", flush=True)
            self.reply(500, {"error": "failed", "message": "Something went wrong. Try again."})

    def do_GET(self):
        self.handle_call(GET)

    def do_POST(self):
        self.handle_call(POST)


if __name__ == "__main__":
    Handler.friends = Friends(DATABASE)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.daemon_threads = True
    print(f"friends service on 127.0.0.1:{PORT}", flush=True)
    server.serve_forever()
