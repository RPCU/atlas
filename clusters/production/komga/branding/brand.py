"""RPCU branding for Komga (homepage palette, see ../glance/glance.yml `theme`).

usage: brand.py <application.jar> <branding dir> <output dir>

Komga serves its web UI from the jar (public/). This writes the few files we
change to <output>/public/; that directory comes before the jar on the classpath.
index.html is taken from the jar, so its hashed script names always match.
Any error leaves the output empty: Komga then starts with its stock look.
"""
import hashlib, json, pathlib, shutil, sys, traceback, zipfile

jar, src, out = sys.argv[1], pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3])
pub = out / "public"
IMAGES = {
    "favicon.png": ["favicon-16x16.png", "favicon-32x32.png", "favicon.ico"],
    "touch-icon.png": ["apple-touch-icon.png"],
    "icon-192.png": ["android-chrome-192x192.png"],
    "icon-512.png": ["android-chrome-512x512.png", "img/rpcu.png"],
    "maskable-192.png": ["maskable_icon_x192.png"],
    "maskable-512.png": ["maskable_icon_x512.png", "maskable_icon.png"],
}

# /login?local shows the password form that rpcu.css hides
LOCAL_LOGIN = (
    "<script>if (/[?&]local/.test(location.search)) "
    "document.documentElement.dataset.localLogin = 1</script>"
)

shutil.rmtree(pub, ignore_errors=True)
try:
    with zipfile.ZipFile(jar) as z:
        index = z.read("public/index.html").decode()
        manifest = json.loads(z.read("public/manifest.json"))
    if index.count("</head>") != 1:
        raise ValueError("unexpected index.html")
    css = (src / "rpcu.css").read_bytes()
    link = f"/css/rpcu.css?v={hashlib.sha256(css).hexdigest()[:12]}"
    js = (src / "add-books.js").read_bytes()
    script = f'<script type="module" src="/js/add-books.js?v={hashlib.sha256(js).hexdigest()[:12]}"></script>'
    index = index.replace("</head>", f'<link href="{link}" rel="stylesheet">{LOCAL_LOGIN}{script}</head>')
    manifest.update(name="RPCU Komga", background_color="#101728", theme_color="#101728")

    for d in ("css", "img", "js"):
        (pub / d).mkdir(parents=True, exist_ok=True)
    (pub / "css/rpcu.css").write_bytes(css)
    (pub / "js/add-books.js").write_bytes(js)
    (pub / "manifest.json").write_text(json.dumps(manifest))
    for name, targets in IMAGES.items():
        for t in targets:
            shutil.copyfile(src / name, pub / t)
    (pub / "index.html").write_text(index)
except Exception:
    traceback.print_exc()
    shutil.rmtree(pub, ignore_errors=True)
