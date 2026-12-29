// Unlocks a copy of a PDF in the browser. The file comes from this device, or from
// the Paperless this page is served by. Nothing is sent anywhere.
const form = $("form");
const files = $("files");
const shares = !!navigator.canShare;
let busy = false;
let chosen = null; // { id, title } of a document in Paperless
let asked = 0;
let next = 2;
let tag = null;
let senders = new Map();

async function unlock(bytes, password) {
  const open = await qpdf(bytes, ["--password=" + password, "--decrypt"]);
  if (!mentions(bytes, "/Encrypt")) {
    throw new Error(
      open
        ? "This PDF has no password: you can send it as it is."
        : "This file can't be read as a PDF.",
    );
  }
  if (!open) throw new Error("Wrong password, or the file is damaged.");
  // Really open now, for someone without the password.
  if (!(await qpdf(open, ["--decrypt"]))) throw new Error("Unlocking failed.");
  return open;
}

function show() {
  $("picked").textContent = files.files.length
    ? files.files[0].name
    : "Or choose a file from this device";
  for (const button of $("found").querySelectorAll("button")) {
    button.setAttribute(
      "aria-pressed",
      String(!!chosen && button.dataset.id === String(chosen.id)),
    );
  }
}

function choice(d) {
  const button = document.createElement("button");
  const about = document.createElement("small");
  button.type = "button";
  button.className = "quiet";
  button.dataset.id = d.id;
  about.textContent = [d.created, senders.get(d.correspondent)]
    .filter(Boolean)
    .join(" · ");
  button.append(d.title, about);
  button.addEventListener("click", () => {
    chosen = { id: d.id, title: d.title };
    files.value = "";
    show();
    $("password").focus();
  });
  return button;
}

function line(...content) {
  const li = document.createElement("li");
  li.append(...content);
  return li;
}

// Locked files only, unless asked otherwise. `page` > 1 adds to the list.
async function find(page = 1) {
  const mine = ++asked;
  const every = $("every").checked;
  const words = $("search").value.trim();
  $("more").hidden = true;
  let lines;
  try {
    if (page === 1) {
      const [found, people] = await Promise.all([
        lockedTag(),
        api("/api/correspondents/?page_size=1000").then((a) => a.json()),
      ]);
      if (mine !== asked) return;
      tag = found;
      senders = new Map(people.results.map((p) => [p.id, p.name]));
    }
    let answer = { results: [], next: null };
    if (every || tag !== null) {
      const query = new URLSearchParams({
        page,
        page_size: "10",
        ordering: "-added",
        fields: "id,title,created,correspondent",
      });
      if (!every) query.set("tags__id__all", tag);
      if (words) query.set("title__icontains", words);
      answer = await (await api("/api/documents/?" + query)).json();
      if (mine !== asked) return;
    }
    lines = answer.results.map((d) => line(choice(d)));
    if (given && !chosen && !files.files.length && !words && page === 1) {
      const d = await (await api("/api/documents/" + given + "/")).json();
      if (mine !== asked) return;
      lines = lines.filter((li) => li.firstChild.dataset.id !== given);
      if (inside) lines = [];
      lines.unshift(line(choice(d)));
      chosen = { id: d.id, title: d.title };
      $("password").focus();
    }
    if (!lines.length && page === 1) {
      const what = every ? "document" : "locked file";
      lines = [line(words ? `No ${what} with that title.` : `No ${what} yet.`)];
    }
    next = page + 1;
    $("more").hidden = !answer.next || (inside && !!given);
  } catch (error) {
    if (mine !== asked) return;
    if (error instanceof SignedOut) {
      const a = document.createElement("a");
      a.href = signIn().href;
      a.textContent = "Sign in to see your documents";
      lines = [line(a)];
    } else lines = [line(error.message)];
  }
  if (page === 1) $("found").replaceChildren(...lines);
  else $("found").append(...lines);
  show();
}

async function load() {
  if (files.files.length) {
    return { name: files.files[0].name, data: files.files[0] };
  }
  const answer = await api(
    "/api/documents/" + chosen.id + "/download/?original=true",
  );
  return { name: chosen.title + ".pdf", data: await answer.blob() };
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  if (!files.files.length && !chosen) {
    $("search").focus();
    return;
  }
  busy = true;
  $("open").disabled = true;
  const say = row(files.files.length ? files.files[0].name : chosen.title);
  try {
    say("Unlocking…");
    const { name, data } = await load();
    const bytes = new Uint8Array(await data.arrayBuffer());
    const clear = await unlock(bytes, $("password").value);
    const file = new File(
      [clear],
      name.replace(/(-locked)?(\.pdf)?$/i, "") + ".pdf",
      { type: "application/pdf" },
    );
    const link = {
      href: URL.createObjectURL(file),
      text: "Download",
      download: file.name,
    };
    const item = say("Unlocked.", "ok", link);
    if (shares && navigator.canShare({ files: [file] })) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "quiet share";
      button.textContent = "Share…";
      button.addEventListener("click", () =>
        navigator.share({ files: [file] }).catch(() => {}),
      );
      item.append(button);
    }
    $("password").value = "";
  } catch (error) {
    if (error instanceof SignedOut) {
      say("You are signed out of Paperless.", "bad", signIn());
    } else say(error.message, "bad");
  } finally {
    busy = false;
    $("open").disabled = false;
  }
});

files.addEventListener("change", () => {
  if (files.files.length) chosen = null;
  show();
});
$("show").addEventListener("change", () => {
  $("password").type = $("show").checked ? "text" : "password";
});
let typing;
$("search").addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(() => find(), 250);
});
$("search").addEventListener("keydown", (event) => {
  if (event.key === "Enter") event.preventDefault();
});
$("every").addEventListener("change", () => find());
$("more").addEventListener("click", () => find(next));
drops(files, () => !busy);
find();
