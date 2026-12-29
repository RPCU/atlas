// Started by check.sh. Drives a browser through the lock buttons of Paperless.
import { deepEqual, equal, ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";

const SITE = "http://localhost:18080";
const PASSWORD = "correct horse é日";
const { OUT } = process.env;
const sleep = (ms) => new Promise((next) => setTimeout(next, ms));
setTimeout(() => {
  console.log("FAILED: too slow");
  process.exit(1);
}, 150_000).unref();

// The browser, over its debugging protocol.
let address;
for (let i = 0; i < 80 && !address; i++) {
  await sleep(250);
  address = await fetch("http://127.0.0.1:18792/json/list")
    .then((answer) => answer.json())
    .then((tabs) => tabs.find((t) => t.type === "page")?.webSocketDebuggerUrl)
    .catch(() => null);
}
const socket = new WebSocket(address);
await new Promise((next) => (socket.onopen = next));
const waiting = new Map();
const errors = [];
let count = 0;
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  waiting.get(message.id)?.(message.result);
  if (message.method === "Runtime.exceptionThrown")
    errors.push(message.params.exceptionDetails.exception?.description);
};
const send = (method, params = {}) =>
  new Promise((next) => {
    waiting.set(++count, next);
    socket.send(JSON.stringify({ id: count, method, params }));
  });
async function run(expression) {
  const answer = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  return answer?.result?.value;
}
async function until(expression, seconds = 25) {
  for (let i = 0; i < seconds * 5; i++) {
    if (await run(expression)) return;
    await sleep(200);
  }
  await shot("failed");
  throw new Error("Never happened: " + expression);
}
async function go(path, expression) {
  await send("Page.navigate", { url: SITE + path });
  await sleep(500);
  await until(expression);
}
async function shot(name) {
  const { data } = await send("Page.captureScreenshot");
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(data, "base64"));
}

// Paperless's own API, as the signed-in visitor.
async function call(path, method = "GET", body) {
  const text = await run(`fetch(${JSON.stringify(path)}, {
    method: "${method}",
    headers: {
      Accept: "application/json", "Content-Type": "application/json",
      "X-CSRFToken": /csrftoken=([^;]*)/.exec(document.cookie)?.[1] ?? "",
    },
    ${body ? `body: ${JSON.stringify(JSON.stringify(body))},` : ""}
  }).then((answer) => answer.text())`);
  return text ? JSON.parse(text) : null;
}
async function upload(file, type, title) {
  const bytes = readFileSync(`${OUT}/${file}`).toString("base64");
  const task = await run(`(async () => {
    const form = new FormData();
    const bytes = Uint8Array.from(atob("${bytes}"), (c) => c.charCodeAt(0));
    form.append("document", new File([bytes], "${file}", { type: "${type}" }));
    form.append("title", "${title}");
    const answer = await fetch("/api/documents/post_document/", {
      method: "POST", body: form,
      headers: { "X-CSRFToken": /csrftoken=([^;]*)/.exec(document.cookie)[1] },
    });
    return answer.json();
  })()`);
  for (let i = 0; i < 60; i++) {
    await sleep(800);
    const found = await call("/api/tasks/?task_id=" + task);
    const state = (found.results ?? found)[0];
    if (state?.status === "success") return state.related_document_ids[0];
    ok(state?.status !== "failure", JSON.stringify(state));
  }
  throw new Error("Upload never finished: " + file);
}

// The window our buttons open.
const FRAME = "document.querySelector('.rpcu-window iframe')?.contentDocument";
async function open(button, ready) {
  await until(`document.querySelector('${button}')`);
  await run(`document.querySelector('${button}').click()`);
  await until(`${FRAME}?.querySelector('${ready}')`);
  await sleep(300);
}
async function type(id) {
  await run(
    `${FRAME}.defaultView.focus(), ${FRAME}.getElementById('${id}').focus()`,
  );
  await send("Input.insertText", { text: PASSWORD });
}
async function lock(id, name) {
  await go("/documents/" + id, "document.querySelector('.rpcu-doc')");
  await open(".rpcu-doc", "#send:not(:disabled)");
  if (name) await shot(name);
  await type("password");
  await type("again");
  await run(`${FRAME}.getElementById('send').click()`);
  await until(`${FRAME}.querySelector('#results li:is(.ok, .bad)')`, 40);
  equal(
    await run(`${FRAME}.querySelector('#results li span').textContent`),
    "The locked copy is in Paperless.",
  );
  return Number(
    (await run(`${FRAME}.getElementById('look').getAttribute('href')`))
      .split("/")
      .pop(),
  );
}
const label = "document.querySelector('.rpcu-doc').textContent";

let failed = false;
async function step(name, work) {
  try {
    await work();
    console.log("ok      " + name);
  } catch (error) {
    console.log("FAILED  " + name + "\n" + error.message);
    failed = true;
  }
}

for (const domain of ["Runtime", "Page"]) await send(domain + ".enable");
await send("Emulation.setDeviceMetricsOverride", {
  width: 1300,
  height: 850,
  deviceScaleFactor: 1,
  mobile: false,
});
const scheme = (value) =>
  send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value }],
  });
await scheme("light");
let paper, photo, copy, before;

await step("the page has our look", async () => {
  await go("/dashboard", "document.querySelector('.navbar.bg-primary')");
  await until("document.querySelector('.brand-logo')?.naturalWidth > 0");
  equal(
    await run(
      "getComputedStyle(document.querySelector('.navbar.bg-primary')).backgroundColor",
    ),
    "rgb(42, 73, 132)",
  );
});
await step("the menu entry lines up with the others", async () => {
  await until("document.querySelector('.rpcu-lock')");
  const left = (entry) =>
    run(
      `document.querySelector('${entry} .nav-link-label').getBoundingClientRect().left`,
    );
  equal(
    await left(".rpcu-lock"),
    await left('#sidebarMenu a[href$="/documents"]'),
  );
  await open(".rpcu-lock a", "#send");
  await run("document.querySelector('.rpcu-window .btn-close').click()");
  await until("!document.querySelector('.rpcu-window')");
});
await step("two documents go in", async () => {
  paper = await upload("report.pdf", "application/pdf", "Blood test");
  photo = await upload("photo.jpg", "image/jpeg", "Contract");
  const add = async (kind, body) =>
    (await call(`/api/${kind}/`, "POST", body)).id;
  const field = await add("custom_fields", {
    name: "Ref",
    data_type: "string",
  });
  await call(`/api/documents/${paper}/`, "PATCH", {
    correspondent: await add("correspondents", { name: "Clinic" }),
    document_type: await add("document_types", { name: "Report" }),
    storage_path: await add("storage_paths", {
      name: "Health",
      path: "h/{{ title }}",
    }),
    tags: [await add("tags", { name: "Health" })],
    created: "2024-02-29",
    archive_serial_number: 77,
    custom_fields: [{ field, value: "X-1" }],
  });
  for (const note of ["first", "second"])
    await call(`/api/documents/${paper}/notes/`, "POST", { note });
  before = await call(`/api/documents/${paper}/`);
  equal(before.archive_serial_number, 77);
});
await step("Lock makes a locked copy with the same labels", async () => {
  copy = await lock(paper, "lock");
  const after = await call(`/api/documents/${copy}/`);
  for (const key of [
    "title",
    "created",
    "correspondent",
    "document_type",
    "storage_path",
  ])
    equal(after[key], before[key], key);
  deepEqual(after.custom_fields, before.custom_fields);
  deepEqual(
    after.notes.map((n) => n.note),
    before.notes.map((n) => n.note),
  );
  ok(before.tags.every((tag) => after.tags.includes(tag)));
  equal(after.tags.length, before.tags.length + 1);
  equal(after.content.trim(), "");
});
await step(
  "the original stays until asked, then goes to the trash",
  async () => {
    equal((await call(`/api/documents/${paper}/`)).id, paper);
    await run(`${FRAME}.getElementById('trash').click()`);
    await until(
      `/in the trash/.test(${FRAME}.getElementById('results').textContent)`,
    );
    deepEqual(
      (await call("/api/trash/")).results.map((d) => d.id),
      [paper],
    );
    equal((await call(`/api/documents/${copy}/`)).archive_serial_number, 77);
    await run("document.querySelector('.rpcu-window .btn-close').click()");
    await until(`location.pathname.startsWith('/documents/${copy}')`);
  },
);
await step("Unlock opens the copy with the password", async () => {
  await until(
    `${"document.querySelector('.rpcu-doc')"} && ${label} === 'Unlock'`,
  );
  await open(".rpcu-doc", "#found [aria-pressed=true]");
  await shot("unlock");
  await type("password");
  await run(`${FRAME}.getElementById('open').click()`);
  await until(`${FRAME}.querySelector('#results li:is(.ok, .bad)')`);
  equal(
    await run(`${FRAME}.querySelector('#results li span').textContent`),
    "Unlocked. Download",
  );
});
await step("a photo can be locked too", () => lock(photo));
const set = (find, value, event = "input") =>
  run(`(() => {
    const input = ${FRAME}.querySelector(${JSON.stringify(find)});
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event("${event}"));
  })()`);
// Waits for the titles found, in order.
const finds = (...titles) =>
  until(
    `JSON.stringify([...${FRAME}.querySelectorAll('#found button')]
      .map((x) => x.firstChild.data)) === ${JSON.stringify(JSON.stringify(titles))}`,
  );
const press = (find) => run(`${FRAME}.querySelector('${find}').click()`);
const CARD = "Carte d'identité ../n°1";
await step("a dossier: search and every filter", async () => {
  const [card, salary] = await Promise.all([
    upload("identity.jpg", "image/jpeg", CARD),
    upload("salary.pdf", "application/pdf", "Fiche de paie"),
  ]);
  const add = async (kind, body) =>
    (await call(`/api/${kind}/`, "POST", body)).id;
  const [a, b] = [
    await add("tags", { name: "Work" }),
    await add("tags", { name: "2020" }),
  ];
  const type = await add("document_types", { name: "Payslip" });
  const sender = await add("correspondents", { name: "Employer" });
  const path = await add("storage_paths", {
    name: "Pay",
    path: "p/{{ title }}",
  });
  const field = await add("custom_fields", {
    name: "Net",
    data_type: "string",
  });
  await call(`/api/documents/${salary}/`, "PATCH", {
    created: "2020-01-31",
    tags: [a, b],
    document_type: type,
    correspondent: sender,
    storage_path: path,
    custom_fields: [{ field, value: "1" }],
  });
  await call(`/api/documents/${card}/`, "PATCH", {
    created: "2021-06-01",
    tags: [a],
  });
  await go("/dashboard", "document.querySelector('.rpcu-dossier')");
  await open(".rpcu-dossier a", "#found button");
  await shot("dossier-open");
  ok(
    (await run(
      "document.querySelector('.rpcu-window').getBoundingClientRect().height",
    )) < 480,
  );
  await set("#tag", a, "change");
  await finds(CARD, "Fiche de paie");
  await set("#tag", b, "change");
  await finds("Fiche de paie");
  await run(`${FRAME}.querySelector("details").toggleAttribute("open", true)`);
  await sleep(300);
  equal(
    await run(`${FRAME}.getElementById("filters").textContent`),
    "Filters (2)",
  );
  ok(await run(`${FRAME}.getElementById("to").checkVisibility()`));
  await shot("dossier-filters");
  await run(`${FRAME}.querySelector("details").toggleAttribute("open", false)`);
  await press("#clear");
  await until(`${FRAME}.querySelectorAll('#found button').length > 2`);
  for (const [id, value] of Object.entries({ type, sender, path, field })) {
    await set("#" + id, value, "change");
    await finds("Fiche de paie");
    await press("#clear");
    await until(`${FRAME}.querySelectorAll('#found button').length > 2`);
  }
  await set("#from", "2020-01-31", "change");
  await set("#to", "2021-05-31", "change");
  await finds("Fiche de paie");
  await press("#clear");
  // The list goes on by itself, page after page.
  const total = (await call("/api/documents/?page_size=1")).count;
  await run(`(() => {
    const view = ${FRAME}.defaultView;
    const real = view.fetch;
    view.fetch = (path, ...more) =>
      real(path.replace("page_size=10&", "page_size=1&"), ...more);
  })()`);
  await set("#to", "", "change");
  await until(`(() => {
    const list = ${FRAME}.getElementById("found");
    list.scrollTop = list.scrollHeight;
    return list.childElementCount === ${total};
  })()`);
  // Words that are only in the paper, not in its title.
  await set("#search", "salary");
  await finds("Fiche de paie");
});
await step("a dossier: whole, unlocked if asked, nothing sent", async () => {
  const make = async (kind) => {
    await run(`${FRAME}.getElementById('make').click()`);
    await until(`${FRAME}.querySelector('#results li:first-child.${kind}')`);
    return run(
      `${FRAME}.querySelector('#results li:first-child span').textContent`,
    );
  };
  // What the page made last, and the files in it, read with another tool.
  const files = async (name) => {
    const bytes = await run(`made.arrayBuffer().then((b) =>
      btoa(Array.from(new Uint8Array(b), (c) => String.fromCharCode(c)).join("")))`);
    const zip = `${OUT}/${name}.zip`;
    writeFileSync(zip, Buffer.from(bytes, "base64"));
    execFileSync("unzip", ["-tq", zip]);
    execFileSync("unzip", ["-q", zip, "-d", `${OUT}/${name}`], {
      env: { ...process.env, LC_ALL: "C.UTF-8" },
    });
    return readdirSync(`${OUT}/${name}`).sort();
  };
  const opens = (path) => {
    try {
      execFileSync("qpdf", ["--check", path], { stdio: "pipe" });
      return true;
    } catch {
      return false;
    }
  };
  const NAMES = [
    "01 - Carte d'identité .. n°1.jpg",
    "02 - Fiche de paie.pdf",
    "03 - Blood test.pdf",
  ];
  const before = (await call("/api/documents/?page_size=1")).count;
  await run(`(() => {
    const { URL } = ${FRAME}.defaultView;
    const make = URL.createObjectURL;
    URL.createObjectURL = (file) => ((window.made = file), make(file));
  })()`);
  for (const [words, title] of [
    ["identité", CARD],
    ["salary", "Fiche de paie"],
    ["blood", "Blood test"], // the locked copy made above
  ]) {
    await set("#search", words);
    await finds(title);
    await press("#found button");
  }
  await shot("dossier");
  ok((await make("ok")).startsWith("3 files."));
  await shot("dossier-made");
  deepEqual(await files("closed"), NAMES);
  for (const [i, file] of [
    [0, "identity.jpg"],
    [1, "salary.pdf"],
  ])
    ok(
      readFileSync(`${OUT}/closed/${NAMES[i]}`).equals(
        readFileSync(`${OUT}/${file}`),
      ),
      file + " changed",
    );
  ok(!opens(`${OUT}/closed/${NAMES[2]}`));

  const secret = "[aria-label^='Password of']";
  await set(secret, "not this one");
  equal(await make("bad"), "Wrong password for “Blood test”.");
  await set(secret, PASSWORD);
  await make("ok");
  deepEqual(await files("open"), NAMES);
  ok(opens(`${OUT}/open/${NAMES[2]}`));
  equal((await call("/api/documents/?page_size=1")).count, before);
});
await step("dark mode", async () => {
  await scheme("dark");
  await go("/documents/" + copy, "document.querySelector('.rpcu-doc')");
  await open(".rpcu-doc", "#found [aria-pressed=true]");
  await shot("dark-window");
  await run("document.querySelector('.rpcu-window .btn-close').click()");
  await shot("dark");
  equal(
    await run(
      "getComputedStyle(document.querySelector('.navbar.bg-primary')).backgroundColor",
    ),
    "rgb(32, 56, 101)",
  );
});
await step("no error in the pages", () => deepEqual(errors, []));
process.exit(failed ? 1 : 0);
