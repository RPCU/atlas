// Unlocks a copy of a PDF in the browser. The file comes from this device, or from
// the Paperless this page is served by. Nothing is sent anywhere.
const form = $("form");
const files = $("files");
const shares = !!navigator.canShare;
let busy = false;
let chosen = null; // { id, title } of a document in Paperless
let asked = 0;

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

async function find() {
  const mine = ++asked;
  const query = new URLSearchParams({
    page_size: "6",
    ordering: "-added",
    fields: "id,title,created",
  });
  const words = $("search").value.trim();
  if (words) query.set("title__icontains", words);
  let items;
  try {
    const answer = await (await api("/api/documents/?" + query)).json();
    if (mine !== asked) return;
    items = answer.results.map((d) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "quiet";
      button.dataset.id = d.id;
      button.textContent = d.title;
      button.addEventListener("click", () => {
        chosen = { id: d.id, title: d.title };
        files.value = "";
        show();
        $("password").focus();
      });
      return button;
    });
    if (!items.length) items = ["Nothing with that title."];
  } catch (error) {
    if (mine !== asked) return;
    if (error instanceof SignedOut) {
      const a = document.createElement("a");
      a.href = signIn().href;
      a.textContent = "Sign in to see your documents";
      items = [a];
    } else items = [error.message];
  }
  $("found").replaceChildren(
    ...items.map((item) => {
      const li = document.createElement("li");
      li.append(item);
      return li;
    }),
  );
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
  typing = setTimeout(find, 250);
});
$("search").addEventListener("keydown", (event) => {
  if (event.key === "Enter") event.preventDefault();
});
drops(files, () => !busy);
find();
