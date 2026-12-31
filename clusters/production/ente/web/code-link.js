// RPCU banners in Ente's web app, injected by nginx (web/nginx.conf). Plain
// DOM, no dependency on Ente's internals: they only look at the address, so
// they survive upgrades.
// - sign-up and login: Ente needs its own master password, besides Zitadel;
// - "enter your code": Ente sends no email here, the code is on
//   photos-code.rpcu.io (Zitadel sign-in).
(() => {
  const ID = "rpcu-banner";
  const CODE_URL = "https://photos-code.rpcu.io";

  const PAGES = {
    signup: {
      lines: [
        "Two things are needed on RPCU:",
        "1. Use the email of your RPCU account: you will confirm it by signing in with RPCU (Zitadel).",
        "2. Choose an Ente master password. It encrypts your photos: nobody can reset it, not even RPCU. Keep the recovery key Ente gives you.",
      ],
    },
    login: {
      lines: [
        "Log in with your Ente master password, not your RPCU (GitHub) login.",
        "Forgot it? Only the recovery key Ente gave you can help.",
      ],
    },
    verify: {
      lines: [
        "No email is sent on RPCU. Get your code by signing in with your RPCU account:",
      ],
      link: "Open photos-code.rpcu.io →",
    },
  };

  const page = () => {
    const m = /^\/(signup|login|verify)(\.html)?\/?$/.exec(location.pathname);
    return m ? m[1] : null;
  };

  const build = (name) => {
    const cfg = PAGES[name];
    const box = document.createElement("div");
    box.id = ID;
    box.dataset.page = name;
    Object.assign(box.style, {
      position: "fixed",
      top: "16px",
      left: "50%",
      transform: "translateX(-50%)",
      zIndex: "2147483647",
      width: "max-content",
      maxWidth: "min(92vw, 560px)",
      padding: "12px 16px",
      borderRadius: "12px",
      background: "#1f6feb",
      color: "#fff",
      font: "500 15px/1.45 system-ui, sans-serif",
      boxShadow: "0 4px 16px rgba(0,0,0,.3)",
      textAlign: "left",
    });
    for (const line of cfg.lines) {
      const p = document.createElement("div");
      p.textContent = line;
      p.style.marginTop = box.childElementCount ? "6px" : "0";
      box.append(p);
    }
    if (cfg.link) {
      const a = document.createElement("a");
      a.href = CODE_URL;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = cfg.link;
      Object.assign(a.style, {
        display: "inline-block",
        marginTop: "8px",
        padding: "6px 14px",
        borderRadius: "8px",
        background: "#fff",
        color: "#1f6feb",
        fontWeight: "700",
        textDecoration: "none",
      });
      box.append(a);
    }
    return box;
  };

  const update = () => {
    const name = page();
    const box = document.getElementById(ID);
    if (box && box.dataset.page === name) return;
    if (box) box.remove();
    if (name && document.body) document.body.appendChild(build(name));
  };

  // Next.js changes pages without reloading: watch the DOM.
  new MutationObserver(update).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  update();
})();
