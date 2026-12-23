// Omnibus' importer finds a finished torrent at <client localPath>/<torrent name>
// (it ignores qBittorrent's content_path), but a torrent often puts something
// else on disk: name "Dragon Ball Super v24 (2026) (Digital)" -> folder
// "Dragon Ball Super/". Every 10s, for each torrent in the omnibus category,
// rename its top-level folder (or its single file, keeping the extension) to
// the torrent name via qBittorrent's API. Files move in place, seeding goes on.
//
// The torrent NAME is never changed: Omnibus' cron matches untracked torrents
// to requests by name similarity, guarded by the year and volume number in
// the name - a bare "Dragon Ball Super" matched every request of the series.
const path = require('path');
const QBIT = process.env.QBIT_URL || 'http://qbittorrent.media:8080';
const CATEGORY = process.env.QBIT_CATEGORY || 'omnibus';

const post = (ep, params) => fetch(`${QBIT}/api/v2/torrents/${ep}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(params),
});

async function tick() {
  const res = await fetch(`${QBIT}/api/v2/torrents/info?category=${encodeURIComponent(CATEGORY)}`);
  if (!res.ok) throw new Error(`torrents/info ${res.status}`);
  for (const t of await res.json()) {
    if (!t.content_path || !t.save_path || t.progress <= 0) continue;
    const rel = path.relative(t.save_path, t.content_path);
    if (!rel || rel.startsWith('..')) continue; // multi-file torrent without a root folder
    const parts = rel.split(path.sep);
    const top = parts[0];
    const name = t.name.replace(/[\/\0]/g, ' ').trim();
    if (top === name) continue; // already what the importer looks for
    const ext = parts.length === 1 ? path.extname(top) : '';
    if (ext && top === name + ext) continue; // importer also tries <name><ext>
    const want = ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? name + ext : name;
    const r = parts.length === 1
      ? await post('renameFile', { hash: t.hash, oldPath: top, newPath: want })
      : await post('renameFolder', { hash: t.hash, oldPath: top, newPath: want });
    console.log(`[qbit-name-sync] ${r.ok ? 'renamed' : `rename failed (${r.status} ${await r.text()})`}: "${top}" -> "${want}"`);
  }
}

(async () => {
  for (;;) {
    await tick().catch((e) => console.error(`[qbit-name-sync] ${e.message}`));
    await new Promise((r) => setTimeout(r, 10000));
  }
})();
