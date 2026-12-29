#!/usr/bin/env bash
# Checks the lock buttons, the dossier page and the RPCU look against a real Paperless. Run it before
# merging a Paperless update, from its branch: it takes the image, the Django app
# and the pages from this checkout. About two minutes.
#
#   infrastructure/paperless/test/check.sh
#
# It starts a throwaway Paperless in the namespace paperless-test of production
# (no real data in it), and deletes it at the end. Screenshots stay in $OUT.
set -euo pipefail

if [ -z "${IN_NIX:-}" ]; then
  exec env IN_NIX=1 nix shell nixpkgs#{chromium,caddy,nodejs,yq-go,imagemagick,kubectl,qpdf,unzip,curl} -c "$0" "$@"
fi

here=$(cd "$(dirname "$0")" && pwd)
pages=$here/../../../clusters/production/paperless
OUT=${OUT:-$(mktemp -d)}
export OUT
kube=(kubectl --context "${CONTEXT:-rpcu/kubernetes-admin@production-ktc4b}" -n paperless-test)
k() { "${kube[@]}" "$@"; }

pids=()
clean() {
  for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
  k delete namespace paperless-test --wait=false 2>/dev/null
}
k create namespace paperless-test # stops here if one is already running
trap clean EXIT

# The real files, with this checkout's image.
resource() { yq ".spec.resources[] | select(.id == \"$1\") | .template" "$here/../rgd.yaml"; }
mkdir -p "$OUT/app" "$OUT/lock" "$OUT/portal"
for file in __init__.py apps.py web.py; do
  resource owner | yq ".data[\"$file\"]" >"$OUT/app/$file"
done
IMAGE=$(resource deployment | yq '.spec.template.spec.containers[] | select(.name == "paperless") | .image')
export IMAGE
echo "Testing $IMAGE"
k create configmap owner --from-file="$OUT/app"
yq '(.spec.containers[] | select(.name == "paperless") | .image) = strenv(IMAGE)' "$here/pod.yaml" | k apply -f -

cp "$pages"/lock/* "$OUT/lock/"
for image in logo favicon; do cp "$pages/portal/$image.img" "$OUT/portal/$image.png"; done
{
  printf ':18080 {\n'
  sed -n '/redir \/lock \/lock/,/^\t}$/p' "$pages/portal/Caddyfile" | sed "s#root \* /#root * $OUT/#"
  printf '\thandle {\n\t\treverse_proxy localhost:18081\n\t}\n}\n'
} >"$OUT/Caddyfile"

fonts=$(nix build --no-link --print-out-paths nixpkgs#dejavu_fonts)/share/fonts
printf '<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>%s</dir><cachedir>%s</cachedir></fontconfig>' \
  "$fonts" "$OUT/fontcache" >"$OUT/fonts.conf"
export FONTCONFIG_FILE=$OUT/fonts.conf
paper() {
  magick -size 1240x1754 xc:white -font "$fonts/truetype/DejaVuSans.ttf" -pointsize 48 \
    -fill black -annotate +120+300 "$1" -density 150 "$2"
}
paper 'Medical report 4471' "$OUT/report.pdf"
paper 'Photo of a contract' "$OUT/photo.jpg"
paper 'Identity card' "$OUT/identity.jpg"
paper 'Salary 2020' "$OUT/salary.pdf"

echo "Waiting for Paperless to start"
k wait --for=condition=Ready pod/test --timeout=180s
# Not through k(): $! must be kubectl itself, to stop it at the end.
"${kube[@]}" port-forward pod/test 18081:8000 >/dev/null &
pids+=($!)
XDG_DATA_HOME=$OUT XDG_CONFIG_HOME=$OUT caddy run --adapter caddyfile --config "$OUT/Caddyfile" 2>/dev/null &
pids+=($!)
chromium --headless --no-sandbox --disable-gpu --remote-debugging-port=18792 \
  --user-data-dir="$OUT/browser" about:blank >/dev/null 2>&1 &
pids+=($!)

# The tunnel to the pod takes a moment: a page opened too early stays an error.
for _ in {1..60}; do
  curl -sf -o /dev/null http://localhost:18080/dashboard && break
  sleep 0.5
done

status=0
node "$here/check.mjs" || status=$?
echo "Screenshots: $OUT"
exit "$status"
