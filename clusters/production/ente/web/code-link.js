// RPCU: on Ente's "enter your code" screen, a "Sign in with RPCU" button that
// opens photos-code.rpcu.io (Zitadel sign-in, shows the code). Injected by
// nginx (web/nginx.conf). It copies the look of Ente's own submit button so it
// reads as part of the form, in every language. Only looks at the address and
// at the page's first text field: if upstream changes the screen, the button
// simply does not appear. Wording of the screens: web/strings.sed.
(() => {
  const ID = "rpcu-code-button";
  const URL = "https://photos-code.rpcu.io";
  const onCodeScreen = () => /^\/verify(\.html)?\/?$/.test(location.pathname);

  const build = (submit) => {
    const look = submit ? getComputedStyle(submit) : null;
    const accent = look ? look.backgroundColor : "#1db954";
    const a = document.createElement("a");
    a.id = ID;
    a.href = URL;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = "Sign in with RPCU to get your code";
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
      cursor: "pointer",
    });
    return a;
  };

  const update = () => {
    const existing = document.getElementById(ID);
    if (!onCodeScreen()) {
      if (existing) existing.remove();
      return;
    }
    if (existing) return;
    const input = document.querySelector("main input, form input, input");
    if (!input) return;
    // Put it above the code field's block, inside the same form.
    const block =
      input.closest(".MuiFormControl-root, .MuiTextField-root") ||
      input.parentElement;
    if (!block || !block.parentElement) return;
    const submit =
      (input.form && input.form.querySelector('button[type="submit"]')) ||
      document.querySelector('button[type="submit"]');
    block.parentElement.insertBefore(build(submit), block);
  };

  // Next.js changes pages without reloading: watch the DOM.
  new MutationObserver(update).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  update();
})();
