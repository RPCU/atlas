// RPCU sign-up for Ente's web app: the RPCU (Zitadel) account confirms the
// email, the master password encrypts the photos. Injected by nginx
// (web/nginx.conf); wording in web/strings.sed. The other half is the code
// page (RPCU/ente-code, `/login?next=signup|verify`).
//
// - the sign-up form (on /signup, and on the home page, which swaps its login
//   form for it without changing the address: recognised by its "confirm
//   password" field): first a trip through photos-code.rpcu.io (Zitadel). It
//   comes back to /signup
//   with the verified email (#rpcu-email=), which is filled in and locked: the
//   person only chooses the master password.
// - /verify: Ente has just created a code. Another (silent, already signed
//   in) trip brings it back (#rpcu-code=) and it is typed in; Ente submits.
//
// Values arrive in the fragment and are removed from the address at once.
// No dependency on Ente's internals beyond the page addresses and its form
// fields' names: if upstream changes them, people fall back to a visible
// "Sign in with RPCU" button. Never more than one automatic trip a minute.
(() => {
  const CODE_PAGE = "https://photos-code.rpcu.io/login?next=";
  const EMAIL_KEY = "rpcu-email";
  const TRIED_KEY = "rpcu-trip-";
  const BUTTON_ID = "rpcu-button";

  const route = () => {
    const m = /^\/(signup|verify)(\.html)?\/?$/.exec(location.pathname);
    if (m && m[1] === "verify") return "verify";
    // Ente's sign-up form, wherever it is drawn: only it asks to confirm the
    // password. /signup also counts before the form is drawn (the fragment).
    if (document.querySelector('input[name="confirmPassword"]')) return "signup";
    return m ? m[1] : null;
  };

  // #rpcu-email=… / #rpcu-code=… : read once, then gone from the address.
  const takeFragment = (name) => {
    const params = new URLSearchParams(location.hash.slice(1));
    const value = params.get(name);
    if (value !== null) {
      history.replaceState(history.state, "", location.pathname + location.search);
    }
    return value;
  };

  const store = {
    get: (k) => { try { return sessionStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { sessionStorage.setItem(k, v); } catch { /* private mode */ } },
  };

  // One automatic trip per page per minute, then only the button.
  const trip = (next) => {
    const last = Number(store.get(TRIED_KEY + next) || 0);
    if (Date.now() - last < 60_000) return false;
    store.set(TRIED_KEY + next, String(Date.now()));
    location.assign(CODE_PAGE + next);
    return true;
  };

  // React keeps its own copy of an input's value: set it through the native
  // setter and announce it, as typing would.
  const type = (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  // A button that looks like Ente's own (copied from its submit button).
  const button = (label, next, before) => {
    if (document.getElementById(BUTTON_ID) || !before || !before.parentElement) return;
    const submit = document.querySelector('button[type="submit"]');
    const look = submit ? getComputedStyle(submit) : null;
    const accent = look ? look.backgroundColor : "#1db954";
    const a = document.createElement("a");
    a.id = BUTTON_ID;
    a.href = CODE_PAGE + next;
    a.textContent = label;
    Object.assign(a.style, {
      display: "block",
      boxSizing: "border-box",
      width: "100%",
      margin: "0 0 16px",
      padding: look ? look.padding : "12px 16px",
      borderRadius: look ? look.borderRadius : "8px",
      border: `1px solid ${accent}`,
      color: accent,
      background: "transparent",
      font: look ? look.font : "600 16px system-ui, sans-serif",
      textAlign: "center",
      textDecoration: "none",
    });
    before.parentElement.insertBefore(a, before);
  };

  // A field's whole block (label, box, help text): the largest ancestor that
  // holds no other input. No class names: Ente's own components change them.
  const fieldBlock = (input) => {
    let el = input;
    while (el.parentElement && el.parentElement.querySelectorAll("input").length === 1) {
      el = el.parentElement;
    }
    return el;
  };

  const onSignup = () => {
    const fresh = takeFragment(EMAIL_KEY);
    if (fresh) store.set(EMAIL_KEY, fresh);
    const email = store.get(EMAIL_KEY);
    const input = document.querySelector('input[name="email"]');
    if (!email) {
      // Not confirmed with RPCU yet: go and do it (or offer to).
      if (!trip("signup") && input) {
        button("Sign up with your RPCU account", "signup", fieldBlock(input));
      }
      return;
    }
    if (!input) return;
    if (input.value !== email) type(input, email);
    if (!input.readOnly) {
      // Filled by Zitadel: grayed and out of reach, like a disabled field
      // (not `disabled`, which Ente's form toggles itself while submitting).
      input.readOnly = true;
      input.tabIndex = -1;
      input.setAttribute("aria-readonly", "true");
      input.title = "From your RPCU account";
      const box = input.parentElement || input;
      Object.assign(box.style, { opacity: "0.55", pointerEvents: "none", filter: "grayscale(1)" });
      Object.assign(input.style, { cursor: "default" });
    }
    // "How did you hear about Ente?": not a question for RPCU.
    const referral = document.querySelector('input[name="referral"]');
    if (referral) {
      const block = fieldBlock(referral);
      if (block.style.display !== "none") block.style.display = "none";
    }
  };

  const onVerify = () => {
    const code = takeFragment("rpcu-code");
    const first = document.querySelector("form input");
    if (code && /^\d{6}$/.test(code)) {
      if (!first) {
        // The form is not drawn yet: keep the code for the next look.
        store.set("rpcu-code", code);
        return;
      }
      type(first, code);
      return;
    }
    const kept = store.get("rpcu-code");
    if (kept && first) {
      store.set("rpcu-code", "");
      type(first, kept);
      return;
    }
    if (!first) return;
    // Fetch the code Ente just made, or offer to.
    if (!trip("verify")) {
      button("Sign in with RPCU to get your code", "verify", fieldBlock(first));
    }
  };

  let busy = false;
  const update = () => {
    if (busy) return;
    busy = true;
    try {
      const r = route();
      if (r === "signup") onSignup();
      else if (r === "verify") onVerify();
      else {
        const b = document.getElementById(BUTTON_ID);
        if (b) b.remove();
      }
    } finally {
      busy = false;
    }
  };

  // Next.js changes pages without reloading: watch the DOM.
  new MutationObserver(update).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  update();
})();
