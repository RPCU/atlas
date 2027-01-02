# Sets HolyArrs' custom CSS to branding/rpcu.css (with the RPCU icon inlined).
# HolyArrs keeps it in its database (backed up); the config file can't hold it.
# usage: python3 apply.py <holyarrs base url> <api key file>
#   e.g. kubectl -n media port-forward deploy/holyarrs 16262:6262, then
#   python3 apply.py http://localhost:16262 key.txt   (key: secret holyarrs-api-key)
import base64, json, pathlib, sys, urllib.request

here = pathlib.Path(__file__).parent
icon = base64.b64encode((here / "icon-192.img").read_bytes()).decode()
css = (here / "rpcu.css").read_text().replace("__ICON__", "data:image/png;base64," + icon)
base, keyfile = sys.argv[1], sys.argv[2]
req = urllib.request.Request(
    base + "/api/v1/settings/theme/css", method="PUT",
    data=json.dumps({"css": css}).encode(),
    headers={"Content-Type": "application/json", "X-Api-Key": pathlib.Path(keyfile).read_text().strip()},
)
with urllib.request.urlopen(req) as r:
    print(r.status, len(css), "bytes")
