// Shared by the lock, unlock, replace and dossier pages.
const $ = (id) => document.getElementById(id);

function row(name) {
  const item = document.createElement("li");
  const title = document.createElement("b");
  const state = document.createElement("span");
  title.textContent = name;
  item.append(title, state);
  $("results").prepend(item);
  return (text, kind, link) => {
    state.textContent = text;
    item.className = kind || "";
    if (link) {
      const a = document.createElement("a");
      a.href = link.href;
      a.textContent = link.text;
      if (link.download) a.download = link.download;
      state.append(" ", a);
    }
    return item;
  };
}

// qpdf runs once per instance: a fresh one for every call. This build gives no
// usable answer to --is-encrypted, --requires-password and the like (always 2),
// so only "it worked" (0, or 3 = with warnings) counts. Not --check: it prints
// the password to the console.
async function qpdf(input, args) {
  const run = await Module({
    locateFile: () => "/lock/qpdf.wasm",
    noInitialRun: true,
  });
  run.FS.writeFile("/in.pdf", input);
  const code = run.callMain([...args, "/in.pdf", "/out.pdf"]);
  return code === 0 || code === 3 ? run.FS.readFile("/out.pdf") : null;
}

function mentions(bytes, word) {
  const codes = [...word].map((c) => c.charCodeAt(0));
  for (let i = bytes.indexOf(codes[0]); i >= 0;) {
    if (codes.every((c, n) => bytes[i + n] === c)) return true;
    i = bytes.indexOf(codes[0], i + 1);
  }
  return false;
}

function cookie(name) {
  const found = document.cookie
    .split("; ")
    .find((c) => c.startsWith(name + "="));
  return found ? decodeURIComponent(found.slice(name.length + 1)) : "";
}

class SignedOut extends Error {}

async function api(path, options = {}) {
  const answer = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: {
      Accept: "application/json",
      "X-CSRFToken": cookie("csrftoken"),
      ...options.headers,
    },
  });
  if (answer.status === 401 || answer.status === 403) throw new SignedOut();
  if (!answer.ok) throw new Error("Paperless answered " + answer.status + ".");
  return answer;
}

async function original(id) {
  const path = "/api/documents/" + id + "/download/?original=true";
  return new Uint8Array(await (await api(path)).arrayBuffer());
}

// Ends a row with the finished file: to download, or to share from a phone.
function offer(say, text, file) {
  const item = say(text, "ok", {
    href: URL.createObjectURL(file),
    text: "Download",
    download: file.name,
  });
  if (!navigator.canShare?.({ files: [file] })) return;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "quiet share";
  button.textContent = "Share…";
  button.addEventListener("click", () =>
    navigator.share({ files: [file] }).catch(() => {}),
  );
  item.append(button);
}

// The id of the tag of locked files, or null when there is none yet.
async function lockedTag() {
  const answer = await api("/api/tags/?page_size=1&name__iexact=Locked");
  return (await answer.json()).results[0]?.id ?? null;
}

async function lock(bytes, password) {
  const locked = await qpdf(bytes, [
    "--encrypt",
    "--user-password=" + password,
    "--owner-password=" + password,
    "--bits=256",
    "--",
  ]);
  if (!locked) {
    throw new Error(
      mentions(bytes, "/Encrypt")
        ? "This PDF already has a password: add it to Paperless as it is."
        : "This file can't be read as a PDF.",
    );
  }
  // Never trust it blindly: closed without the password, whole with it.
  const open = await qpdf(locked, ["--decrypt"]);
  const whole = await qpdf(locked, ["--password=" + password, "--decrypt"]);
  if (open || !whole) throw new Error("Locking failed. Nothing was sent.");
  return new Blob([locked], { type: "application/pdf" });
}

// matching_algorithm 0: Paperless must never put this tag on a file by itself.
async function newLockedTag() {
  const answer = await api("/api/tags/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Locked",
      color: "#2a4a86",
      matching_algorithm: 0,
    }),
  });
  return (await answer.json()).id;
}

const useLockedTag = async () => (await lockedTag()) ?? (await newLockedTag());

// Gives the id of the task that takes the file in. `more`: other fields.
async function send(blob, name, title, tags, more = {}) {
  const body = new FormData();
  body.append("document", blob, name);
  if (title) body.append("title", title);
  for (const tag of tags) body.append("tags", tag);
  for (const [field, value] of Object.entries(more)) body.append(field, value);
  const answer = await api("/api/documents/post_document/", {
    method: "POST",
    body,
  });
  return answer.json();
}

const signIn = () => ({
  href:
    "/accounts/login/?next=" +
    encodeURIComponent(
      (window.parent === window ? location : parent.location).pathname +
        (window.parent === window ? location : parent.location).search,
    ),
  text: "Sign in",
});

// The document a button in Paperless (buttons.js) sent the visitor here for.
const given = /^\d+$/.exec(
  new URLSearchParams(location.search).get("doc"),
)?.[0];

// Inside Paperless, in the window of buttons.js: its colours, without the logo and
// the links of the full page.
const inside = window.parent !== window;
if (inside) {
  const root = document.documentElement;
  const theirs = getComputedStyle(parent.document.body);
  const set = (name, value) => value && root.style.setProperty(name, value);
  root.classList.add("inside");
  root.classList.toggle("given", !!given);
  set(
    "color-scheme",
    getComputedStyle(parent.document.documentElement).colorScheme,
  );
  set("--card", theirs.getPropertyValue("--bs-body-bg"));
  set("--bg", theirs.getPropertyValue("--pngx-bg-darker"));
  set("--line", theirs.getPropertyValue("--bs-border-color"));
  set("--text", theirs.color);
  set("--dim", theirs.getPropertyValue("--bs-secondary-color"));
  set("--primary", theirs.getPropertyValue("--bs-primary"));
  set("--link", theirs.getPropertyValue("--bs-primary"));
  set("--on-primary", theirs.getPropertyValue("--pngx-primary-text-contrast"));
  // Links leave the window.
  document.addEventListener("click", (event) => {
    const a = event.target.closest?.("a");
    if (a && !a.target && !a.download) a.target = "_top";
  });
}

// Dropped files go where chosen ones go.
function drops(input, allowed) {
  for (const name of ["dragover", "drop"]) {
    document.addEventListener(name, (event) => {
      event.preventDefault();
      if (name === "drop" && allowed() && event.dataTransfer.files.length) {
        input.files = event.dataTransfer.files;
        input.dispatchEvent(new Event("change"));
      }
    });
  }
}
