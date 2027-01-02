# Makes admins of the people who sign in through the admin page's oauth2-proxy.
# Only the Zitadel administration project gets through that proxy, and HolyArrs
# ignores role headers, so a newcomer there would otherwise be a member.
# Runs beside HolyArrs in its pod and talks to it on localhost. It reads people
# with the API key; only when someone needs promoting does it sign in as the
# owner (making an admin needs the owner or a "control" key).
import json, time, urllib.error, urllib.request, http.cookiejar

BASE = "http://127.0.0.1:6262"
ISSUER = "https://holyarrs.production.rpcu.lan"  # HOLYARRS_FORWARD_AUTH_ISSUER


def secret(path):
    with open(path) as f:
        return f.read().strip()


def call(opener, method, path, body=None, headers=None):
    h = {"Content-Type": "application/json", "Origin": BASE}
    h.update(headers or {})
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, method=method, data=data, headers=h)
    with opener.open(req, timeout=30) as r:
        return json.loads(r.read() or b"null")


def to_promote(users):
    for u in users:
        proxied = any(
            l.get("kind") == "forward_auth" and l.get("issuer") == ISSUER
            for l in u.get("sso_links") or []
        )
        if proxied and u.get("role") == "member" and u.get("state") == "active":
            yield u


def once():
    plain = urllib.request.build_opener()
    key = {"X-Api-Key": secret("/run/secrets/api-key/api-key")}
    users = call(plain, "GET", "/api/v1/users", headers=key)
    users = users.get("users", []) if isinstance(users, dict) else users
    todo = list(to_promote(users))
    if not todo:
        return
    session = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar())
    )
    login = call(session, "POST", "/api/v1/auth/login",
                 {"name": "admin", "password": secret("/run/secrets/owner/password")})
    csrf = {"X-CSRF-Token": login["csrf"]}
    try:
        for u in todo:
            call(session, "PUT", "/api/v1/users/%d" % u["id"], {"role": "admin"}, csrf)
            print("made admin: %s (id %d)" % (u.get("name"), u["id"]), flush=True)
    finally:
        try:
            call(session, "POST", "/api/v1/auth/logout", {}, csrf)
        except Exception:
            pass


while True:
    try:
        once()
    except Exception as e:  # HolyArrs starting, restarting...: try again later
        msg = e.read().decode()[:200] if isinstance(e, urllib.error.HTTPError) else e
        print("promote-admins:", msg, flush=True)
    time.sleep(60)
