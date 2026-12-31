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
    authArt: 'img[src$="/images/auth-ducky.svg"], canvas', // the duck, still and animated
    title: /\bEnte Photos\b|^Ente\b/,
  };
  const RPCU = {
    codePage: "https://photos-code.rpcu.io/login?next=",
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

  // Each trip to the code page leaves a mark; what comes back is accepted
  // only if one of the expected marks is fresh, and that mark is used up.
  const leave = (next) => store.set(`rpcu-sent-${next}`, String(Date.now()));
  const cameBackFrom = (kinds) => {
    let ok = false;
    for (const k of kinds) {
      const at = Number(store.get(`rpcu-sent-${k}`) || 0);
      if (Date.now() - at < RPCU.tripValid) ok = true;
      store.del(`rpcu-sent-${k}`);
    }
    return ok;
  };

  // #name=value: read once, then gone from the address; null unless it comes
  // back from one of our own trips.
  const takeFragment = (name, kinds) => {
    const value = new URLSearchParams(location.hash.slice(1)).get(name);
    if (value === null) return null;
    history.replaceState(history.state, "", location.pathname + location.search);
    return cameBackFrom(kinds) ? value : null;
  };

  // One automatic trip per kind per minute; false means "show a button".
  const trip = (next) => {
    const key = `rpcu-trip-${next}`;
    if (Date.now() - Number(store.get(key) || 0) < RPCU.tripEvery) return false;
    store.set(key, String(Date.now()));
    leave(next);
    location.assign(RPCU.codePage + next);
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
    a.addEventListener("click", () => leave(next));
    near.parentElement.insertBefore(a, after ? near.nextSibling : near);
  };

  // --- the locked email ----------------------------------------------------

  let confirmed = null; // the email the RPCU login gave, this visit only
  let justBack = false; // came back from the RPCU login on this page

  const takeEmail = () => {
    const fresh = takeFragment("rpcu-email", ["login", "switch", "signup"]);
    if (fresh) {
      confirmed = fresh;
      justBack = true;
    }
  };

  const stop = (e) => e.preventDefault();
  const lock = (input, email) => {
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

  const onVerify = () => {
    const fresh = takeFragment("rpcu-code", ["verify"]);
    if (fresh && /^\d{6}$/.test(fresh)) store.set("rpcu-code", fresh);
    const first = document.querySelector("form input");
    if (!first) return; // not drawn yet
    const code = store.get("rpcu-code");
    if (code) {
      store.del("rpcu-code");
      type(first, code);
    } else if (!trip("verify")) {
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

  const brand = () => {
    for (const svg of document.querySelectorAll(`${ENTE.wordmark}:not(.rpcu-hidden)`)) {
      svg.classList.add("rpcu-hidden");
      const mark = document.createElement("span");
      mark.className = "rpcu-wordmark";
      mark.setAttribute("role", "img");
      mark.setAttribute("aria-label", "RPCU Photos");
      mark.innerHTML = "<span>RPCU <b>Photos</b></span>";
      mark.style.fontSize = `${Math.max(14, (Number(svg.getAttribute("height")) || 18) * 0.9)}px`;
      svg.after(mark);
      // The login screens' side panel: the first coloured box around the logo.
      for (let el = svg.parentElement; el && el !== document.body; el = el.parentElement) {
        const bg = getComputedStyle(el).backgroundColor;
        if (bg && bg !== "transparent" && !bg.endsWith(", 0)")) {
          if (el.getBoundingClientRect().width < innerWidth * 0.7) {
            el.classList.add("rpcu-auth-panel");
            for (const art of el.querySelectorAll(ENTE.authArt)) art.classList.add("rpcu-hidden");
            hideChecklist(el, svg);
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

  const update = () => {
    brand();
    const path = location.pathname;
    const email = document.querySelector(ENTE.emailField);
    if (ENTE.verifyPath.test(path)) return onVerify();
    if (email && document.querySelector(ENTE.confirmField)) return onSignup(email);
    if (email && ENTE.loginPath.test(path)) return onLogin(email);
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
