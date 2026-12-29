// Puts documents of Paperless in one zip. All in the browser: it only reads from
// Paperless, and sends nothing.
const form = $("form");
let docs = []; // everything in Paperless, newest first
let groups = []; // { item, docs }: an item of the template and what fits it
let busy = false;
const ticked = new Set(); // ids
const locked = new Set(); // ids with the tag Locked
const passwords = new Map(); // id -> its input

// ---- Finding the documents

const plain = (text) =>
  " " +
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ") +
  " ";

const fits = (doc, item) =>
  item.words.some((word) => doc.words.includes(" " + word)) &&
  !item.not?.some((word) => doc.words.includes(" " + word));

function tooOld(doc, item) {
  if (!item.months) return false;
  const limit = new Date();
  limit.setMonth(limit.getMonth() - item.months);
  return new Date(doc.created) < limit;
}

async function everything(path) {
  const all = [];
  for (let page = 1, more = true; more; page++) {
    const answer = await (
      await api(`${path}${path.includes("?") ? "&" : "?"}page=${page}`)
    ).json();
    all.push(...answer.results);
    more = !!answer.next;
  }
  return all;
}

async function load() {
  const names = async (kind) =>
    new Map(
      (await everything(`/api/${kind}/?page_size=1000`)).map((x) => [
        x.id,
        x.name,
      ]),
    );
  const [found, tags, types, people] = await Promise.all([
    everything(
      "/api/documents/?page_size=1000&ordering=-created,-id&fields=" +
        "id,title,created,correspondent,document_type,tags,original_file_name",
    ),
    names("tags"),
    names("document_types"),
    names("correspondents"),
  ]);
  docs = found.map((d) => {
    const labels = d.tags.map((id) => tags.get(id) ?? "");
    if (labels.some((label) => label.toLowerCase() === "locked"))
      locked.add(d.id);
    const sender = people.get(d.correspondent) ?? "";
    return {
      ...d,
      about: [d.created.slice(0, 10), sender].filter(Boolean).join(" · "),
      words: plain(
        [d.title, types.get(d.document_type) ?? "", sender, ...labels].join(
          " | ",
        ),
      ),
    };
  });
}

// ---- The page

function element(name, text, kind) {
  const it = document.createElement(name);
  if (text) it.textContent = text;
  if (kind) it.className = kind;
  return it;
}

function choice(doc, item) {
  const li = element("li");
  const label = element("label", "", "check");
  const box = element("input");
  const look = element("a", "Open");
  box.type = "checkbox";
  box.dataset.id = doc.id;
  box.checked = ticked.has(doc.id);
  look.href = "/documents/" + doc.id;
  look.target = "_blank";
  label.append(box, " ", doc.title);
  li.append(
    label,
    element("small", doc.about + (tooOld(doc, item) ? " · too old" : "")),
    look,
  );
  box.addEventListener("change", () => {
    if (box.checked) ticked.add(doc.id);
    else ticked.delete(doc.id);
    show();
  });
  if (box.checked && locked.has(doc.id)) {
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

function state(item, chosen) {
  if (chosen.length < item.count) {
    return chosen.length ? `${chosen.length} of ${item.count}` : "Missing";
  }
  return chosen.some((doc) => tooOld(doc, item)) ? "Too old" : "OK";
}

function show() {
  $("items").replaceChildren(
    ...groups
      .filter(({ item, docs }) => item.count || docs.length)
      .map(({ item, docs }) => {
        const box = element("section");
        const head = element("h2", item.name);
        const list = element("ul", "", "found");
        if (item.count) {
          const now = state(
            item,
            docs.filter((d) => ticked.has(d.id)),
          );
          head.append(element("span", now, now === "OK" ? "ok" : "bad"));
        }
        // The needed ones and a few others; ticked ones always.
        list.append(
          ...docs
            .filter((d, i) => i < (item.count ?? 0) + 3 || ticked.has(d.id))
            .map((d) => choice(d, item)),
        );
        box.append(head);
        if (item.hint) box.append(element("small", item.hint));
        box.append(list);
        return box;
      }),
  );
  $("make").disabled = busy || !ticked.size;
}

function start() {
  const { items } = TEMPLATES[$("kind").value];
  const taken = new Set();
  ticked.clear();
  groups = items.map((item) => {
    const mine = docs.filter((d) => !taken.has(d.id) && fits(d, item));
    for (const d of mine) taken.add(d.id);
    for (const d of mine.slice(0, item.count)) ticked.add(d.id);
    return { item, docs: mine };
  });
  groups.push({ item: { name: "Other documents" }, docs: [] });
  $("search").value = "";
  find();
  show();
}

function find() {
  const words = plain($("search").value).trim().split(" ").filter(Boolean);
  const used = new Set(groups.at(-1).docs);
  const found = words.length
    ? docs.filter(
        (d) =>
          !used.has(d) &&
          !ticked.has(d.id) &&
          words.every((w) => d.words.includes(w)),
      )
    : [];
  $("found").replaceChildren(
    ...found.slice(0, 8).map((doc) => {
      const li = element("li");
      const button = element("button", doc.title, "quiet");
      button.type = "button";
      button.append(element("small", doc.about));
      button.addEventListener("click", () => {
        ticked.add(doc.id);
        if (!groups.some((group) => group.docs.includes(doc)))
          groups.at(-1).docs.push(doc);
        $("search").value = "";
        find();
        show();
      });
      li.append(button);
      return li;
    }),
  );
  if (words.length && !found.length)
    $("found").append(element("li", "No other document like that."));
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
  if (!password || !locked.has(doc.id)) return bytes;
  const open = await qpdf(bytes, ["--password=" + password, "--decrypt"]);
  if (!open) throw new Error(`Wrong password for “${doc.title}”.`);
  return open;
}

const count = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (busy) return;
  const chosen = groups.flatMap(({ item, docs }) =>
    docs.filter((d) => ticked.has(d.id)).map((doc) => ({ item, doc })),
  );
  if (!chosen.length) return;
  const kind = TEMPLATES[$("kind").value];
  busy = true;
  show();
  const say = row("Dossier");
  try {
    const files = [];
    for (const { item, doc } of chosen) {
      const n = files.length + 1;
      say(`Reading ${n} of ${chosen.length}…`);
      const type = /\.\w+$/.exec(doc.original_file_name ?? "")?.[0] ?? ".pdf";
      const title = doc.title.replace(/\.\w{3,4}$/, "");
      // Numbered: in the order of the page, and never twice the same.
      const name = [
        String(n).padStart(2, "0"),
        ...(item.count ? [item.name] : []),
        title,
      ].join(" - ");
      files.push({ name: safe(name) + type, bytes: await ready(doc) });
    }
    const day = new Date().toLocaleDateString("sv"); // 2026-12-29
    offer(
      say,
      `${count(files.length, "file")}. Look through them before you send it.`,
      new File(
        zip(files),
        `Dossier${kind.items.length ? " - " + safe(kind.name) : ""} - ${day}.zip`,
        { type: "application/zip" },
      ),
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
$("search").addEventListener("input", find);
$("search").addEventListener("keydown", (event) => {
  if (event.key === "Enter") event.preventDefault();
});
$("kind").append(...TEMPLATES.map(({ name }, i) => new Option(name, i)));
$("kind").addEventListener("change", start);

load().then(start, (error) => {
  const say = row("Your documents");
  if (error instanceof SignedOut) {
    say("You are signed out of Paperless.", "bad", signIn());
  } else say(error.message, "bad");
});
