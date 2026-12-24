#!/bin/sh
# Puts the RPCU branding into jellyfin-web. Runs from the postStart hook, on the
# container's own copy of the web client (fresh at every start).
# usage: apply.sh <branding dir> <jellyfin-web dir>
set -eu
src=$1
web=$2

mkdir -p "$web/rpcu"
for f in icon.png banner.png touch-icon.png favicon.png; do
  cp -L "$src/$f" "$web/rpcu/$f"
done
cp -L "$src/rpcu.css" "$web/rpcu.css"

# index.html is served no-cache; the hash refreshes the CSS after a change.
v=$(sha256sum "$web/rpcu.css" | cut -c1-12)
grep -q 'href="rpcu.css' "$web/index.html" || sed -i \
  -e "s|</head>|<link href=\"rpcu.css?v=$v\" rel=\"stylesheet\"><script>/[?\&]local/.test(location.search)\&\&(document.documentElement.dataset.localLogin=1)</script></head>|" \
  -e 's|href="touchicon\.[^"]*"|href="rpcu/touch-icon.png"|' \
  -e 's|href="favicon\.[^"]*"|href="rpcu/favicon.png"|' \
  -e 's|content="touchicon144\.[^"]*"|content="rpcu/touch-icon.png"|' \
  -e 's|content="#202020"|content="#101728"|' \
  -e 's|content="#333333"|content="#101728"|' \
  "$web/index.html"

# Installed web app (PWA)
cat > "$web/manifest.json" <<'EOF'
{
  "name": "RPCU Jellyfin",
  "short_name": "Jellyfin",
  "description": "RPCU media server",
  "lang": "en-US",
  "start_url": "index.html#/home",
  "theme_color": "#101728",
  "background_color": "#101728",
  "display": "standalone",
  "icons": [
    { "sizes": "180x180", "src": "rpcu/touch-icon.png", "type": "image/png" },
    { "sizes": "512x512", "src": "rpcu/icon.png", "type": "image/png" }
  ]
}
EOF
