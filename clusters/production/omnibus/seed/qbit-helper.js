// Two jobs for the torrents Omnibus hands to qBittorrent, every 10s.
//
// 1. On-disk names. Omnibus' importer finds a finished torrent at <client localPath>/<torrent name>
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
// 2. Seed limit for PUBLIC torrents. Omnibus copies each import into the
// library (and writes metadata into that copy), so the download is a second
// copy until qBittorrent removes it. Its global share action is "remove
// torrent and its files"; Omnibus' automatic grabs set no limit, so only
// ratio 1.0 would ever trigger it. Give every non-private torrent in these
// categories ratio PUBLIC_RATIO or PUBLIC_SEED_MINUTES of seeding, whichever
// comes first. Private trackers (C411...) keep the global rule: their seeding
// requirements come first.
const LIMIT_CATEGORIES = (process.env.QBIT_LIMIT_CATEGORIES || 'omnibus,omnibus-imported,omnibus-packs').split(',');
const PUBLIC_RATIO = process.env.PUBLIC_RATIO || '1';
const PUBLIC_SEED_MINUTES = process.env.PUBLIC_SEED_MINUTES || '1440';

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
    console.log(`[qbit-helper] ${r.ok ? 'renamed' : `rename failed (${r.status} ${await r.text()})`}: "${top}" -> "${want}"`);
  }
}

async function limitPublic() {
  for (const cat of LIMIT_CATEGORIES) {
    const res = await fetch(`${QBIT}/api/v2/torrents/info?category=${encodeURIComponent(cat)}`);
    if (!res.ok) throw new Error(`torrents/info ${res.status}`);
    const todo = (await res.json()).filter((t) => t.private === false
      && (String(t.ratio_limit) !== PUBLIC_RATIO || String(t.seeding_time_limit) !== PUBLIC_SEED_MINUTES));
    if (!todo.length) continue;
    const r = await post('setShareLimits', {
      hashes: todo.map((t) => t.hash).join('|'),
      ratioLimit: PUBLIC_RATIO,
      seedingTimeLimit: PUBLIC_SEED_MINUTES,
      inactiveSeedingTimeLimit: '-2',
      // Required since qBittorrent 5.x; Default = the global settings
      // (action "remove torrent and its files").
      shareLimitAction: 'Default',
      shareLimitsMode: 'Default',
    });
    for (const t of todo) console.log(`[qbit-helper] ${r.ok ? 'seed limit set' : `seed limit failed (${r.status})`} (ratio ${PUBLIC_RATIO} / ${PUBLIC_SEED_MINUTES} min): "${t.name}"`);
  }
}

(async () => {
  for (;;) {
    await tick().catch((e) => console.error(`[qbit-helper] ${e.message}`));
    await limitPublic().catch((e) => console.error(`[qbit-helper] ${e.message}`));
    await new Promise((r) => setTimeout(r, 10000));
  }
})();
