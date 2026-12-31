# RPCU layer, the same in the three apps: web/script.js (login via RPCU,
# branding), web/style.css, the RPCU icons. Files are served from the
# ConfigMap as /rpcu/<name> (key rpcu-<name>). The wording is web/strings.sed.
sub_filter '</head>' '<link rel="stylesheet" href="/rpcu/style.css"><link rel="manifest" href="/rpcu/manifest.json"><link rel="apple-touch-icon" href="/rpcu/touch-icon.png"><meta name="theme-color" content="#101728"><script src="/rpcu/script.js" defer></script></head>';
sub_filter '>Ente Photos</title>' '>RPCU Photos</title>';
sub_filter_once on;
location ~ ^/rpcu/(script\.js|style\.css|manifest\.json|icon\.png|favicon\.png|touch-icon\.png)$ {
    alias /etc/nginx/conf.d/rpcu-$1;
    include /etc/nginx/conf.d/headers.inc;
    add_header Cache-Control "no-cache" always;
}
# Ente's favicon, wherever its pages point to it.
location = /images/favicon.png {
    alias /etc/nginx/conf.d/rpcu-favicon.png;
    include /etc/nginx/conf.d/headers.inc;
    add_header Cache-Control "no-cache" always;
}
