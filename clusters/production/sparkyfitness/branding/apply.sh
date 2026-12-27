#!/bin/sh
# Run before the image's entrypoint (deploy-frontend.yaml `command`): adds rpcu.css to the
# page and replaces the logo and icons. A file that upstream renames is skipped.
W=/usr/share/nginx/html
B=/branding
cp "$B/rpcu.css" "$W/rpcu.css"
put() { if [ -f "$W/$2" ]; then cp "$B/$1" "$W/$2"; else echo "rpcu branding: $2 not found"; fi; }
put logo.webp images/SparkyFitness.webp
put icon-192.png images/icons/icon-192x192.png
put icon-512.png images/icons/icon-512x512.png
put favicon.png favicon.ico
# Changes with the branding and with upstream's page: without the page, browsers keep the old
# one after an upgrade, whose files are gone (blank page).
V=$(cat "$B"/* "$W/index.html" | md5sum | cut -c1-8)
sed -i "s#</head>#<link rel=\"stylesheet\" href=\"/rpcu.css?$V\"></head>#" "$W/index.html"
# The service worker keeps a copy of these files until their revision changes.
sed -i -E "s#(url:\"(index\.html|images/icons/[^\"]*)\",revision:\")[0-9a-f]*#\1$V#g" "$W/sw.js"
grep -q "rpcu.css?$V" "$W/index.html" && grep -q "index.html\",revision:\"$V" "$W/sw.js" || echo "rpcu branding: index.html or sw.js changed upstream"
exit 0
