"""Fills in what Komga lacks about a book, from Open Library (openlibrary.org).

Only when sure it is the same book, only fields that are empty, and never the file.
Only the title, author or ISBN is sent. Anyone can edit Open Library: its text is
kept as plain text.
"""
import html, json, re, unicodedata, urllib.parse, urllib.request

SITE = "https://openlibrary.org"
COVERS = "https://covers.openlibrary.org"


def fetch(url, limit=2 << 20):
    req = urllib.request.Request(url, headers={"User-Agent": "komga-add"})
    with urllib.request.urlopen(req, timeout=25) as r:
        data = r.read(limit + 1)
    if len(data) > limit:
        raise ValueError("too big")
    return data


def words(text):
    text = unicodedata.normalize("NFKD", text.casefold())
    return re.findall(r"\w+", "".join(c for c in text if not unicodedata.combining(c)).replace("'", "").replace("\u2019", ""))


def titles(text):
    """A title as words, with and without its subtitle."""
    found = {tuple(words(t)) for t in (text, re.split(r"[:(\[]| [-\u2013\u2014] ", text)[0])}
    return {t[1:] if len(t) > 1 and t[0] in ("the", "a", "an", "le", "la", "les") else t for t in found if t}


def same_author(a, b):
    a, b = words(a), words(b)
    return bool(a and b) and (a[-1] in b or b[-1] in a)


def guesses(title, authors, stem, folder):
    """(title, authors) to try: what Komga says, then what the file's name says."""
    yield title, authors or [folder] * bool(folder)
    left, dash, right = stem.partition(" - ")
    if dash:
        yield right, [left]
        yield left, [right]


def pick(docs, title, authors):
    """The first work with this title and author, one without a subtitle of its own if any."""
    docs = [d for d in docs if titles(d["title"]) & titles(title)]
    docs = [d for d in docs if any(same_author(a, b) for a in authors for b in d.get("author_name", []))]
    return min(docs, key=lambda d: words(d["title"]) != words(title), default=None)


def search(**query):
    query |= {"fields": "key,title,author_name,first_publish_year,cover_i", "limit": 20}
    return json.loads(fetch(f"{SITE}/search.json?{urllib.parse.urlencode(query)}"))["docs"]


def find(title, authors, isbn, stem, folder):
    if re.fullmatch(r"[0-9]{9,12}[0-9Xx]", isbn):
        for d in search(q=f"isbn:{isbn}"):
            if d.get("author_name") and titles(d["title"]) & titles(title):
                return d
    for t, hints in guesses(title, authors, stem, folder):
        # A title alone is not enough: "My diary" is also someone's book.
        if words(t) and hints and (d := pick(search(title=t, author=hints[0]), t, hints)):
            return d
    return None


def plain(text):
    text = text.get("value", "") if isinstance(text, dict) else text or ""
    text = re.split(r"\n-{4,}|\(\[source\]|\[source\]|\n *\[\d+\]:", text, flags=re.I)[0]
    text = re.sub(r"\[([^\]]+)\](\([^)]*\)|\[\d+\])", r"\1", text)
    text = re.sub(r"<[^>]*>", "", html.unescape(text)).replace("<", "").replace("**", "").replace("*", "")
    return "".join(c for c in text if c == "\n" or unicodedata.category(c)[0] != "C").strip()[:4000]


def complete(book, folder, has_cover, replace=False):
    """(what to change in Komga, cover or None, title and author found), or None.

    replace: a year, summary, link and cover already there are changed too.
    """
    meta, stem = book["metadata"], book["name"]
    authors = [a["name"] for a in meta["authors"] if a["role"] == "writer"]
    work = find(meta["title"], authors, re.sub(r"[ -]", "", meta["isbn"]), stem, folder)
    if not work or not re.fullmatch(r"/works/OL\d+W", work["key"]):
        return None
    new = {}
    free = lambda k: replace or not meta[k] and not meta[k + "Lock"]
    if meta["title"] == stem != plain(work["title"]) and not meta["titleLock"]:
        new["title"] = plain(work["title"])
    if not meta["authors"] and not meta["authorsLock"]:
        new["authors"] = [{"name": plain(n), "role": "writer"} for n in work["author_name"][:3]]
    if free("releaseDate") and 1000 <= work.get("first_publish_year", 0) <= 2100:
        new["releaseDate"] = f"{work['first_publish_year']}-01-01"
    if free("summary"):
        if text := plain(json.loads(fetch(SITE + work["key"] + ".json")).get("description")):
            new["summary"] = text
    if free("links"):
        new["links"] = [{"label": "Open Library", "url": SITE + work["key"]}]
    # Locked, or Komga would empty them when it reads the file again.
    new |= {f"{k}Lock": True for k in list(new)}
    cover = None
    if (replace or not has_cover) and isinstance(work.get("cover_i"), int) and work["cover_i"] > 0:
        data = fetch(f"{COVERS}/b/id/{work['cover_i']}-L.jpg?default=false", 8 << 20)
        cover = data if data.startswith(b"\xff\xd8\xff") else None
    return new, cover, f"{plain(work['title'])}, by {plain(work['author_name'][0])}"
