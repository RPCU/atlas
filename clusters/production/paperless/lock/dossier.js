// Puts documents of Paperless in one zip. All in the browser: it only reads from
// Paperless, and sends nothing.
const form = $("form");
let busy = false;
let asked = 0;
let next = 0; // the page of results to add, 0 when there is none
let listed = []; // the documents found, as shown
const chosen = new Map(); // id -> document, in the order they were added
const passwords = new Map(); // id -> its input
const names = {}; // kind -> Map(id -> name)
const tags = new Set(); // ids to filter by

// Each list of the page, where its names come from, and the filter of Paperless's
// API it sets. Tags apart: there can be several.
const LISTS = {
  type: ["document_types", "document_type__id"],
  sender: ["correspondents", "correspondent__id"],
  path: ["storage_paths", "storage_path__id"],
  field: ["custom_fields", "custom_fields__id__all"],
};

function element(name, text, kind) {
  const it = document.createElement(name);
  if (text) it.textContent = text;
  if (kind) it.className = kind;
  return it;
}

function button(text, kind, work) {
  const it = element("button", text, kind);
  it.type = "button";
  it.addEventListener("click", work);
  return it;
}

const about = (doc) =>
  [
    doc.created.slice(0, 10),
    names.correspondents.get(doc.correspondent),
    names.document_types.get(doc.document_type),
  ]
    .filter(Boolean)
    .join(" · ");

const isLocked = (doc) =>
  doc.tags.some((id) => names.tags.get(id)?.toLowerCase() === "locked");

// ---- Finding documents

async function load() {
  const kinds = ["tags", ...Object.values(LISTS).map(([kind]) => kind)];
  await Promise.all(
    kinds.map(async (kind) => {
      const answer = await api(`/api/${kind}/?page_size=100000`);
      const { results } = await answer.json();
      names[kind] = new Map(results.map((x) => [x.id, x.name]));
    }),
  );
  for (const [id, kind] of [
    ["tag", "tags"],
    ...Object.entries(LISTS).map(([id, [kind]]) => [id, kind]),
  ]) {
    const all = [...names[kind]].sort((a, b) => a[1].localeCompare(b[1]));
    $(id).append(...all.map(([value, name]) => new Option(name, value)));
    $(id).parentElement.hidden = !all.length;
  }
}

function filters() {
  const query = new URLSearchParams();
  const set = (name, value) => value && query.set(name, value);
  set("text", $("search").value.trim());
  set("tags__id__all", [...tags].join(","));
  for (const [id, [, filter]] of Object.entries(LISTS))
    set(filter, $(id).value);
  set("created__date__gte", $("from").value);
  set("created__date__lte", $("to").value);
  return query;
}

// `page` > 1 adds to the list.
async function find(page = 1) {
  const mine = ++asked;
  const query = filters();
  $("clear").hidden = !query.size;
  const used =
    query.size - query.has("text") - query.has("tags__id__all") + tags.size;
  $("filters").textContent = used ? `Filters (${used})` : "Filters";
  query.set("page", page);
  query.set("page_size", "10");
  query.set("ordering", "-created");
  query.set(
    "fields",
    "id,title,created,correspondent,document_type,tags,original_file_name",
  );
  next = 0;
  try {
    const answer = await (await api("/api/documents/?" + query)).json();
    if (mine !== asked) return;
    listed = page === 1 ? answer.results : [...listed, ...answer.results];
    next = answer.next ? page + 1 : 0;
    $("count").textContent = count(answer.count, "document");
  } catch (error) {
    if (mine === asked) failed("Your documents", error);
    return;
  }
  show();
  if (page === 1) $("found").scrollTop = 0;
  fill();
}

// The list goes on as it is scrolled.
function fill() {
  const list = $("found");
  if (next && list.scrollHeight - list.scrollTop - list.clientHeight < 80)
    find(next);
}

function failed(what, error) {
  const say = row(what);
  if (error instanceof SignedOut) {
    say("You are signed out of Paperless.", "bad", signIn());
  } else say(error.message, "bad");
}

// ---- The page

function found(doc) {
  const li = element("li");
  const it = button(doc.title, "quiet", () => {
    if (chosen.has(doc.id)) chosen.delete(doc.id);
    else chosen.set(doc.id, doc);
    show();
  });
  it.dataset.id = doc.id;
  it.setAttribute("aria-pressed", String(chosen.has(doc.id)));
  it.append(element("small", about(doc)));
  li.append(it);
  return li;
}

function picked(doc) {
  const li = element("li");
  const look = element("a", "Open");
  look.href = "/documents/" + doc.id;
  look.target = "_blank";
  const remove = button("Remove", "quiet", () => {
    chosen.delete(doc.id);
    show();
  });
  remove.setAttribute("aria-label", "Remove " + doc.title);
  li.append(element("b", doc.title), look, remove);
  if (isLocked(doc)) {
    const input = passwords.get(doc.id) ?? element("input");
    input.type = $("show").checked ? "text" : "password";
    input.autocomplete = "off";
    input.placeholder = "Password (empty: it stays locked)";
    input.setAttribute("aria-label", "Password of " + doc.title);
    passwords.set(doc.id, input);
    li.append(input);
  }
  return li;
}

function show() {
  const docs = [...chosen.values()];
  const at = document.activeElement?.dataset.id;
  $("found").replaceChildren(...listed.map(found));
  if (at)
    $("found")
      .querySelector(`[data-id="${at}"]`)
      ?.focus({ preventScroll: true });
  $("all").hidden = !listed.some((doc) => !chosen.has(doc.id));
  $("chosen").replaceChildren(...docs.map(picked));
  $("chosencount").textContent = count(docs.length, "document");
  $("picked").hidden = !docs.length;
  $("show").parentElement.hidden = !docs.some(isLocked);
  $("tags").replaceChildren(
    ...[...tags].map((id) => {
      const it = button(names.tags.get(id) + " ×", "quiet", () => {
        tags.delete(id);
        find();
      });
      it.setAttribute("aria-label", "Without the tag " + names.tags.get(id));
      return it;
    }),
  );
  $("make").disabled = busy || !docs.length;
}

// ---- The zip

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++)
    n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function checksum(bytes) {
  let sum = -1;
  for (const byte of bytes) sum = TABLE[(sum ^ byte) & 255] ^ (sum >>> 8);
  return ~sum >>> 0;
}

// Numbers as zip writes them, lowest byte first. `sizes`: a digit for each, its
// size in bytes.
const numbers = (sizes, ...values) =>
  Uint8Array.from(
    values.flatMap((value, n) =>
      Array.from({ length: sizes[n] }, (_, i) => (value >>> (8 * i)) & 255),
    ),
  );

// `files`: { name, bytes }. Not compressed: PDFs and photos already are.
function zip(files) {
  const now = new Date();
  const time =
    (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const day =
    ((now.getFullYear() - 1980) << 9) |
    ((now.getMonth() + 1) << 5) |
    now.getDate();
  const parts = [];
  const index = [];
  let at = 0;
  let indexSize = 0;
  for (const { name, bytes } of files) {
    const title = new TextEncoder().encode(name);
    const size = bytes.length;
    // Version 2.0, UTF-8 names, not compressed, time, day, checksum, size twice,
    // length of the name, nothing more.
    const sizes = "2222244422";
    const about = [20, 0x800, 0, time, day, checksum(bytes), size, size];
    about.push(title.length, 0);
    const head = numbers("4" + sizes, 0x04034b50, ...about);
    const entry = numbers(
      "42" + sizes + "22244",
      // Made on Unix, readable by all: without it `unzip` spoils accents.
      ...[0x02014b50, 0x314, ...about, 0, 0, 0, 0x81a40000, at],
    );
    parts.push(head, title, bytes);
    index.push(entry, title);
    at += head.length + title.length + size;
    indexSize += entry.length + title.length;
  }
  if (at + indexSize > 0xffffffff) throw new Error("Too big for one zip.");
  const n = files.length;
  const end = numbers("42222442", 0x06054b50, 0, 0, n, n, indexSize, at, 0);
  return [...parts, ...index, end];
}

// Safe as a file name everywhere: no folders, nothing Windows refuses.
const safe = (text) =>
  text
    .normalize("NFC")
    .replace(/[\p{C}\\/:*?"<>|]+/gu, " ")
    .replace(/\s+/g, " ")
    .slice(0, 100)
    .replace(/^[ .]+|[ .]+$/g, "");

// ---- Making it

// The file as it was added. A locked one opens if its password was given.
async function ready(doc) {
  const bytes = await original(doc.id);
  const password = passwords.get(doc.id)?.value;
  if (!password || !isLocked(doc)) return bytes;
  const open = await qpdf(bytes, ["--password=" + password, "--decrypt"]);
  if (!open) throw new Error(`Wrong password for “${doc.title}”.`);
  return open;
}

const count = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  const docs = [...chosen.values()];
  if (!docs.length) return;
  busy = true;
  show();
  const say = row("Dossier");
  try {
    const files = [];
    for (const doc of docs) {
      const n = files.length + 1;
      say(`Reading ${n} of ${docs.length}…`);
      const type = /\.\w+$/.exec(doc.original_file_name ?? "")?.[0] ?? ".pdf";
      const title = doc.title.replace(/\.\w{3,4}$/, "");
      // Numbered: in the order of the page, and never twice the same.
      const name = safe(String(n).padStart(2, "0") + " - " + title) + type;
      files.push({ name, bytes: await ready(doc) });
    }
    const day = new Date().toLocaleDateString("sv"); // 2026-12-29
    offer(
      say,
      `${count(files.length, "file")}. Look through them before you send it.`,
      new File(zip(files), `Dossier - ${day}.zip`, { type: "application/zip" }),
    );
    for (const input of passwords.values()) input.value = "";
  } catch (error) {
    if (error instanceof SignedOut) {
      say("You are signed out of Paperless.", "bad", signIn());
    } else say(error.message, "bad");
  } finally {
    busy = false;
    show();
  }
});

$("show").addEventListener("change", () => {
  for (const input of passwords.values())
    input.type = $("show").checked ? "text" : "password";
});
let typing;
$("search").addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(() => find(), 250);
});
$("search").addEventListener("keydown", (event) => {
  if (event.key === "Enter") event.preventDefault();
});
for (const id of [...Object.keys(LISTS), "from", "to"])
  $(id).addEventListener("change", () => find());
$("tag").addEventListener("change", () => {
  tags.add(Number($("tag").value));
  $("tag").value = "";
  find();
});
$("clear").addEventListener("click", () => {
  for (const id of [...Object.keys(LISTS), "search", "from", "to"])
    $(id).value = "";
  tags.clear();
  find();
});
$("found").addEventListener("scroll", fill);
$("all").addEventListener("click", () => {
  for (const doc of listed) chosen.set(doc.id, doc);
  show();
});

load().then(
  () => find(),
  (error) => failed("Your documents", error),
);
