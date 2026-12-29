"""VortexDQ Studio crash reports (127.0.0.1:5081).

  POST /v1/studio/crash   {reason, version, system, memory, uptime, log}   -> {id}

Studio asks the user before it sends anything, and takes out keys and names. Every report becomes
one file. Read them with `vortex-crashes`. Addresses of senders are not kept.
"""
import json
import os
import re
import secrets
import signal
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("CRASH_PORT", "5081"))
FOLDER = os.environ.get("STATE_DIRECTORY", "/var/lib/vortex-crash")
MAX_BODY = 300 * 1024
MAX_REPORTS = 500  # the oldest go first
MAX_PER_HOUR = 120  # everyone together, so nobody can push the real ones out quickly
FIELDS = {"reason": 2000, "version": 40, "system": 120, "memory": 60, "log": 70000}


class Store:
    def __init__(self, folder):
        self.folder, self.lock, self.recent = folder, threading.Lock(), []

    def names(self):
        return sorted(n for n in os.listdir(self.folder) if n.endswith(".json"))

    def add(self, body):
        report = {}
        for field, size in FIELDS.items():
            value = body.get(field)
            if not isinstance(value, str):
                raise ValueError(field)
            # Control characters could play tricks in the terminal of whoever reads it
            report[field] = re.sub(r"[^\n\t\x20-\x7e\xa0-\U0010ffff]", "", value)[-size:]
        report["uptime"] = max(0, min(int(body.get("uptime") or 0), 10**8))

        now = time.time()
        with self.lock:
            self.recent = [t for t in self.recent if now - t < 3600]
            if len(self.recent) >= MAX_PER_HOUR:
                return None
            self.recent.append(now)
            number = time.strftime("%Y%m%d-%H%M%S-", time.gmtime(now)) + secrets.token_hex(3)
            path = os.path.join(self.folder, number)
            with open(path + ".new", "w", encoding="utf-8") as file:
                json.dump(report, file)
            os.replace(path + ".new", path + ".json")
            for old in self.names()[:-MAX_REPORTS]:
                os.remove(os.path.join(self.folder, old))
        return number


class Handler(BaseHTTPRequestHandler):
    server_version = "vdq-crash"
    sys_version = ""
    timeout = 15
    store = None

    def log_message(self, *args):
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
        found = self.path == "/healthz"
        self.reply(200 if found else 404, {"status": "ok" if found else "not_found"})

    def do_POST(self):
        if self.path != "/v1/studio/crash":
            return self.reply(404, {"code": "not_found"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if not 0 < length <= MAX_BODY:
                raise ValueError("length")
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError("body")
            number = self.store.add(body)
        except (ValueError, TypeError, OverflowError, RecursionError):
            return self.reply(400, {"code": "invalid_request"})
        if not number:
            return self.reply(429, {"code": "too_many"})
        print(f"report {number}", flush=True)
        return self.reply(201, {"id": number})


def show(arguments):
    """`vortex-crashes` lists the reports, `vortex-crashes <id>` shows one"""
    store = Store(FOLDER)
    if arguments:
        if not re.fullmatch(r"[\w-]+", arguments[0]):
            sys.exit("That is not the id of a report.")
        with open(os.path.join(FOLDER, arguments[0] + ".json"), encoding="utf-8") as file:
            report = json.load(file)
        log = report.pop("log")
        print("\n".join(f"{key}: {value}" for key, value in report.items()), "", log, sep="\n")
        return
    for name in store.names():
        with open(os.path.join(FOLDER, name), encoding="utf-8") as file:
            report = json.load(file)
        reason = report["reason"].splitlines()[0][:90] if report["reason"] else ""
        print(name[:-5], report["version"], reason, sep="  ")


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "show":
        return show(sys.argv[2:])
    Handler.store = Store(FOLDER)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    server.daemon_threads = True

    def stop(*_):
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    print(f"listening on 127.0.0.1:{PORT}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
