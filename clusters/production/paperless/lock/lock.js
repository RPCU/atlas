// Locks PDFs with qpdf (WebAssembly) in the browser, then sends the locked file
// to the Paperless this page is served by, with the visitor's own session.
const $ = (id) => document.getElementById(id);
const form = $("form");
const files = $("files");
let busy = false;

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
    headers: { Accept: "application/json", "X-CSRFToken": cookie("csrftoken") },
  });
  if (answer.status === 401 || answer.status === 403) throw new SignedOut();
  if (!answer.ok) throw new Error("Paperless answered " + answer.status + ".");
  return answer.json();
}

async function send(blob, name, title) {
  const body = new FormData();
  body.append("document", blob, name);
  if (title) body.append("title", title);
  const task = await api("/api/documents/post_document/", {
    method: "POST",
    body,
  });
  return typeof task === "string" ? task : "";
}

const SIGN_IN = { href: "/accounts/login/?next=/lock/", text: "Sign in" };

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  const sending = event.submitter !== $("save");
  const password = $("password").value;
  $("again").setCustomValidity(
    password === $("again").value ? "" : "The passwords are different.",
  );
  if (!form.reportValidity()) return;
  const chosen = [...files.files];
  if (!chosen.length) {
    files.click();
    return;
  }
  busy = true;
  $("send").disabled = $("save").disabled = true;
  let failed = false;
  try {
    // Before the work, not after.
    if (sending) await api("/api/documents/?page_size=1&fields=id");
    for (const file of chosen) {
      const say = row(file.name);
      try {
        say("Locking…");
        await new Promise((next) => setTimeout(next, 30));
        const blob = await lock(
          new Uint8Array(await file.arrayBuffer()),
          password,
        );
        if (sending) {
          say("Sending the locked file…");
          const title =
            (chosen.length === 1 && $("title").value.trim()) ||
            file.name.replace(/\.pdf$/i, "");
          await send(blob, file.name, title);
          say("Locked and sent. It shows up in Paperless in a moment.", "ok");
        } else {
          const link = {
            href: URL.createObjectURL(blob),
            text: "Download",
            download: file.name.replace(/(\.pdf)?$/i, "-locked.pdf"),
          };
          say("Locked.", "ok", link);
        }
      } catch (error) {
        failed = true;
        if (error instanceof SignedOut) throw error;
        say(error.message, "bad");
      }
    }
    if (!failed) {
      files.value = "";
      $("title").value = "";
      picked();
    }
  } catch (error) {
    const say = row("Not sent");
    if (error instanceof SignedOut) {
      say("You are signed out of Paperless.", "bad", SIGN_IN);
    } else say(error.message, "bad");
  } finally {
    busy = false;
    $("send").disabled = $("save").disabled = false;
  }
});

function picked() {
  const n = files.files.length;
  $("picked").textContent = n
    ? n === 1
      ? files.files[0].name
      : n + " PDFs"
    : "Choose PDFs, or drop them here";
  // Several files keep their own names.
  $("title").disabled = n > 1;
  $("title").placeholder =
    n === 1 ? files.files[0].name.replace(/\.pdf$/i, "") : "";
}

files.addEventListener("change", picked);
$("again").addEventListener("input", () => $("again").setCustomValidity(""));
$("password").addEventListener("input", () => $("again").setCustomValidity(""));
$("show").addEventListener("change", () => {
  $("password").type = $("again").type = $("show").checked
    ? "text"
    : "password";
});
for (const name of ["dragover", "drop"]) {
  document.addEventListener(name, (event) => {
    event.preventDefault();
    if (name === "drop" && !busy && event.dataTransfer.files.length) {
      files.files = event.dataTransfer.files;
      picked();
    }
  });
}
