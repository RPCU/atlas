// Runs before Twenty starts and points its open-source "Google" login at
// Zitadel. Google's login is plain OpenID Connect, so only the addresses, the
// scope and the button label change.
//
// Twenty's own OIDC/SAML login is a paid Enterprise feature. It stays off and
// nothing marked "@license Enterprise" is touched here. Twenty is AGPLv3: this
// file is the published source of our change.
//
// Every edit must match exactly once. After an update that moves this code the
// container stops here with a message, rather than running without its login.
const fs = require("fs");
const path = require("path");

const dist = "/app/packages/twenty-server/dist";

function edit(file, edits) {
  let text = fs.readFileSync(file, "utf8");
  if (text.includes("@license Enterprise")) {
    throw new Error(`${file} is Enterprise code, not touching it`);
  }
  for (const [from, to] of edits) {
    if (text.includes(to)) continue; // container restart, already done
    const found = text.split(from).length - 1;
    if (found !== 1) {
      throw new Error(`${file}: expected 1 match, got ${found}: ${from}`);
    }
    text = text.replace(from, () => to);
  }
  fs.writeFileSync(file, text);
}

edit(`${dist}/engine/core-modules/auth/strategies/google.auth.strategy.js`, [
  [
    "            passReqToCallback: true\n",
    `            passReqToCallback: true,
            authorizationURL: process.env.ZITADEL_ISSUER + '/oauth/v2/authorize',
            tokenURL: process.env.ZITADEL_ISSUER + '/oauth/v2/token',
            userProfileURL: process.env.ZITADEL_ISSUER + '/oidc/v1/userinfo'
`,
  ],
  [
    "            scope: [\n                'email',",
    "            scope: [\n                'openid',\n                'email',",
  ],
  [
    "        const firstVerifiedEmail =",
    `        const requiredGroup = process.env.ZITADEL_REQUIRED_GROUP;
        if (requiredGroup && ![].concat(profile._json?.groups ?? []).includes(requiredGroup)) {
            throw new _authexception.AuthException('Not allowed to log in here', _authexception.AuthExceptionCode.FORBIDDEN_EXCEPTION);
        }
        const firstVerifiedEmail =`,
  ],
]);

const assets = `${dist}/front/assets`;
const label = '"Continue with Google"';
const english = fs
  .readdirSync(assets)
  .filter((name) => /^en-.*\.js$/.test(name))
  .map((name) => path.join(assets, name));
for (const file of english) {
  const text = fs.readFileSync(file, "utf8");
  if (text.includes(label)) edit(file, [[label, '"Continue with Zitadel"']]);
}

console.log("Zitadel login in place");
