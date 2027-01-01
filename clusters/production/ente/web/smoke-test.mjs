// Browser check of the RPCU layer on photos.rpcu.io (not deployed; run it
// after any change to web/ or an Ente upgrade). The code page is simulated:
// its redirects are answered here (sending the trip token back, like the real
// one) with a test email that has no account, so
// no Zitadel login is needed and nothing is created.
//
//   cd "$(mktemp -d)" && npm i -s puppeteer-core@24 && \
//   nix shell nixpkgs#chromium -c sh -c \
//     'CHROME=$(command -v chromium) node <atlas>/clusters/production/ente/web/smoke-test.mjs [shots dir]'
//
// Exit 0 and "all good", or the failed checks. Screenshots of the login and
// "set your master password" screens, light and dark, go to the shots dir.
import { createRequire } from "node:module";

// puppeteer-core is installed in the current directory (see above), not next
// to this file.
const puppeteer = createRequire(`${process.cwd()}/`)("puppeteer-core");

const WEB = "https://photos.rpcu.io";
const EMAIL = "smoke-test@rpcu.invalid";
const shots = process.argv[2];
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

const browser = await puppeteer.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
for (const scheme of ["light", "dark"]) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }]);
  await page.setRequestInterception(true);
  const trips = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.host !== "photos-code.rpcu.io") return req.continue();
    const next = url.searchParams.get("next");
    trips.push(next);
    const back = { login: "/login", switch: "/login", signup: "/signup" }[next];
    if (!back) return req.abort();
    req.respond({ status: 303, headers: { location: `${WEB}${back}#rpcu-email=${encodeURIComponent(EMAIL)}&rpcu-s=${url.searchParams.get("s")}` } });
  });

  // 1. The home page goes through the RPCU login first.
  await page.goto(`${WEB}/`, { waitUntil: "networkidle2" });
  await page.waitForFunction(() => location.pathname.startsWith("/signup"), { timeout: 20000 }).catch(() => {});
  check(trips[0] === "login", `${scheme}: home page goes through the RPCU login (trips: ${trips.join(",")})`);
  check(new URL(page.url()).pathname.startsWith("/signup"), `${scheme}: no account yet, so on to "set your master password"`);
  check(!new URL(page.url()).hash, `${scheme}: the email is gone from the address`);

  // 2. The email is the RPCU one, grayed and not writable.
  await page.waitForSelector('input[name="email"].rpcu-locked', { timeout: 10000 }).catch(() => {});
  const email = await page.$('input[name="email"]');
  const state = email && (await email.evaluate((i) => ({ value: i.value, readOnly: i.readOnly, opacity: getComputedStyle(i.parentElement).opacity })));
  check(state && state.value === EMAIL, `${scheme}: email filled in from the RPCU login`);
  check(state && state.readOnly && Number(state.opacity) < 1, `${scheme}: email grayed and read-only`);
  if (email) {
    await email.evaluate((i) => i.focus());
    await page.keyboard.type("x");
    check((await email.evaluate((i) => i.value)) === EMAIL, `${scheme}: typing does not change the email`);
  }
  check(!!(await page.$("#rpcu-switch")), `${scheme}: "Use another RPCU account" link`);
  check(await page.evaluate(() => { const r = document.querySelector('input[name="referral"]'); return !r || !r.offsetParent; }), `${scheme}: referral question hidden`);

  // 3. Branding.
  const brand = await page.evaluate(() => ({
    title: document.title,
    mark: !!document.querySelector(".rpcu-wordmark"),
    enteMark: [...document.querySelectorAll('svg[viewBox="0 0 844 264"]')].some((s) => s.getBoundingClientRect().width > 0),
    panel: !!document.querySelector(".rpcu-auth-panel"),
    accent: getComputedStyle(document.documentElement).getPropertyValue("--mui-palette-accent-main").trim(),
    css: [...document.styleSheets].some((s) => (s.href || "").endsWith("/rpcu/style.css")),
    markWidth: document.querySelector(".rpcu-wordmark")?.getBoundingClientRect().width || 0,
    appsLink: (document.querySelector(".rpcu-apps-link")?.getBoundingClientRect().width || 0) > 0,
    sellingPoints: /10 GB free|No ads, no spying|Independently audited/.test(document.body.innerText),
    green: [...document.querySelectorAll("a, button")].some((e) => /rgb\(8, 194, 37\)|rgb\(29, 185, 84\)/.test(getComputedStyle(e).color + getComputedStyle(e).backgroundColor)),
  }));
  check(brand.css, `${scheme}: RPCU stylesheet loaded`);
  check(/RPCU Photos/.test(brand.title), `${scheme}: tab title "${brand.title}"`);
  check(brand.mark && !brand.enteMark, `${scheme}: RPCU logo instead of Ente's`);
  check(brand.markWidth > 60, `${scheme}: "RPCU Photos" name shown next to the logo`);
  check(!brand.sellingPoints, `${scheme}: Ente's selling points ("10 GB free forever"…) hidden`);
  check(brand.panel, `${scheme}: side panel in RPCU colours`);
  check(brand.appsLink, `${scheme}: link to the apps' setup guide on the panel`);
  check(["#2a4984", "#43b2e5"].includes(brand.accent), `${scheme}: RPCU accent colour (${brand.accent})`);
  check(!brand.green, `${scheme}: no Ente green left on links and buttons`);
  if (shots) await page.screenshot({ path: `${shots}/signup-${scheme}.png` });

  // 3b. Gallery look, reproduced here (the gallery needs an account): Ente's
  // 38px icon-only menu buttons keep their icon, its hardcoded greens and its
  // wrapper's own greys turn into RPCU colours.
  const gallery = await page.evaluate(async () => {
    const box = document.createElement("div");
    box.innerHTML = `<style>.t-rail{width:38px;height:38px;min-width:0;padding:0;box-sizing:border-box}
      .t-green{background-color:#08C225}.t-frame{--photos-gallery-frame:#161616;--mui-palette-background-paper:#212121}</style>
      <div class="t-frame"><nav><button class="t-rail MuiButton-root MuiButton-contained"><svg width="24" height="24"></svg></button>
      <button class="t-rail MuiButton-root MuiButton-contained MuiButton-colorSecondary"><svg width="24" height="24"></svg></button></nav>
      <button class="t-green MuiButton-root MuiButton-contained">Upload</button>
      <div data-sidebar-subscription><button class="t-plan">›</button></div></div>`;
    document.body.append(box);
    await new Promise((r) => setTimeout(r, 300));
    const [logo, rail] = box.querySelectorAll(".t-rail");
    const frame = getComputedStyle(box.querySelector(".t-frame"));
    const out = {
      icon: (() => {
        const b = rail.getBoundingClientRect(), i = rail.querySelector("svg").getBoundingClientRect();
        return Math.round(Math.min(i.right, b.right) - Math.max(i.left, b.left));
      })(),
      logo: logo.classList.contains("rpcu-rail-logo"),
      upload: getComputedStyle(box.querySelector(".t-green")).backgroundColor,
      frame: frame.getPropertyValue("--photos-gallery-frame").trim(),
      paper: frame.getPropertyValue("--mui-palette-background-paper").trim(),
      planClick: box.querySelector(".t-plan").getBoundingClientRect().width,
      account: [...box.querySelectorAll(".rpcu-account a")].map((a) => a.getAttribute("href")).join(" "),
    };
    box.remove();
    return out;
  });
  check(gallery.planClick === 0, `${scheme}: settings storage card does not open the plan picker`);
  check(
    gallery.account === "https://photos-code.rpcu.io/apps https://photos-code.rpcu.io/",
    `${scheme}: settings "RPCU Photos account" box links to other apps and the app setup`,
  );
  check(gallery.icon >= 20, `${scheme}: gallery menu icons fit in their button (${gallery.icon}px of 24 inside)`);
  check(gallery.logo, `${scheme}: RPCU logo at the top of the gallery menu`);
  check(!/rgb\(8, 194, 37\)/.test(gallery.upload), `${scheme}: hardcoded green buttons recoloured (${gallery.upload})`);
  check(!["#161616", "#212121"].includes(gallery.frame) && !["#161616", "#212121"].includes(gallery.paper), `${scheme}: gallery greys replaced (${gallery.frame}, ${gallery.paper})`);

  // 4. "Use another RPCU account" goes to the account picker and back.
  trips.length = 0;
  await page.click("#rpcu-switch").catch(() => {});
  await page.waitForFunction(() => location.pathname.startsWith("/signup"), { timeout: 20000 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 1500));
  check(trips[0] === "switch", `${scheme}: switch account goes through Zitadel's picker (trips: ${trips.join(",")})`);
  await page.close();
}

// 5. The plan page after sign-up is skipped and its flag dropped.
{
  const page = await browser.newPage();
  await page.goto(`${WEB}/`, { waitUntil: "domcontentloaded" }).catch(() => {});
  await page.evaluate(() => localStorage.setItem("justSignedUp", "true"));
  await page.setRequestInterception(true);
  page.on("request", (req) => (new URL(req.url()).host === "photos-code.rpcu.io" ? req.abort() : req.continue()));
  await page.goto(`${WEB}/plan`, { waitUntil: "networkidle2" }).catch(() => {});
  await new Promise((r) => setTimeout(r, 1500));
  const after = await page.evaluate(() => ({ path: location.pathname, flag: localStorage.getItem("justSignedUp") }));
  check(after.path !== "/plan" && after.flag === null, `plan page skipped (now on ${after.path}, flag ${after.flag})`);
  await page.close();
}

// 6. A crafted link cannot plant an email: it is ignored and the page asks
//    the RPCU login instead.
{
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  const trips = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.host !== "photos-code.rpcu.io") return req.continue();
    trips.push(url.searchParams.get("next"));
    req.respond({ status: 303, headers: { location: `${WEB}/signup#rpcu-email=${encodeURIComponent(EMAIL)}&rpcu-s=${url.searchParams.get("s")}` } });
  });
  await page.goto(`${WEB}/signup#rpcu-email=planted%40rpcu.invalid&rpcu-s=00000000-0000-4000-8000-000000000000`, { waitUntil: "networkidle2" });
  await page.waitForSelector('input[name="email"].rpcu-locked', { timeout: 15000 }).catch(() => {});
  const value = await page.$eval('input[name="email"]', (i) => i.value).catch(() => "");
  check(value !== "planted@rpcu.invalid", "a crafted link cannot plant an email");
  check(trips[0] === "signup" && value === EMAIL, `the RPCU login is asked instead (trips: ${trips.join(",")})`);
  await page.close();
}
await browser.close();
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall good");
process.exit(failures.length ? 1 : 0);
