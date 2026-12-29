// Runs in Paperless itself (rpcu_owner adds it to the page): links to the lock
// pages. Paperless has no plugins for its pages, so this looks for places it
// knows, and does nothing when an update moved them.
(() => {
  const LOCKED =
    "M8 1a2 2 0 0 1 2 2v4H6V3a2 2 0 0 1 2-2m3 6V3a3 3 0 0 0-6 0v4a2 2 0 0 0-2 2v5a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2M5 8h6a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1";
  const OPEN =
    "M11 1a2 2 0 0 0-2 2v4a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h5V3a3 3 0 0 1 6 0v4a.5.5 0 0 1-1 0V3a2 2 0 0 0-2-2M3 8a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1z";
  const PAPERS =
    "M13 0H6a2 2 0 0 0-2 2 2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2 2 2 0 0 0 2-2V2a2 2 0 0 0-2-2m0 13V4a2 2 0 0 0-2-2H5a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1M3 4a1 1 0 0 1 1-1h7a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z";
  const known = new Map(); // document id -> its link, or null

  function icon(shape) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS(svg.namespaceURI, "path");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("width", "1.2em");
    svg.setAttribute("height", "1.2em");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    path.setAttribute("d", shape);
    svg.append(path);
    return svg;
  }

  // Opens a lock page in a window of Paperless. The link still works by itself,
  // for a new tab.
  function opens(a, title) {
    a.addEventListener("click", (event) => {
      if (event.button || event.ctrlKey || event.metaKey || event.shiftKey)
        return;
      event.preventDefault();
      const box = document.createElement("dialog");
      const head = document.createElement("div");
      const name = document.createElement("h5");
      const close = document.createElement("button");
      const frame = document.createElement("iframe");
      box.className = "rpcu-window";
      box.setAttribute("aria-label", title);
      name.textContent = title;
      close.type = "button";
      close.className = "btn-close";
      close.setAttribute("aria-label", "Close");
      close.addEventListener("click", () => box.close());
      frame.title = title;
      frame.src = a.getAttribute("href");
      frame.addEventListener("load", () => {
        const page = frame.contentDocument;
        const main = page?.querySelector("main");
        if (!main) return;
        const fit = () => (frame.style.height = page.body.offsetHeight + "px");
        new ResizeObserver(fit).observe(main);
        fit();
        page.addEventListener("keydown", (e) => {
          if (e.key === "Escape") box.close();
        });
      });
      box.addEventListener("close", () => {
        const go = frame.contentDocument?.body?.dataset.go;
        box.remove();
        if (go) location.assign(go);
      });
      head.append(name, close);
      box.append(head, frame);
      document.body.append(box);
      box.showModal();
    });
  }

  // Copies of the "Documents" entry, so that they always look like the others.
  function sidebar() {
    const entry = document
      .querySelector('#sidebarMenu a[href$="/documents"]')
      ?.closest("li");
    if (!entry || document.querySelector(".rpcu-lock")) return;
    entry.after(
      copyOf(entry, {
        name: "rpcu-lock",
        href: "/lock/",
        label: "Lock and upload",
        about: "Add a PDF protected with a password",
        title: "Lock and upload a PDF",
        shape: LOCKED,
      }),
      copyOf(entry, {
        name: "rpcu-dossier",
        href: "/lock/dossier.html",
        label: "Make a dossier",
        about: "Several documents in one zip, to send to someone",
        title: "Make a dossier",
        shape: PAPERS,
      }),
    );
  }

  function copyOf(entry, { name, href, label, about, title, shape }) {
    const li = entry.cloneNode(true);
    const a = li.querySelector("a");
    li.classList.add(name);
    a.classList.remove("active");
    a.removeAttribute("aria-current");
    a.href = href;
    a.title = about;
    const svg = a.querySelector("svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.replaceChildren(icon(shape).firstChild);
    a.querySelector(".nav-link-label").textContent = label;
    opens(a, title);
    return li;
  }

  async function read(path) {
    const answer = await fetch(path, {
      headers: { Accept: "application/json" },
    });
    if (!answer.ok) throw new Error(answer.status);
    return answer.json();
  }

  async function look(id) {
    known.set(id, null);
    try {
      const [doc, tags] = await Promise.all([
        read("/api/documents/" + id + "/"),
        read("/api/tags/?page_size=1&name__iexact=Locked"),
      ]);
      const locked = doc.tags.includes(tags.results[0]?.id);
      if (
        locked ||
        doc.mime_type === "application/pdf" ||
        doc.archived_file_name
      )
        known.set(id, {
          href:
            (locked ? "/lock/unlock.html" : "/lock/replace.html") +
            "?doc=" +
            id,
          locked,
        });
    } catch {}
    update();
  }

  function page() {
    const id = /^\/documents\/(\d+)(\/|$)/.exec(location.pathname)?.[1];
    const old = document.querySelector(".rpcu-doc");
    if (!id) known.clear();
    if (old && old.dataset.id !== id) old.remove();
    if (!id) return;
    if (!known.has(id)) {
      known.clear();
      look(id);
      return;
    }
    const link = known.get(id);
    const bar = document.querySelector(
      "pngx-document-detail pngx-page-header .btn-toolbar",
    );
    if (!link || !bar || bar.querySelector(".rpcu-doc")) return;
    const a = document.createElement("a");
    const label = document.createElement("span");
    a.className = "btn btn-sm btn-outline-primary rpcu-doc";
    a.dataset.id = id;
    a.href = link.href;
    a.title = link.locked
      ? "Get a copy without the password"
      : "Protect this document with a password";
    label.className = "d-none d-lg-inline ps-1";
    label.textContent = link.locked ? "Unlock" : "Lock";
    a.setAttribute("aria-label", label.textContent);
    opens(a, link.locked ? "Unlock a copy" : "Lock this document");
    a.append(icon(link.locked ? OPEN : LOCKED), label);
    const actions = bar.querySelector("#actionsDropdown")?.parentElement;
    if (actions?.parentElement === bar) actions.before(a);
    else bar.append(a);
  }

  let due = false;
  function update() {
    if (due) return;
    due = true;
    requestAnimationFrame(() => {
      due = false;
      try {
        sidebar();
        page();
      } catch {}
    });
  }
  new MutationObserver(update).observe(document.body, {
    childList: true,
    subtree: true,
  });
  update();
})();
