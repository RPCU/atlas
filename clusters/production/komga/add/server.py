"""Drop books into Komga's Books library: komga.rpcu.io/add/

Standard library only. Who you are comes from Komga: the page's cookie is sent to
Komga's own "who am I", and anyone signed in may upload. Files are checked,
never replace one that exists, and appear in the library only when whole. Komga's
admins and the accounts in EDITORS may also change the details of books there.
POST /scan asks for a scan of the library: Chaptarr's webhook calls it after an
import. The public route only sends /add here, so it answers inside the cluster.
"""
import base64, http.server, json, os, pathlib, queue, re, sys, threading, time, unicodedata
import urllib.error, urllib.parse, urllib.request, uuid, zipfile
import xml.etree.ElementTree as ET

sys.path.insert(0, os.environ.get("PAGE", "/app"))
import details

ROOT = pathlib.Path(os.environ.get("BOOKS", "/books"))
PAGE = pathlib.Path(os.environ.get("PAGE", "/app"))
KOMGA = os.environ.get("KOMGA_URL", "http://komga:25600")
ADMIN = base64.b64encode(f'{os.environ["KOMGA_EMAIL"]}:{os.environ["KOMGA_PASSWORD"]}'.encode()).decode()
EDITORS = set(os.environ.get("EDITORS", "").split(",")) - {""}
MAX = 2 << 30  # one file
SPARE = int(os.environ.get("SPARE", 500 << 30))  # left free: the films share this volume
# Omnibus' watched folder: it files what lands there into the Manga library.
MANGA = pathlib.Path(os.environ["MANGA"]) if os.environ.get("MANGA") else None
SINGLES = "Singles"  # the library's folder for books on their own
KINDS = {"epub": "epub", "pdf": "pdf", "cbz": "cbz", "zip": "cbz", "cbr": "cbr", "rar": "cbr"}
FILES = {"": ("index.html", "text/html"), "add.css": ("add.css", "text/css"), "add.js": ("add.js", "text/javascript")}
uploads = threading.BoundedSemaphore(3)


class Refused(Exception):
    def __init__(self, status, text):
        super().__init__(text)
        self.status = status


def komga(path, headers, method="GET", data=None):
    req = urllib.request.Request(f"{KOMGA}/api/{path}", data, headers, method=method)
    with urllib.request.urlopen(req, timeout=15) as r:
        body = r.read()
    return json.loads(body) if body else None


def admin(path, method="GET", data=None, kind="application/json"):
    return komga(path, {"Authorization": f"Basic {ADMIN}", "Content-Type": kind}, method, data)


def clean(name, limit=180):
    """One safe file or folder name: no path, control or reserved characters."""
    name = unicodedata.normalize("NFC", name)
    name = "".join(" " if c in '<>:"|?*/\\' else c for c in name if unicodedata.category(c)[0] != "C")
    name = " ".join(name.split()).strip(". ")
    return name.encode()[:limit].decode(errors="ignore").strip(". ")


def small(z, name):
    with z.open(name) as f:
        data = f.read((1 << 20) + 1)
    if len(data) > 1 << 20:
        raise ValueError("too big")
    return data


def author(z):
    """The author an EPUB names, or nothing."""
    try:
        docs = [small(z, "META-INF/container.xml")]
        path = next(e.get("full-path") for e in ET.fromstring(docs[0]).iter() if e.tag.endswith("}rootfile"))
        opf = small(z, path)
        if b"<!ENTITY" in opf:
            return ""
        name = next((e.text or "" for e in ET.fromstring(opf).iter() if e.tag.endswith("}creator")), "")
        parts = [p.strip() for p in name.split(",")]
        return clean(" ".join(reversed(parts)) if len(parts) == 2 else name, 120)
    except Exception:
        return ""


def check(path, kind):
    """Refuses what Komga could not open. Gives the author, if the file has one."""
    with open(path, "rb") as f:
        head = f.read(1024)
    if kind == "pdf" and b"%PDF-" in head:
        return ""
    if kind == "cbr" and head.startswith(b"Rar!\x1a\x07"):
        return ""
    if kind in ("epub", "cbz") and zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            if kind == "cbz" and any(re.search(r"\.(jpe?g|png|webp|gif|avif|jxl)$", n, re.I) for n in names):
                return ""
            if kind == "epub" and "META-INF/container.xml" in names:
                locks = [n for n in ("META-INF/rights.xml", "META-INF/sinf.xml", "META-INF/license.lcpl") if n in names]
                if locks:
                    raise Refused(422, "This book is copy-protected (DRM). Komga can't open it.")
                return author(z)
    raise Refused(422, f"This isn't a working {kind.upper()} file.")


def folder(name):
    """An existing folder of that name whatever its case, else a new one."""
    for d in ROOT.iterdir():
        if d.name.casefold() == name.casefold() and d.is_dir() and not d.is_symlink():
            return d
    d = ROOT / name
    d.mkdir(exist_ok=True)
    if d.is_symlink():
        raise Refused(400, "That folder can't be used.")
    return d


def folders():
    return sorted((d.name for d in ROOT.iterdir() if d.is_dir() and not d.name.startswith(".")), key=str.casefold)


def library():
    return next(l["id"] for l in admin("v1/libraries") if l["root"].rstrip("/") == "/books")


wanted = threading.Event()


def scanner():
    """One scan for books that arrive together."""
    while True:
        wanted.wait()
        time.sleep(3)
        wanted.clear()
        try:
            admin(f"v1/libraries/{library()}/scan", "POST")
        except Exception as e:
            print("scan failed:", e, flush=True)


def in_komga(path):
    """The book Komga made of an added file, once it has read it."""
    for b in admin(f"v1/books?library_id={library()}&sort=createdDate,desc&size=100")["content"]:
        if b["url"] == f"/books/{path}" and not b["deleted"] and b["media"]["status"] not in ("UNKNOWN", "OUTDATED"):
            return b
    return None


def has_cover(book):
    try:
        req = urllib.request.Request(f"{KOMGA}/api/v1/books/{book}/thumbnail", headers={"Authorization": f"Basic {ADMIN}"})
        urllib.request.urlopen(req, timeout=15).close()
        return True
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return False
        raise


def fill(path, book=None, replace=False):
    if not book:  # just added
        for _ in range(60):
            if found := in_komga(path):
                break
            time.sleep(3)
        if not found or found["media"]["status"] != "READY":
            return {"found": ""}
        time.sleep(3)  # Komga reads the details and the cover just after the pages
        book = found["id"]
    book, folder = admin(f"v1/books/{book}"), path.split("/")[0]
    result = details.complete(book, "" if folder == SINGLES else folder, has_cover(book["id"]), replace)
    if not result:
        return {"found": ""}
    new, cover, found = result
    if new:
        admin(f"v1/books/{book['id']}/metadata", "PATCH", json.dumps(new).encode())
    if cover:
        line = uuid.uuid4().hex
        form = f'--{line}\r\nContent-Disposition: form-data; name="file"; filename="cover.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'.encode()
        admin(f"v1/books/{book['id']}/thumbnails?selected=true", "POST", form + cover + f"\r\n--{line}--\r\n".encode(), f"multipart/form-data; boundary={line}")
    added = [k for k in ("title", "authors", "releaseDate", "summary") if k in new] + ["cover"] * bool(cover)
    return {"found": found, "added": added}


jobs = queue.Queue(200)
looked = {}  # path -> what was found, for the page


def filler():
    """One book after the other: kind to Open Library."""
    while True:
        path, *how = jobs.get()
        try:
            looked[path] = fill(path, *how)
        except Exception as e:
            print("details failed:", path, type(e).__name__, e, flush=True)
            looked[path] = {"found": "", "failed": True}
        wanted.set()  # after an update too
        while len(looked) > 500:
            looked.pop(next(iter(looked)))


def may_edit(me):
    return "ADMIN" in me["roles"] or me["id"] in EDITORS


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 120
    server_version = "add"
    sys_version = ""

    def log_message(self, *a):
        pass

    def send(self, status, body, kind="application/json"):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        self.send_response(status)
        for k, v in {
            "Content-Type": f"{kind}; charset=utf-8",
            "Content-Length": str(len(body)),
            "Cache-Control": "no-store" if kind == "application/json" else "no-cache",
            "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
        }.items():
            self.send_header(k, v)
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def me(self):
        """Asked again for every request: signing out of Komga counts at once."""
        cookie = self.headers.get("Cookie")
        if not cookie:
            raise Refused(401, "Sign in to Komga first.")
        try:
            return komga("v2/users/me", {"Cookie": cookie})
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                raise Refused(401, "Sign in to Komga first.")
            raise

    def user(self):
        return self.me()["id"]

    def answer(self, work):
        try:
            self.send(200, work())
        except Refused as e:
            self.send(e.status, {"error": str(e)})
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception as e:
            print("error:", type(e).__name__, e, flush=True)
            self.send(502, {"error": "Something went wrong. Try again."})

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        query = dict(urllib.parse.parse_qsl(url.query))
        if url.path == "/healthz":
            return self.send(200, {})
        if url.path == "/add":
            self.send_response(302)
            self.send_header("Location", "/add/")
            self.send_header("Content-Length", "0")
            return self.end_headers()
        if url.path == "/add/api/me":
            return self.answer(lambda: {"edit": may_edit(self.me()), "folders": folders(), "manga": MANGA is not None})
        if url.path == "/add/api/books":
            return self.answer(self.books)
        if url.path == "/add/api/details":
            return self.answer(lambda: self.editor() and {"details": looked.get(query.get("path", ""))})
        if url.path == "/add/api/book":
            return self.answer(lambda: self.user() and self.book(query.get("path", "")))
        name = url.path.removeprefix("/add/")
        if url.path.startswith("/add/") and name in FILES:
            file, kind = FILES[name]
            return self.send(200, (PAGE / file).read_bytes(), kind)
        self.send(404, {"error": "Not found."})

    def book(self, path):
        if not (b := in_komga(path)):
            return {}
        return {"id": b["id"], "ready": b["media"]["status"] == "READY", "title": b["metadata"]["title"], "details": looked.get(path)}

    def editor(self):
        me = self.me()
        if not may_edit(me):
            raise Refused(403, "Your account can't change books.")
        return me["id"]

    def books(self):
        """The books whose details can be looked up."""
        self.editor()
        found = [
            {
                "id": b["id"],
                "path": b["url"].removeprefix("/books/"),
                "title": b["metadata"]["title"],
                "author": ", ".join(a["name"] for a in b["metadata"]["authors"] if a["role"] == "writer"),
                "missing": [k for k in ("authors", "releaseDate", "summary") if not b["metadata"][k]],
            }
            for b in admin(f"v1/books?library_id={library()}&size=5000")["content"]
            if not b["deleted"] and b["media"]["mediaProfile"] in ("EPUB", "PDF")
        ]
        return {"books": sorted(found, key=lambda b: b["title"].casefold())}

    def update(self):
        self.same_site()
        if urllib.parse.urlsplit(self.path).path != "/add/api/details":
            raise Refused(404, "Not found.")
        who = self.editor()
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 < size <= 4096:
            raise Refused(400, "That is too long.")
        try:
            ask = json.loads(self.rfile.read(size))
            book, title, author = (" ".join(str(ask[k]).split())[:300] for k in ("id", "title", "author"))
        except (ValueError, KeyError, TypeError):
            raise Refused(400, "That didn't arrive well. Try again.")
        if not title:
            raise Refused(400, "The book needs a title.")
        if not re.fullmatch(r"[0-9A-Z]{8,20}", book):
            raise Refused(404, "This book is gone.")
        try:
            b = admin(f"v1/books/{book}")
        except urllib.error.HTTPError as e:
            raise Refused(404, "This book is gone.") if e.code == 404 else e
        if b["libraryId"] != library() or b["deleted"]:
            raise Refused(404, "This book is gone.")
        meta, new = b["metadata"], {}
        writers = [a["name"] for a in meta["authors"] if a["role"] == "writer"]
        if title != meta["title"]:
            new |= {"title": title, "titleLock": True}
        if author != ", ".join(writers):
            names = [n.strip() for n in author.split(",") if n.strip()]
            others = [a for a in meta["authors"] if a["role"] != "writer"]
            new |= {"authors": [{"name": n, "role": "writer"} for n in names] + others, "authorsLock": bool(names)}
        if new:
            admin(f"v1/books/{book}/metadata", "PATCH", json.dumps(new).encode())
        path = b["url"].removeprefix("/books/")
        looked.pop(path, None)
        try:
            jobs.put_nowait((path, book, ask.get("replace") is True))
        except queue.Full:
            raise Refused(429, "Too many books at once. Try again in a moment.")
        print("details asked by", who + ":", path, flush=True)
        return {"path": path, "changed": bool(new)}

    def do_POST(self):
        self.close_connection = True
        if urllib.parse.urlsplit(self.path).path == "/scan":
            wanted.set()  # nothing is read from the call: it can only ask for a scan
            return self.send(200, {})
        self.answer(self.update)

    def do_PUT(self):
        self.close_connection = True  # a refused upload leaves its body unread
        self.answer(self.upload)

    def same_site(self):
        # Another site can't set this header, nor make the browser claim this origin.
        if self.headers.get("X-Add") != "1" or self.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin":
            raise Refused(403, "Use the page to add books.")

    def upload(self):
        url = urllib.parse.urlsplit(self.path)
        if url.path != "/add/api/books":
            raise Refused(404, "Not found.")
        self.same_site()
        who = self.user()
        query = dict(urllib.parse.parse_qsl(url.query))
        stem, _, ext = query.get("name", "").rpartition(".")
        kind, stem = KINDS.get(ext.lower()), clean(stem)
        if not kind:
            hint = " Komga can't open Kindle files." if ext.lower() in ("mobi", "azw", "azw3", "kfx") else ""
            raise Refused(415, f"Only EPUB, PDF, CBZ and CBR.{hint}")
        manga = query.get("library") == "manga"
        if manga and not MANGA:
            raise Refused(400, "There is no Manga library here.")
        if manga and kind not in ("cbz", "cbr", "epub"):
            raise Refused(415, "Omnibus takes only CBZ, CBR and EPUB. Add a PDF to Books.")
        if not stem:
            raise Refused(400, "This file needs a name.")
        size = int(self.headers.get("Content-Length") or 0)
        if size <= 0:
            raise Refused(411, "This file is empty.")
        if size > MAX:
            raise Refused(413, "This file is over 2 GB.")
        root = MANGA if manga else ROOT
        disk = os.statvfs(root)
        if disk.f_bavail * disk.f_frsize < size + SPARE:
            raise Refused(507, "Not enough space left for this file.")
        if not uploads.acquire(blocking=False):
            raise Refused(429, "Too many uploads at once. Try again in a moment.")
        part = root / f".{uuid.uuid4().hex}.part"  # hidden: not a book to Komga, Chaptarr or Omnibus
        try:
            with open(part, "xb") as f:
                left = size
                while left:
                    data = self.rfile.read(min(left, 1 << 20))
                    if not data:
                        raise ConnectionError
                    f.write(data)
                    left -= len(data)
            found = check(part, kind)
            place = MANGA if manga else folder(clean(query.get("folder", ""), 120) or found or SINGLES)
            book = place / f"{stem}.{kind}"
            try:
                os.link(part, book)  # fails if the name is taken: never replaces a book
            except FileExistsError:
                raise Refused(409, f"“{book.name}” is already {'waiting for Omnibus' if manga else f'in {place.name}'}.")
        finally:
            part.unlink(missing_ok=True)
            uploads.release()
        if manga:
            print("added by", who + ": manga", book.name, size, flush=True)
            return {"manga": True}
        wanted.set()
        path = str(book.relative_to(ROOT))
        print("added by", who + ":", path, size, flush=True)
        # Comics: Open Library knows few, and mixes up their volumes.
        look = kind in ("epub", "pdf")
        if look:
            looked.pop(path, None)
            try:
                jobs.put_nowait((path,))
            except queue.Full:
                look = False
        return {"path": path, "folder": place.name, "look": look}


if __name__ == "__main__":
    os.umask(0o002)
    for old in [*ROOT.glob(".*.part"), *(MANGA.glob(".*.part") if MANGA else [])]:  # left by a restart
        if re.fullmatch(r"\.[0-9a-f]{32}\.part", old.name):
            old.unlink(missing_ok=True)
    threading.Thread(target=scanner, daemon=True).start()
    threading.Thread(target=filler, daemon=True).start()
    http.server.ThreadingHTTPServer(("", int(os.environ.get("PORT", 8080))), Handler).serve_forever()
