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

// AUTH_GOOGLE_CLIENT_* stay Google's own: the Gmail and Calendar sync uses them.
edit(`${dist}/engine/core-modules/auth/strategies/google.auth.strategy.js`, [
  [
    "twentyConfigService.get('AUTH_GOOGLE_CLIENT_ID')",
    "process.env.ZITADEL_CLIENT_ID",
  ],
  [
    "twentyConfigService.get('AUTH_GOOGLE_CLIENT_SECRET')",
    "process.env.ZITADEL_CLIENT_SECRET",
  ],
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
    // The second scope adds the roles of the "administration" project, where
    // rpcu-admin lives: Zitadel only sends those of the app's own project.
    "            scope: [\n                'openid',\n                'urn:zitadel:iam:org:project:id:370001231734928333:aud',\n                'email',",
  ],
  [
    "            email: firstVerifiedEmail,\n",
    `            email: firstVerifiedEmail,
            isInZitadelGroup: [].concat(profile._json?.groups ?? []).includes(process.env.ZITADEL_GROUP),
`,
  ],
]);

// People in ZITADEL_GROUP join the workspace without an invite, with its default
// role. Everyone else needs an invite. Someone already in keeps their role.
// Leaving the group takes nothing away: remove the person in Twenty too.
edit(`${dist}/engine/core-modules/auth/services/auth.service.js`, [
  [
    "    async signInUpWithSocialSso({ firstName,",
    `    async joinWorkspace(user, profile, provider) {
        const workspaces = await this.workspaceRepository.find({ where: { activationStatus: 'ACTIVE' }, take: 2 });
        // None yet: the usual first sign-up. Several: we can't tell which one.
        if (workspaces.length !== 1) return user;
        const [workspace] = workspaces;
        const signUp = this.signInUpService;
        user ??= await signUp.createNewUserForWorkspace({
            workspace,
            newUserWithPicture: await signUp.computePartialUserFromUserPayload(profile, { provider })
        });
        await signUp.addUserToWorkspaceWithinSeatLimit({ user, workspace });
        return await this.userService.findUserByEmailWithWorkspaces(user.email);
    }
    async signInUpWithSocialSso({ isInZitadelGroup, firstName,`,
  ],
  [
    "        const existingUser = (0, _utils.isDefined)(foundUser) ? await this.reclaimUnverifiedPasswordAccount(foundUser) : foundUser;",
    `        const knownUser = (0, _utils.isDefined)(foundUser) ? await this.reclaimUnverifiedPasswordAccount(foundUser) : foundUser;
        // An empty Twenty makes its first user the admin
        if (!isInZitadelGroup && !(await this.workspaceRepository.exists())) {
            throw new _authexception.AuthException('Not allowed to log in here', _authexception.AuthExceptionCode.FORBIDDEN_EXCEPTION);
        }
        const existingUser = isInZitadelGroup ? await this.joinWorkspace(knownUser, { firstName, lastName, email, picture, locale, isEmailAlreadyVerified: true }, authProvider) : knownUser;`,
  ],
]);

// AUTH_PASSWORD_ENABLED=false only hides the password form: the API behind it
// still creates password accounts, and the very first one becomes the admin.
// Refuse every password operation on the server.
const noPasswords = `
        if (process.env.AUTH_PASSWORD_ENABLED === 'false') {
            throw new _authexception.AuthException('Password login is disabled', _authexception.AuthExceptionCode.FORBIDDEN_EXCEPTION);
        }`;
edit(
  `${dist}/engine/core-modules/auth/auth.resolver.js`,
  [
    "signIn(userCredentials, context) {",
    "signUp(signUpInput, context) {",
    "signUpInWorkspace(signUpInput, context) {",
    "getLoginTokenFromCredentials(getLoginTokenFromCredentialsInput, origin, context) {",
    "emailPasswordResetLink(emailPasswordResetInput, context) {",
    "updatePasswordViaResetToken({ passwordResetToken, newPassword }, context) {",
  ].map((method) => [
    `    async ${method}`,
    `    async ${method}${noPasswords}`,
  ]),
);

// The button's text and logo. Only looks: a miss is reported, not fatal.
const assets = `${dist}/front/assets`;
const logo =
  "data:image/svg+xml;base64," +
  fs.readFileSync(`${__dirname}/logo.svg`).toString("base64");
const looks = {
  text: [/"Continue with Google"/g, () => '"Continue with Zitadel"'],
  logo: [
    // startIcon of the button whose text is message oZyG4C ("Continue with Google")
    /startIcon:[^,;]*\(0,(\w+)\.jsx\)\(\w+,\{\}\):void 0(?=,onClick:\w+,fullWidth:!0,variant:[^{}]*children:\w+\._\(\{id:"oZyG4C"\}\))/g,
    (_, jsx) =>
      `startIcon:(0,${jsx}.jsx)("img",{src:"${logo}",width:16,height:16,alt:""})`,
  ],
};
const done = { text: 0, logo: 0 };
for (const name of fs.readdirSync(assets)) {
  if (!/^(en|SignInUp)-.*\.js$/.test(name)) continue;
  const file = path.join(assets, name);
  const before = fs.readFileSync(file, "utf8");
  let after = before;
  for (const [what, [from, to]] of Object.entries(looks)) {
    after = after.replace(from, (...match) => {
      done[what] += 1;
      return to(...match);
    });
  }
  if (after !== before) fs.writeFileSync(file, after);
}
console.log("Zitadel login in place, button changes:", JSON.stringify(done));
