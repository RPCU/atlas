// Replaces a document of Paperless by a locked copy of it. The original goes to
// the trash only when the visitor says so, after the copy was read back.
const form = $("form");
let doc = null;
let copy = null; // id of the locked copy
let busy = false;

const wait = (ms) => new Promise((next) => setTimeout(next, ms));
const read = async (path) => (await api(path)).json();
const write = (path, method, body) =>
  api(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const original = async (id) => {
  const path = "/api/documents/" + id + "/download/?original=true";
  return new Uint8Array(await (await api(path)).arrayBuffer());
};

function stop(text, link) {
  $("which").textContent = text;
  if (link) {
    const a = document.createElement("a");
    a.href = link.href;
    a.textContent = link.text;
    $("which").append(" ", a);
  }
  $("send").disabled = true;
}

async function open() {
  if (!given) {
    stop("Open a document in Paperless and use its Lock button.");
    return;
  }
  try {
    const [found, tag] = await Promise.all([
      read("/api/documents/" + given + "/"),
      lockedTag(),
    ]);
    if (tag !== null && found.tags.includes(tag)) {
      stop("\u201c" + found.title + "\u201d is already locked.");
      return;
    }
    doc = found;
    $("which").textContent =
      doc.title +
      (doc.versions?.length > 1
        ? " (only its newest version is kept, the older ones go with the original)"
        : "");
    $("send").disabled = false;
    $("password").focus();
  } catch (error) {
    if (error instanceof SignedOut) {
      stop("You are signed out of Paperless.", signIn());
    } else stop(error.message);
  }
}

// The PDF itself, or the PDF Paperless made of a photo.
async function pdf() {
  if (doc.mime_type === "application/pdf") return original(doc.id);
  if (!doc.archived_file_name) throw new Error("There is no PDF of this file.");
  const answer = await api("/api/documents/" + doc.id + "/download/");
  return new Uint8Array(await answer.arrayBuffer());
}

function labels() {
  // Noon, so that no time zone changes the day.
  const more = { created: doc.created.slice(0, 10) + "T12:00:00Z" };
  for (const field of ["correspondent", "document_type", "storage_path"]) {
    if (doc[field]) more[field] = doc[field];
  }
  if (doc.custom_fields?.length) {
    more.custom_fields = JSON.stringify(
      Object.fromEntries(doc.custom_fields.map((f) => [f.field, f.value])),
    );
  }
  return more;
}

async function arrived(task) {
  for (let i = 0; i < 120; i++) {
    await wait(1500);
    const found = await read("/api/tasks/?task_id=" + encodeURIComponent(task));
    const state = (Array.isArray(found) ? found : found.results)[0];
    const status = state?.status.toLowerCase();
    if (status === "success") {
      const id = state.related_document_ids?.[0] ?? state.related_document;
      if (id) return Number(id);
    }
    if (status === "failure" || status === "revoked") {
      throw new Error(
        "Paperless refused the locked copy. Nothing was removed.",
      );
    }
  }
  throw new Error("Paperless is slow: look for the copy there in a while.");
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy || !doc) return;
  const password = $("password").value;
  $("again").setCustomValidity(
    password === $("again").value ? "" : "The passwords are different.",
  );
  if (!form.reportValidity()) return;
  busy = true;
  $("send").disabled = true;
  const say = row(doc.title);
  try {
    say("Locking…");
    const blob = await lock(await pdf(), password);
    say("Sending the locked copy…");
    const tag = await useLockedTag();
    const name = (doc.original_file_name || doc.title).replace(/\.\w+$/, "");
    const task = await send(
      blob,
      name + ".pdf",
      doc.title,
      [...doc.tags, tag],
      labels(),
    );
    say("Paperless is taking it in…");
    const id = await arrived(task);
    say("Checking the copy…");
    const sent = new Uint8Array(await blob.arrayBuffer());
    if (!same(sent, await original(id))) {
      throw new Error("The copy arrived damaged. Nothing was removed.");
    }
    for (const note of doc.notes ?? []) {
      await write("/api/documents/" + id + "/notes/", "POST", {
        note: note.note,
      });
    }
    copy = id;
    say("The locked copy is in Paperless.", "ok");
    $("look").href = "/documents/" + id;
    $("finish").hidden = false;
    form.hidden = true;
  } catch (error) {
    $("send").disabled = false;
    if (error instanceof SignedOut) {
      say("You are signed out of Paperless.", "bad", signIn());
    } else say(error.message, "bad");
  } finally {
    busy = false;
  }
});

$("trash").addEventListener("click", async () => {
  $("trash").disabled = true;
  const say = row(doc.title);
  try {
    // Never without its copy: it may be gone since.
    await read("/api/documents/" + copy + "/");
    if (doc.archive_serial_number !== null) {
      // Unique: the copy can only have it once the original doesn't.
      const number = doc.archive_serial_number;
      await write("/api/documents/" + doc.id + "/", "PATCH", {
        archive_serial_number: null,
      });
      await write("/api/documents/" + copy + "/", "PATCH", {
        archive_serial_number: number,
      });
    }
    await api("/api/documents/" + doc.id + "/", { method: "DELETE" });
    $("finish").hidden = true;
    // Where Paperless goes when its window closes: this document is gone.
    document.body.dataset.go = "/documents/" + copy;
    say(
      "The original is in the trash, still readable there. Empty the trash to " +
        "remove it. Older backups keep it until they expire.",
      "ok",
      { href: "/trash", text: "Open the trash" },
    );
  } catch (error) {
    $("trash").disabled = false;
    if (error instanceof SignedOut) {
      say("You are signed out of Paperless.", "bad", signIn());
    } else say(error.message, "bad");
  }
});

$("again").addEventListener("input", () => $("again").setCustomValidity(""));
$("password").addEventListener("input", () => $("again").setCustomValidity(""));
$("show").addEventListener("change", () => {
  $("password").type = $("again").type = $("show").checked
    ? "text"
    : "password";
});
open();
