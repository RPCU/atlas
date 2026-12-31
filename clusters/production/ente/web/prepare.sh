#!/bin/sh
# Prepares Ente's web apps for RPCU (web.yaml init container, Ente's image):
# copies them, points them at our API, puts in the RPCU wording, and CHECKS
# that everything the RPCU layer relies on is still in this version of Ente.
#
# If a check fails, the init container fails: the new pod never starts and
# the old version keeps serving. Fix the RPCU files (the message says which),
# never skip the check. See atlas AGENTS.md "Upgrading Ente".
#
# usage: prepare.sh <Ente's apps dir> <output dir> <RPCU files dir>
set -eu
src=$1 out=$2 rpcu=$3
API=https://photos-api.rpcu.io
failed=0
fail() { echo "RPCU CHECK FAILED: $*" >&2; failed=1; }

for app in photos albums accounts; do
  rm -rf "${out:?}/$app"
  cp -r "$src/$app" "$out/$app"
done
find "$out" -name '*.js' -exec sed -i "s#ENTE_API_ORIGIN_PLACEHOLDER#$API#g" {} +
if find "$out" -name '*.js' -exec grep -l ENTE_API_ORIGIN_PLACEHOLDER {} + >/dev/null 2>&1; then
  fail "the API placeholder is still in the files"
fi

# 1. Wording: the English translation file, found by a text only it has.
marker='"auth_check_inbox":"Check your inbox"'
english=$(find "$out" -name '*.js' -exec grep -lF "$marker" {} + || true)
echo "$english" | grep -q "^$out/photos/" || fail "no English translation file in photos (marker $marker)"
keys=$(sed -n 's/^s#"\([A-Za-z0-9_]*\)":.*/\1/p' "$rpcu/strings.sed")
for f in $english; do
  for k in $keys; do
    grep -qF "\"$k\":\"" "$f" || fail "translation key $k is gone ($f): update web/strings.sed"
  done
  sed -i -f "$rpcu/strings.sed" "$f"
done

# 2. What web/script.js and web/style.css rely on (their ENTE block and
#    variables). Each line: what to look for in photos' files, and why.
while IFS='|' read -r literal why; do
  [ -n "$literal" ] || continue
  # All files: some calls live in Ente's WebAssembly (Rust) module.
  grep -rqaF -- "$literal" "$out/photos" \
    || fail "\"$literal\" is gone from Ente: $why"
done <<'HOOKS'
name:"email"|script.js ENTE.emailField (login and sign-up email field)
name:"confirmPassword"|script.js ENTE.confirmField (recognises the sign-up form)
name:"referral"|script.js ENTE.referralField (hidden question)
users/srp/attributes|script.js ENTE.accountLookup (does the account exist?)
"/verify"|script.js ENTE.verifyPath
"/signup"|script.js ENTE.signupPath
0 0 844 264|script.js ENTE.wordmark (Ente logo viewBox, swapped for RPCU)
auth-ducky.svg|script.js ENTE.authArt (login panel picture, hidden)
colorSchemeSelector:"class"|style.css (light/dark classes on <html>)
--mui-palette-accent-main|style.css (accent colour variable)
--mui-palette-background-paper|style.css (surface colour variable)
--auth-ui-primary|style.css (login screens' own colour variables)
--auth-ui-link|style.css (login screens' link colour)
--photos-gallery-frame|style.css (gallery wrapper colour, forced to RPCU colours)
data-sidebar-subscription|style.css (settings storage card, plan picker click hidden)
"justSignedUp"|script.js ENTE.justSignedUp (flag that opens the plan page)
"/plan"|script.js ENTE.planPath (plan page after sign-up, skipped)
HOOKS
for f in "$out"/photos/index.html "$out"/albums/index.html "$out"/accounts/index.html; do
  grep -q '</head>' "$f" || fail "$f has no </head> (nginx injects the RPCU files there)"
done

[ "$failed" = 0 ] || exit 1
echo "RPCU layer: all checks passed"
