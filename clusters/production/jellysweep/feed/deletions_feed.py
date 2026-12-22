"""Read-only JSON feed of what jellysweep is going to delete, for the Glance
dashboard (home.rpcu.io). Runs as a sidecar of jellysweep and reads its SQLite
database from the shared PVC (mounted read-only). Each request copies the DB
(+ WAL) to /tmp and reads the copy, so it never takes a lock on the live file.

GET /deletions -> {"items": [{title, year, library, type, delete_at, days_left}]}
Protected items (protected_until in the future) are left out: jellysweep keeps
them until the protection ends.
"""
import json
import os
import shutil
import sqlite3
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DB = os.environ.get("JELLYSWEEP_DB", "/data/jellysweep.db")


def parse(ts):
    if not ts:
        return None
    # gorm writes "2027-01-09 00:00:24.053876751+01:00": trim nanoseconds for fromisoformat
    date, _, rest = ts.partition(".")
    tz = ""
    for sign in "+-":
        if sign in rest:
            tz = sign + rest.split(sign, 1)[1]
    dt = datetime.fromisoformat(date + tz) if tz else datetime.fromisoformat(date)
    if dt.year < 1900:  # zero time.Time
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def deletions():
    for suffix in ("", "-wal"):
        src = DB + suffix
        dst = "/tmp/jellysweep.db" + suffix
        if os.path.exists(src):
            shutil.copyfile(src, dst)
        elif os.path.exists(dst):
            os.remove(dst)
    con = sqlite3.connect("/tmp/jellysweep.db")
    try:
        rows = con.execute(
            "SELECT title, year, library_name, media_type, default_delete_at,"
            " estimated_delete_at, protected_until FROM media WHERE deleted_at IS NULL"
        ).fetchall()
    finally:
        con.close()
    now = datetime.now(timezone.utc)
    items = []
    for title, year, library, mtype, default_at, estimated_at, protected_until in rows:
        protected = parse(protected_until)
        if protected and protected > now:
            continue
        delete_at = parse(estimated_at) or parse(default_at)
        if not delete_at:
            continue
        days = max(0, (delete_at - now).days + (1 if (delete_at - now).seconds else 0))
        items.append({
            "title": title,
            "year": year,
            "library": library,
            "type": mtype,
            "delete_at": delete_at.date().isoformat(),
            "days_left": days,
        })
    items.sort(key=lambda i: (i["days_left"], i["title"]))
    return items


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.rstrip("/") == "/healthz":
            body, code = b"ok", 200
        elif self.path.split("?")[0].rstrip("/") == "/deletions":
            try:
                body, code = json.dumps({"items": deletions()}).encode(), 200
            except Exception as e:  # noqa: BLE001 - report, keep serving
                body, code = json.dumps({"error": str(e)}).encode(), 500
        else:
            body, code = b"not found", 404
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8099), Handler).serve_forever()
