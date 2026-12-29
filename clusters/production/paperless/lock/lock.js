// Locks PDFs with qpdf (WebAssembly) in the browser, then sends the locked file
// to the Paperless this page is served by, with the visitor's own session.
const form = $("form");
const files = $("files");
let busy = false;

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
    const tag = sending ? await useLockedTag() : 0;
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
          await send(blob, file.name, title, [tag]);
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
      say("You are signed out of Paperless.", "bad", signIn());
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
drops(files, () => !busy);
