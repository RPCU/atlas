// Shared by the lock and unlock pages.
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

// The id of the tag of locked files, or null when there is none yet.
async function lockedTag() {
  const answer = await api("/api/tags/?page_size=1&name__iexact=Locked");
  return (await answer.json()).results[0]?.id ?? null;
}

const signIn = () => ({
  href: "/accounts/login/?next=" + location.pathname,
  text: "Sign in",
});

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
