// RPCU layer for Ente's web app: the RPCU (Zitadel) login says who you are,
// the master password encrypts your photos. Injected by nginx (web/nginx.conf);
// wording in web/strings.sed; the code page is RPCU/ente-code
// (`/login?next=login|switch|signup|verify`).
//
// Flow:
// - Login form (/ and /login): a trip through the RPCU login (?next=login)
//   comes back with the verified email (#rpcu-email=), grayed and locked. If
//   the account exists, Ente's own next step asks for the master password;
//   if not, on to /signup.
// - Sign-up form ("Set your master password"): same email, locked; the person
//   only chooses the master password.
// - /verify: a silent trip (?next=verify) brings back the code Ente just made
//   (#rpcu-code=); it is typed in and Ente submits.
// - "Use another RPCU account" (?next=switch) opens Zitadel's account picker.
// - No plan page after sign-up: everyone gets 200 GB (maintenance.yaml), so
//   Ente's "choose a plan" step is skipped.
//
// The email is kept in memory for the current visit only (plus 10 minutes in
// sessionStorage to survive the jump from login to /signup), so a logout or
// another Zitadel account always shows the right one. Values arrive in the
// URL fragment, which never reaches a server, and are removed at once. They
// are only accepted within two minutes of a trip this page started: a crafted
// link with #rpcu-email= or #rpcu-code= is ignored.
// Automatic trips: at most one per kind per minute, then a button.
//
// Branding (with web/style.css): Ente's wordmark becomes the RPCU logo, the
// login screens' side panel gets the RPCU colours and raccoon, the tab title
// says RPCU Photos. Ente's own elements are hidden with a class, never
// removed: React owns them.
//
// UPGRADES: everything of Ente this file relies on is in ENTE below.
// web/prepare.sh checks each item against Ente's files at every pod start
// and refuses to start the new version if one is gone. Change both together.
(() => {
  const ENTE = {
    emailField: 'input[name="email"]',
    confirmField: 'input[name="confirmPassword"]', // only the sign-up form has it
    referralField: 'input[name="referral"]',
    accountLookup: "/users/srp/attributes?email=", // 404: no account yet
    loginPath: /^\/(login(\.html)?\/?)?$/,
    signupPath: /^\/signup(\.html)?\/?$/,
    verifyPath: /^\/verify(\.html)?\/?$/,
    wordmark: 'svg[viewBox="0 0 844 264"]', // EnteLogo (ente-wordmark.ts)
    authPicture: 'img[src$="/images/auth-ducky.svg"]', // only on the login screens
    authArt: 'img[src$="/images/auth-ducky.svg"], canvas', // the duck, still and animated
    title: /\bEnte Photos\b|^Ente\b/,
    planPath: /^\/plan(\.html)?\/?$/, // shown once after sign-up
    managePlan: "Manage subscription", // settings search entry (manage_plan), English only
    justSignedUp: "justSignedUp", // localStorage flag that sends there
  };
  const RPCU = {
    codePage: "https://photos-code.rpcu.io/login?next=",
    appsGuide: "https://docs.rpcu.io/services/ente-photos#phone-and-desktop-apps",
    // RPCU Photos account (photos-code.rpcu.io): sign-in codes (ente-code) and
    // other apps under /apps (the Ente-to-Immich bridge, RPCU/ente-immich).
    account: "https://photos-code.rpcu.io/",
    otherApps: "https://photos-code.rpcu.io/apps",
    api: "https://photos-api.rpcu.io",
    tripEvery: 60_000,
    tripValid: 2 * 60_000,
    signupWindow: 10 * 60_000,
  };

  // --- small helpers -------------------------------------------------------

  const store = {
    get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } },
    del: (k) => { try { sessionStorage.removeItem(k); } catch { /* private mode */ } },
  };

  // Can this browser keep a mark between pages? If not (site storage
  // blocked), never travel on our own: it would loop.
  const canStore = (() => {
    try {
      sessionStorage.setItem("rpcu-probe", "1");
      sessionStorage.removeItem("rpcu-probe");
      return true;
    } catch {
      return false;
    }
  })();

  // Each trip carries a random token (?s=) that the code page sends back
  // (#rpcu-s=). What comes back is accepted only with the token of a trip of
  // an expected kind started less than two minutes ago; tokens are used up.
  // So neither a crafted link nor another site racing a popup can plant an
  // email or a code.
  const leave = (next) => {
    const token = crypto.randomUUID();
    store.set(`rpcu-sent-${next}`, JSON.stringify({ token, at: Date.now() }));
    return `${RPCU.codePage}${next}&s=${token}`;
  };
  const cameBackFrom = (kinds, token) => {
    let ok = false;
    for (const k of kinds) {
      try {
        const mark = JSON.parse(store.get(`rpcu-sent-${k}`) || "null");
        if (mark && token && mark.token === token && Date.now() - mark.at < RPCU.tripValid) ok = true;
      } catch { /* ignore */ }
      store.del(`rpcu-sent-${k}`);
    }
    return ok;
  };

  // Our fragment (#rpcu-…): read once, then gone from the address; null
  // unless it answers one of our own trips.
  const takeFragment = (kinds) => {
    const params = new URLSearchParams(location.hash.slice(1));
    if (![...params.keys()].some((k) => k.startsWith("rpcu-"))) return null;
    history.replaceState(history.state, "", location.pathname + location.search);
    return cameBackFrom(kinds, params.get("rpcu-s")) ? params : null;
  };

  // One automatic trip per kind per minute; false means "show a button".
  const trip = (next) => {
    if (!canStore) return false;
    const key = `rpcu-trip-${next}`;
    if (Date.now() - Number(store.get(key) || 0) < RPCU.tripEvery) return false;
    store.set(key, String(Date.now()));
    location.assign(leave(next));
    return true;
  };

  // React keeps its own copy of a field's value: use the native setter and
  // announce it, as typing would.
  const type = (input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  // A field's whole block (label, box, help text), without class names.
  const fieldBlock = (input) => {
    let el = input;
    while (
      el.parentElement &&
      el.parentElement.tagName !== "FORM" &&
      el.parentElement.querySelectorAll("input, button").length === 1
    ) el = el.parentElement;
    return el;
  };

  // An RPCU link or button (styles: web/style.css).
  const link = (id, label, next, near, { after = false, plain = false } = {}) => {
    if (document.getElementById(id) || !near || !near.parentElement) return;
    const a = document.createElement("a");
    a.id = id;
    a.href = RPCU.codePage + next;
    a.textContent = label;
    a.className = plain ? "rpcu-link" : "rpcu-button";
    // The token is made when clicked (the click runs before the navigation).
    a.addEventListener("click", () => { a.href = leave(next); });
    near.parentElement.insertBefore(a, after ? near.nextSibling : near);
  };

  // --- the locked email ----------------------------------------------------

  let confirmed = null; // the email the RPCU login gave, this visit only
  let justBack = false; // came back from the RPCU login on this page

  const takeEmail = () => {
    const fresh = takeFragment(["login", "switch", "signup"])?.get("rpcu-email");
    if (fresh) {
      confirmed = fresh;
      justBack = true;
    }
  };

  const stop = (e) => e.preventDefault();
  const lock = (input, email) => {
    store.set("rpcu-confirming", email); // /verify only types codes for it
    if (input.value !== email) type(input, email);
    input.readOnly = true;
    input.tabIndex = -1;
    input.setAttribute("aria-readonly", "true");
    input.title = "Set by your RPCU login";
    input.classList.add("rpcu-locked");
    (input.parentElement || input).classList.add("rpcu-locked-box");
    if (!input.dataset.rpcuLocked) {
      input.dataset.rpcuLocked = "1";
      for (const ev of ["beforeinput", "keydown", "paste", "drop", "cut", "mousedown"]) {
        input.addEventListener(ev, stop, true);
      }
      input.addEventListener("focus", () => input.blur(), true);
    }
    link("rpcu-switch", "Use another RPCU account", "switch", fieldBlock(input), { after: true, plain: true });
  };

  // --- pages ---------------------------------------------------------------

  const onLogin = (input) => {
    takeEmail();
    if (!confirmed) {
      if (!trip("login")) link("rpcu-button", "Log in with RPCU", "login", fieldBlock(input));
      return;
    }
    lock(input, confirmed);
    if (!justBack) return;
    justBack = false; // once per return from the RPCU login: no loops
    const email = confirmed;
    fetch(RPCU.api + ENTE.accountLookup + encodeURIComponent(email))
      .then((res) => {
        if (res.status === 404) {
          store.set("rpcu-signup", JSON.stringify({ email, at: Date.now() }));
          location.assign("/signup");
        } else if (res.ok && input.form) {
          input.form.requestSubmit();
        }
      })
      .catch(() => { /* offline: the person presses the button */ });
  };

  const onSignup = (input) => {
    takeEmail();
    if (!confirmed) {
      try {
        const kept = JSON.parse(store.get("rpcu-signup") || "null");
        if (kept && Date.now() - kept.at < RPCU.signupWindow) confirmed = kept.email;
      } catch { /* ignore */ }
      store.del("rpcu-signup");
    }
    if (!confirmed) {
      if (!trip("signup")) link("rpcu-button", "Log in with RPCU", "signup", fieldBlock(input));
      return;
    }
    lock(input, confirmed);
    const referral = document.querySelector(ENTE.referralField);
    if (referral) fieldBlock(referral).classList.add("rpcu-hidden");
  };

  // The code from the RPCU login, kept in memory until the form is drawn.
  let pendingCode = null;

  const onVerify = () => {
    const back = takeFragment(["verify"]);
    if (back) {
      const code = back.get("rpcu-code");
      // Only for the address being confirmed: with several RPCU accounts,
      // never spend one of Ente's limited tries on another account's code.
      if (code && /^\d{6}$/.test(code) && back.get("rpcu-email") === store.get("rpcu-confirming")) {
        pendingCode = code;
      }
    }
    const first = document.querySelector("form input");
    if (!first) return; // not drawn yet
    if (pendingCode) {
      type(first, pendingCode);
      pendingCode = null;
    } else if (!back && !trip("verify")) {
      link("rpcu-button", "Log in with RPCU to get your code", "verify", fieldBlock(first));
    } else if (back) {
      link("rpcu-button", "Log in with RPCU to get your code", "verify", fieldBlock(first));
    }
  };

  // --- branding --------------------------------------------------------------

  // Ente's selling points on the login panel ("10 GB free forever"…) do not
  // apply here. Found by shape, in any language: a list of rows that each
  // start with an icon.
  const hideChecklist = (panel, wordmark) => {
    for (const el of panel.querySelectorAll("*")) {
      const rows = [...el.children];
      if (
        rows.length >= 2 &&
        !el.contains(wordmark) &&
        rows.every((r) => r.querySelector("svg") && r.textContent.trim())
      ) el.classList.add("rpcu-hidden");
    }
  };

  // The apps' server setting is hidden (tap the welcome screen 7 times):
  // point to the guide, where Ente's selling points were.
  const appsLink = (panel) => {
    if (panel.querySelector(".rpcu-apps-link")) return;
    const a = document.createElement("a");
    a.className = "rpcu-apps-link";
    a.href = RPCU.appsGuide;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Phone or desktop app? How to set it up →";
    const list = panel.querySelector(".rpcu-hidden:not(svg):not(img):not(canvas)");
    if (list) list.after(a);
    else panel.append(a);
  };

  // Greens Ente hardcodes in components (gallery Upload, Share album, links),
  // found by colour so it survives updates. Each element is checked once.
  const enteGreens = new Set(["rgb(8, 194, 37)", "rgb(7, 174, 33)", "rgb(6, 157, 30)", "rgb(7, 168, 32)"]);
  const seen = new WeakSet();
  // Settings: under the storage card (Ente's own data-sidebar-subscription
  // attribute), the RPCU Photos account: what each of its two pages is for.
  const accountLinks = () => {
    const card = document.querySelector("[data-sidebar-subscription]");
    if (!card || document.querySelector(".rpcu-account")) return;
    const box = document.createElement("div");
    box.className = "rpcu-account";
    const heading = document.createElement("p");
    heading.textContent = "RPCU Photos account";
    box.append(heading);
    for (const [href, title, hint] of [
      [RPCU.otherApps, "Your photos in other apps", "Show them in Dawarich (on your map), TREK (in your trips) and other apps that work with Immich."],
      [RPCU.account, "Phone and desktop apps", "How to set up the Ente app on another device, and the sign-in codes it asks for."],
    ]) {
      const a = document.createElement("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener";
      const b = document.createElement("b");
      b.textContent = title;
      const span = document.createElement("span");
      span.textContent = hint;
      a.append(b, span);
      box.append(a);
    }
    (card.parentElement || card).after(box);
  };

  // The settings search also offers Ente's plan picker: leave it out.
  const hidePlans = () => {
    for (const el of document.querySelectorAll('[role="option"], li, .MuiMenuItem-root')) {
      if (el.textContent.trim() === ENTE.managePlan) el.classList.add("rpcu-hidden");
    }
  };

  const recolour = () => {
    for (const el of document.querySelectorAll("button, a, [role=button]")) {
      if (seen.has(el)) continue;
      seen.add(el);
      const style = getComputedStyle(el);
      if (enteGreens.has(style.backgroundColor)) el.classList.add("rpcu-accent-bg");
      else if (enteGreens.has(style.color)) el.classList.add("rpcu-accent-text");
    }
    // The gallery's menu rail starts with Ente's logo button.
    const home = document.querySelector("nav > .MuiButton-root:first-child:not(.rpcu-rail-logo)");
    if (home && home.children.length === 1 && home.firstElementChild.tagName === "svg") {
      home.classList.add("rpcu-rail-logo");
    }
  };

  const brand = () => {
    recolour();
    hidePlans();
    accountLinks();
    for (const svg of document.querySelectorAll(`${ENTE.wordmark}:not(.rpcu-hidden)`)) {
      svg.classList.add("rpcu-hidden");
      const mark = document.createElement("span");
      mark.className = "rpcu-wordmark";
      mark.setAttribute("role", "img");
      mark.setAttribute("aria-label", "RPCU Photos");
      mark.innerHTML = "<span>RPCU <b>Photos</b></span>";
      mark.style.fontSize = `${Math.max(14, (Number(svg.getAttribute("height")) || 18) * 0.9)}px`;
      svg.after(mark);
      // The login screens' side panel: the first coloured box around the logo
      // that also holds Ente's login picture (the duck). The logo is also in
      // the gallery's top bar and sidebar: those are never touched.
      for (let el = svg.parentElement; el && el !== document.body; el = el.parentElement) {
        const bg = getComputedStyle(el).backgroundColor;
        if (bg && bg !== "transparent" && !bg.endsWith(", 0)")) {
          if (el.querySelector(ENTE.authPicture)) {
            el.classList.add("rpcu-auth-panel");
            for (const art of el.querySelectorAll(ENTE.authArt)) art.classList.add("rpcu-hidden");
            hideChecklist(el, svg);
            appsLink(el);
          }
          break;
        }
      }
    }
    if (ENTE.title.test(document.title)) {
      document.title = document.title.replace(ENTE.title, "RPCU Photos");
    }
  };

  // --- routing -------------------------------------------------------------

  // Ente's plan page only follows a sign-up (its justSignedUp flag): drop the
  // flag and go to the gallery, as Ente's own "continue" would.
  const skipPlan = () => {
    try {
      localStorage.removeItem(ENTE.justSignedUp);
    } catch { /* storage blocked: Ente can't sign in either */ }
    if (ENTE.planPath.test(location.pathname)) {
      location.replace("/gallery");
      return true;
    }
    return false;
  };

  const update = () => {
    if (skipPlan()) return;
    brand();
    const path = location.pathname;
    const email = document.querySelector(ENTE.emailField);
    if (ENTE.verifyPath.test(path)) return onVerify();
    if (email && document.querySelector(ENTE.confirmField)) return onSignup(email);
    if (email && ENTE.loginPath.test(path)) return onLogin(email);
    pendingCode = null;
    if (!ENTE.signupPath.test(path) && !ENTE.loginPath.test(path)) {
      confirmed = null; // left the login pages (signed in, logged out…): ask again next time
    }
    for (const id of ["rpcu-button", "rpcu-switch"]) document.getElementById(id)?.remove();
  };

  // Next.js changes pages without reloading: watch the DOM, at most once per
  // frame.
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      update();
    });
  }).observe(document.documentElement, { childList: true, subtree: true });
  update();
})();
