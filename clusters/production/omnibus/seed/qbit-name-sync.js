// Omnibus' importer finds a finished torrent at <client localPath>/<torrent name>,
// but a torrent's name often differs from what it puts on disk (e.g. name
// "Dragon Ball Super v24 (2026) (Digital)" -> file "Dragon Ball Super/....cbz").
// Every 10s, rename each torrent in the omnibus category to the top-level
// entry of its content path (relative to its save path). Only the display
// name changes; files never move, and Omnibus tracks torrents by hash.
const path = require('path');
const QBIT = process.env.QBIT_URL || 'http://qbittorrent.media:8080';
const CATEGORY = process.env.QBIT_CATEGORY || 'omnibus';

async function tick() {
  const res = await fetch(`${QBIT}/api/v2/torrents/info?category=${encodeURIComponent(CATEGORY)}`);
  if (!res.ok) throw new Error(`torrents/info ${res.status}`);
  for (const t of await res.json()) {
    if (!t.content_path || !t.save_path) continue;
    const rel = path.relative(t.save_path, t.content_path);
    if (!rel || rel.startsWith('..')) continue;
    const top = rel.split(path.sep)[0];
    if (top === t.name) continue;
    const r = await fetch(`${QBIT}/api/v2/torrents/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ hash: t.hash, name: top }),
    });
    console.log(`[qbit-name-sync] ${r.ok ? 'renamed' : `rename failed (${r.status})`}: "${t.name}" -> "${top}"`);
  }
}

(async () => {
  for (;;) {
    await tick().catch((e) => console.error(`[qbit-name-sync] ${e.message}`));
    await new Promise((r) => setTimeout(r, 10000));
  }
})();
