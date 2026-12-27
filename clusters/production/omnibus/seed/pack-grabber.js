// Finds, downloads and files the volumes Omnibus gives up on ("Not Found Yet").
//
// Omnibus only takes a release whose title carries the requested volume number
// AND its year. Manga mostly ships as packs ("Ao.Ashi.[INTEGRALE].FR.[CBZ]",
// "[grp] Ao Ashi v01-33") and French singles ("Title.T05.Author.FR.[CBZ]") have
// neither in a form it reads, so such requests waited forever.
//
// Every minute, for each series with NOT_FOUND requests:
//   1. search Prowlarr for the series name (at most once a day, or right away
//      when a new request was parked), keep the releases of that exact series,
//      in the edition's language, that hold wanted volumes; best one goes to
//      qBittorrent in its own category (Omnibus' importer never sees it);
//   2. once downloaded, copy each wanted volume to the series' folder as
//      "<Series> Vol. 005.cbz" (existing files are never replaced), ask the
//      engine to scan that folder, and run Omnibus' Series Monitor, which closes
//      the requests whose volume is now in the library.
// A release that brought nothing is remembered (/config/pack-grabber.json) and
// the next best one is tried.
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

const QBIT = process.env.QBIT_URL || 'http://qbittorrent.media:8080';
const CATEGORY = process.env.QBIT_PACK_CATEGORY || 'omnibus-packs';
const STATE_FILE = process.env.PACK_STATE_FILE || '/config/pack-grabber.json';
const ENGINE = process.env.OMNIBUS_ENGINE_URL || 'http://127.0.0.1:8000';
const TMP_ROOT = process.env.OMNIBUS_SETTING_DOWNLOAD_PATH || '/media/manga/downloads';
const SEARCH_EVERY = 24 * 3600e3;
const STUCK_AFTER = 3 * 24 * 3600e3;
const KEEP_FREE = 150e9; // bytes left on the media share after the download

const COMIC = /\.(cbz|cbr|zip|rar|cb7|epub)$/i;
const log = (m) => console.log(`[pack-grabber] ${m}`);

// ---- titles ---------------------------------------------------------------
const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/['’`]/g, '').replace(/&/g, ' and ');
const words = (s) => fold(s).replace(/[^a-z0-9]+/g, ' ').trim();

const FR_PUBLISHERS = /\b(mangetsu|pika|glenat|kana|ki oon|kioon|kurokawa|kaze|delcourt|tonkam|soleil|doki doki|akata|nobi nobi|vega|dupuis|casterman|meian|noeve|ototo|taifu|komikku|crunchyroll sas|panini france|imho|isan|mana books|michel lafon)\b/;
const EN_PUBLISHERS = /\b(viz|kodansha comics|kodansha usa|yen press|seven seas|dark horse|vertical|tokyopop|titan|square enix manga|j novel|denpa|one peace|ablaze|udon)\b/;

// 'fr', 'en' or null (edition unknown: English first, then French).
function editionLanguage(series) {
  const publisher = words(series.publisher || '');
  const about = fold(series.description || '').replace(/<[^>]+>/g, ' ');
  if (FR_PUBLISHERS.test(publisher) || /\bfrench (translation|edition|version)\b|\b(edition|version|traduction) francaise\b/.test(about)) return 'fr';
  if (EN_PUBLISHERS.test(publisher) || /\benglish (translation|edition|version)\b/.test(about)) return 'en';
  return null;
}

// Language of a release; null = one we never want (raw or another language).
function releaseLanguage(title) {
  if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(title)) return null;
  const t = ` ${words(title)} `;
  if (/ (ita|italian|spa|spanish|esp|espanol|castellano|ger|german|deutsch|por|portuguese|pt br|rus|russian|pol|polish|kor|korean|chi|chinese|vie|vietnamese|ind|indonesian|raw|raws|japanese|jpn) /.test(t)) return null;
  if (/ (fr|french|vf|vff|truefrench|integrale|tomes?) /.test(t) || / t\d{1,3} /.test(t)) return 'fr';
  return 'en';
}

// Volumes held by a release of exactly this series: { all: true } for a
// complete one, { ranges: [[1, 33]] }, or null when it is another series, has no
// volume information, or is numbered differently (omnibus editions...).
function releaseCoverage(title, seriesName) {
  const name = words(seriesName);
  if (/\b(omnibus|perfect|deluxe|kanzenban|double|triple|3 in 1|2 in 1|full colou?r|couleurs?|artbook|databook|guidebook|novel|roman|anime)\b/.test(words(title).replace(name, ' '))) return null;
  // The release group in front, then brackets kept only when they say something.
  let t = title.replace(/^\s*(\[[^\]]*\]\s*)+/, '');
  t = t.replace(/[([][^)\]]*[)\]]/g, (b) => (/int[eé]grale|complete?|\bv(ol)?\.?\s*\d|\bt\d|tomes?/i.test(b) ? ` ${b.slice(1, -1)} ` : ' | '));
  t = fold(t).replace(/[._]+/g, ' ').replace(/[–—~]/g, '-').replace(/\s+/g, ' ').trim();
  const nameRe = new RegExp(`^${name.split(' ').join('[^a-z0-9]+')}(?![a-z0-9])`);
  const m = t.match(nameRe);
  if (!m) return null;
  // Whatever stands between the name and the first volume marker belongs to the
  // title of another series ("Ao Ashi Brother Foot T01").
  const rest = t.slice(m[0].length).replace(/^[\s|:,-]+/, '');
  if (/^(integrale|complete?)\b/.test(rest)) return { all: true };
  const num = '(\\d{1,3})(?!\\d)';
  const marker = '(?:volumes?|vols?|tomes?|v|t|#)?[\\s.]*';
  const range = new RegExp(`^${marker}${num}\\s*(?:-|a|to|au)\\s*(?:v|t)?${num}`);
  const single = new RegExp(`^(?:volumes?|vols?|tomes?|v|t|#)[\\s.]*${num}`);
  const ranges = [];
  let s = rest;
  for (;;) {
    let r = s.match(range);
    if (r && Number(r[2]) > Number(r[1])) ranges.push([Number(r[1]), Number(r[2])]);
    else {
      r = s.match(single) || (ranges.length ? s.match(new RegExp(`^${num}`)) : null);
      if (!r) break;
      ranges.push([Number(r[1]), Number(r[1])]);
    }
    s = s.slice(r[0].length);
    const next = s.match(/^\s*[,+&]\s*/);
    if (!next) break;
    s = s.slice(next[0].length);
  }
  if (!ranges.length) return null;
  return { ranges };
}

const covers = (c, n) => !!c && (c.all === true || c.ranges.some(([a, b]) => n >= a && n <= b));

// Best release for the wanted volumes, or null.
function pickRelease(results, series, wanted, tried, held = {}) {
  const lang = editionLanguage(series);
  const scored = [];
  for (const r of results) {
    const id = releaseId(r);
    if (r.protocol !== 'torrent' || !(r.seeders > 0) || tried.includes(id)) continue;
    const rl = releaseLanguage(r.title);
    if (!rl || (lang && rl !== lang)) continue;
    const coverage = releaseCoverage(r.title, series.name);
    // Already opened once: we know exactly what it holds.
    const count = wanted.filter((n) => (held[id] ? held[id].volumes.includes(n) : covers(coverage, n))).length;
    if (count) scored.push({ r, id, count, rl });
  }
  scored.sort((a, b) => (a.rl === b.rl ? 0 : a.rl === 'en' ? -1 : 1) || b.count - a.count || b.r.seeders - a.r.seeders);
  return scored[0] || null;
}
const releaseId = (r) => (r.infoHash || `${r.indexer}|${r.title}|${r.size}`).toLowerCase();

// Volume number of a file inside a pack, or null. `strict` also refuses files
// with other words between the series name and the number: packs often carry a
// spin-off ("Ao Ashi Brotherfoot - T01") next to the series.
function fileVolume(file, seriesName, strict = false) {
  const nameRe = new RegExp(`^${words(seriesName).split(' ').join('[^a-z0-9]+')}(?![a-z0-9])`);
  const read = (part) => {
    let t = fold(part.replace(COMIC, '')).replace(/^\s*(\[[^\]]*\]\s*)+/, '').replace(/[._]+/g, ' ').trim();
    t = t.replace(nameRe, ' ').replace(/[([][^)\]]*[)\]]/g, ' ');
    const m = t.match(/(?:^|[^a-z0-9])(?:volume|vol|tome|v|t|#)\s*-?\s*0*(\d{1,3})(?![\d])/);
    if (strict && /[a-z]/.test(m ? t.slice(0, m.index) : t.replace(/\d+.*$/, ''))) return null;
    if (m) return Number(m[1]);
    if (/(?:^|[^a-z])(?:c|ch|chap|chapter|chapitre)\s*\d/.test(t)) return null;
    const bare = t.match(/(?<!\d)\d{1,3}(?!\d)/g);
    return bare && bare.length === 1 ? Number(bare[0]) : null;
  };
  const parts = file.split('/');
  const own = read(parts[parts.length - 1]);
  return own !== null || parts.length < 3 ? own : read(parts[parts.length - 2]);
}

// volume -> largest file holding it; loosely named files only count when the
// pack has no plainly named one
function mapFiles(files, seriesName, strict = true) {
  const map = new Map();
  for (const f of files) {
    if (!COMIC.test(f.name) || path.basename(f.name).startsWith('.')) continue;
    const n = fileVolume(f.name, seriesName, strict);
    if (n === null) continue;
    if (!map.has(n) || map.get(n).size < f.size) map.set(n, f);
  }
  return map.size || !strict ? map : mapFiles(files, seriesName, false);
}

module.exports = { editionLanguage, releaseLanguage, releaseCoverage, covers, pickRelease, fileVolume, mapFiles, words };
if (require.main !== module) return;

// ---- worker ---------------------------------------------------------------
process.umask(0o002);
const req = createRequire('/app/');
const { PrismaClient } = req('@prisma/client');
const prisma = new PrismaClient();

let state = {};
try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { /* first run */ }
const save = () => {
  fs.writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(state, null, 1));
  fs.renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = async (url, init = {}) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(90000), ...init });
  if (!res.ok) throw new Error(`${new URL(url).pathname} answered ${res.status}`);
  return res;
};
const qbit = (ep, params) => get(`${QBIT}/api/v2/${ep}`, params && {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params),
});

async function wantedVolumes() {
  const requests = await prisma.request.findMany({
    where: { status: { in: ['NOT_FOUND', 'PENDING'] }, OR: [{ snoozedUntil: null }, { snoozedUntil: { lt: new Date() } }] },
    select: { volumeId: true, metadataSource: true, issueNumber: true, status: true, statusNoteAt: true },
  });
  const bySeries = new Map();
  for (const r of requests) {
    if (!r.volumeId || r.volumeId === '0') continue;
    const key = `${r.metadataSource || 'COMICVINE'}:${r.volumeId}`;
    if (!bySeries.has(key)) bySeries.set(key, { busy: false, numbers: [], parkedAt: 0 });
    const s = bySeries.get(key);
    // Omnibus is still searching this series itself: let it finish first.
    if (r.status === 'PENDING') { s.busy = true; continue; }
    if (/^\d+$/.test(r.issueNumber || '')) s.numbers.push(Number(r.issueNumber));
    s.parkedAt = Math.max(s.parkedAt, r.statusNoteAt ? new Date(r.statusNoteAt).getTime() : 0);
  }
  return bySeries;
}

async function findSeries(key) {
  const [metadataSource, metadataId] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  const series = await prisma.series.findFirst({ where: { metadataSource, metadataId } });
  if (!series || !series.folderPath || !series.libraryId) return null;
  const library = await prisma.library.findUnique({ where: { id: series.libraryId } });
  // Only manga: comics number issues, trades and annuals separately.
  if (!library || !library.isManga || !path.resolve(series.folderPath).startsWith(`${path.resolve(library.path)}/`)) return null;
  // Foreign editions of a manga are often not recognised as manga by Omnibus.
  if (!series.isManga) await prisma.series.update({ where: { id: series.id }, data: { isManga: true } });
  return { series, library };
}

async function search(series) {
  const ids = JSON.parse(process.env.OMNIBUS_SEED_INDEXERS || '[]').map((i) => `&indexerIds=${i.id}`).join('');
  const url = `${process.env.OMNIBUS_SETTING_PROWLARR_URL}/api/v1/search?type=search&limit=100&query=${encodeURIComponent(series.name)}`
    + (process.env.OMNIBUS_SETTING_PROWLARR_CATEGORIES || '').split(',').filter(Boolean).map((c) => `&categories=${c}`).join('') + ids;
  return (await get(url, { headers: { 'X-Api-Key': process.env.OMNIBUS_SETTING_PROWLARR_KEY } })).json();
}

async function download(release, tag) {
  const form = new FormData();
  const source = release.downloadUrl || release.magnetUrl;
  let magnet = source.startsWith('magnet:') ? source : null;
  if (!magnet) {
    const res = await fetch(source, { redirect: 'manual', signal: AbortSignal.timeout(60000) });
    const to = res.headers.get('location');
    if (to && to.startsWith('magnet:')) magnet = to;
    else {
      const file = to ? await get(new URL(to, source).href) : res;
      if (!file.ok) throw new Error(`the indexer answered ${file.status}`);
      form.set('torrents', new Blob([await file.arrayBuffer()]), 'pack.torrent');
    }
  }
  if (magnet) form.set('urls', magnet);
  form.set('category', CATEGORY);
  form.set('tags', tag);
  await fetch(`${QBIT}/api/v2/torrents/createCategory`, { method: 'POST', body: new URLSearchParams({ category: CATEGORY, savePath: '' }) });
  await get(`${QBIT}/api/v2/torrents/add`, { method: 'POST', body: form });
  for (let i = 0; i < 15; i++) {
    const [t] = await (await qbit(`torrents/info?tag=${encodeURIComponent(tag)}`)).json();
    if (t) return t.hash;
    await sleep(2000);
  }
  throw new Error('qBittorrent did not take it (already there?)');
}

async function fileAway(key, torrent) {
  const found = await findSeries(key);
  if (!found) throw new Error('the series left the library');
  const { series, library } = found;
  const files = (await (await qbit(`torrents/files?hash=${torrent.hash}`)).json())
    .filter((f) => f.priority !== 0)
    .map((f) => ({ name: f.name, size: f.size, path: path.join(torrent.save_path, f.name) }));
  let volumes = mapFiles(files, series.name);
  let scratch = null;
  const comics = files.filter((f) => COMIC.test(f.name));
  try {
    // One archive holding all the volumes: the engine unpacks it (zip and rar).
    if (comics.length === 1) {
      const dest = path.join(TMP_ROOT, `.pack-${torrent.hash}`);
      const headers = { 'Content-Type': 'application/json', 'X-Internal-Secret': process.env.NEXTAUTH_SECRET || '' };
      const ask = async (body) => (await get(`${ENGINE}/api/importer/nested`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(280000) })).json();
      if ((await ask({ path: comics[0].path })).count > 1) {
        scratch = dest;
        fs.mkdirSync(dest, { recursive: true });
        const out = (await ask({ path: comics[0].path, dest_dir: dest })).files || [];
        volumes = mapFiles(out.map((p) => ({ name: path.relative(dest, p), size: fs.statSync(p).size, path: p })), series.name);
      }
    }
    const owned = new Set();
    const issues = await prisma.issue.findMany({ where: { seriesId: series.id, attachedVolumeId: null }, select: { number: true, filePath: true } });
    for (const i of issues) if (i.filePath) owned.add(Number(i.number));
    const known = new Set(issues.map((i) => Number(i.number)));
    const safe = series.name.replace(/[<>:"/\\|?*]/g, ' - ').replace(/\s+/g, ' ').trim();
    fs.mkdirSync(series.folderPath, { recursive: true });
    const added = [];
    for (const [n, f] of [...volumes].sort((a, b) => a[0] - b[0])) {
      if (owned.has(n) || !known.has(n)) continue; // only volumes this edition has
      const dest = path.join(series.folderPath, `${safe} Vol. ${String(n).padStart(3, '0')}${path.extname(f.name).toLowerCase()}`);
      // Copied before a restart, not linked yet: only the scan is missing.
      if (fs.existsSync(dest)) { added.push(n); continue; }
      // A copy: Omnibus writes metadata into it, the torrent keeps seeding.
      const part = path.join(series.folderPath, `.${path.basename(dest)}.part`);
      await fs.promises.copyFile(f.path, part);
      await fs.promises.rename(part, dest);
      added.push(n);
    }
    if (!added.length) return null;
    log(`${series.name}: added volumes ${added.join(', ')}`);
    await get(`${ENGINE}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Secret': process.env.NEXTAUTH_SECRET || '' },
      body: JSON.stringify({ library_id: library.id, library_path: library.path, specific_path: series.folderPath }),
    });
    for (let i = 0; i < 60; i++) {
      await sleep(5000);
      const linked = await prisma.issue.findMany({ where: { seriesId: series.id, filePath: { not: null } }, select: { number: true } });
      if (added.every((n) => linked.some((l) => Number(l.number) === n))) break;
    }
    await runMonitor();
    return [...volumes.keys()];
  } finally {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }
}

// Same job as Admin -> Jobs -> Series Monitor: closes the fulfilled requests.
async function runMonitor() {
  const { Queue } = req('bullmq');
  const redis = new URL(process.env.OMNIBUS_REDIS_URL || 'redis://127.0.0.1:6379/0');
  const queue = new Queue('omnibus-background-jobs', { connection: { host: redis.hostname, port: Number(redis.port || 6379) } });
  try {
    await queue.add('SERIES_MONITOR', { type: 'SERIES_MONITOR' }, { jobId: `pack_grabber_${Date.now()}`, removeOnComplete: 100, removeOnFail: 500 });
  } finally { await queue.close(); }
}

async function finishDownloads() {
  const torrents = await (await qbit(`torrents/info?category=${encodeURIComponent(CATEGORY)}`)).json();
  for (const [key, s] of Object.entries(state)) {
    if (!s.active) continue;
    const t = torrents.find((x) => x.hash === s.active.hash);
    const give = (why) => {
      log(`${s.active.title}: ${why}; trying the next release`);
      s.tried = [...(s.tried || []), s.active.id].slice(-50);
      s.active = null;
      s.searchedAt = 0;
      save();
    };
    if (!t) { give('no longer in qBittorrent'); continue; }
    if (t.progress < 1 || /^(moving|checking)/.test(t.state)) {
      if (Date.now() - s.active.at > STUCK_AFTER && !(t.dlspeed > 0)) {
        await qbit('torrents/delete', { hashes: t.hash, deleteFiles: 'true' }); // our own unfinished download
        give('not finished after 3 days');
      }
      continue;
    }
    try {
      const volumes = await fileAway(key, t);
      if (!volumes) { give('holds no missing volume we can read'); continue; }
      s.held = { ...s.held, [s.active.id]: { hash: t.hash, title: s.active.title, volumes } };
      s.active = null;
      s.searchedAt = 0; // volumes it did not hold: look for them right away
      s.settleUntil = Date.now() + 10 * 60e3; // the monitor closes the requests first
      save();
    } catch (e) {
      s.active.errors = (s.active.errors || 0) + 1;
      log(`${s.active.title}: ${e.message} (attempt ${s.active.errors})`);
      if (s.active.errors >= 20) give('cannot be filed'); else save();
    }
  }
}

async function startDownloads() {
  for (const [key, w] of await wantedVolumes()) {
    const s = state[key] || (state[key] = {});
    if (w.busy || !w.numbers.length || s.active || (s.settleUntil || 0) > Date.now()) continue;
    const last = s.searchedAt || 0;
    if (Date.now() - last < SEARCH_EVERY && w.parkedAt <= last) continue;
    const found = await findSeries(key);
    if (!found) continue;
    const { series } = found;
    const owned = new Set((await prisma.issue.findMany({ where: { seriesId: series.id, filePath: { not: null } }, select: { number: true } })).map((i) => Number(i.number)));
    const wanted = [...new Set(w.numbers)].filter((n) => !owned.has(n));
    if (!wanted.length) continue;
    // A pack fetched earlier may hold volumes that were not in the library's
    // list back then: use it again while qBittorrent still has it.
    const old = Object.entries(s.held || {}).find(([id, h]) => !(s.tried || []).includes(id) && wanted.some((n) => h.volumes.includes(n)));
    if (old) {
      const [t] = await (await qbit(`torrents/info?hashes=${old[1].hash}`)).json();
      if (t) { s.active = { hash: t.hash, id: old[0], title: old[1].title, at: Date.now() }; save(); continue; }
    }
    const results = await search(series);
    s.searchedAt = Date.now();
    save();
    const best = pickRelease(results, series, wanted, s.tried || [], s.held || {});
    if (!best) { log(`${series.name}: ${results.length} results, none holds volumes ${wanted.join(', ')}`); continue; }
    const disk = fs.statfsSync(path.dirname(series.folderPath));
    // Twice: the torrent's copy and the library's.
    if (disk.bavail * disk.bsize - 2 * (best.r.size || 0) < KEEP_FREE) { log(`${series.name}: not enough free space for "${best.r.title}"`); continue; }
    try {
      const hash = await download(best.r, `pack-${series.id}-${Date.now()}`);
      s.active = { hash, id: best.id, title: best.r.title, at: Date.now() };
      log(`${series.name}: downloading "${best.r.title}" (${best.count} of ${wanted.length} missing volumes)`);
    } catch (e) {
      log(`${series.name}: "${best.r.title}" refused: ${e.message}`);
      s.tried = [...(s.tried || []), best.id].slice(-50);
      s.searchedAt = 0;
    }
    save();
  }
}

(async () => {
  log('started');
  for (;;) {
    await finishDownloads().catch((e) => console.error(`[pack-grabber] ${e.message}`));
    await startDownloads().catch((e) => console.error(`[pack-grabber] ${e.message}`));
    await sleep(60000);
  }
})();
