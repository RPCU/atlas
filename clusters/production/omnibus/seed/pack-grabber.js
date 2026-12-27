// Finds, downloads and files the volumes Omnibus gives up on ("Not Found Yet").
//
// Omnibus only takes a release whose title carries the requested volume number
// AND its year. Manga mostly ships as packs ("Ao.Ashi.[INTEGRALE].FR.[CBZ]",
// "[grp] Ao Ashi v01-33") and French singles ("Title.T05.Author.FR.[CBZ]") have
// neither in a form it reads, so such requests waited forever.
//
// Every minute, for each series with NOT_FOUND requests:
//   1. search Prowlarr for the series under all its names (AniList knows the
//      others: "Rainbow: Nisha Rokubō no Shichinin" ships as "Rainbow"), at most
//      once a day, or right away when a new request was parked; keep the releases
//      of that exact series that hold wanted volumes, in English or French, the
//      edition's language first; best one goes to qBittorrent in its own category
//      (Omnibus' importer never sees it). Refused ones are counted in the log;
//   2. once downloaded, copy each wanted volume to the series' folder as
//      "<Series> Vol. 005.cbz" (folders of images are zipped, existing files are
//      never replaced), ask the
//      engine to scan that folder, and run Omnibus' Series Monitor, which closes
//      the requests whose volume is now in the library.
// A release that brought nothing is remembered (/config/pack-grabber.json) and
// the next best one is tried.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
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
const list = (names) => [names].flat();
// Same title whatever the romanisation: Rokubō, Rokubo, Rokubou.
const loose = (s) => words(s).replace(/ou|oo/g, 'o').replace(/uu/g, 'u');
const nameRegex = (name) => new RegExp(`^${words(name).split(' ').join('[^a-z0-9]+')}(?![a-z0-9])`);
const VIDEO = /\b(1080p|720p|480p|2160p|x26[45]|h ?26[45]|hevc|blu ?ray|bdrip|bd|dvd(rip)?|web ?dl|vostfr|flac|aac|mkv|avi|mp4|s\d\d|ost|soundtrack|visual novel)\b/;

// Names a release may use. `full` ones identify the series; `short` ones
// ("Rainbow") are shared by others and need a second proof: its authors, or
// exactly all its volumes.
function seriesNames(name, media) {
  const full = [name];
  const short = [];
  const authors = [];
  const add = (to, n) => {
    if (n && words(n).length >= 3 && /[a-z]/.test(words(n)) && ![...full, ...short].some((x) => words(x) === words(n))) to.push(n);
  };
  if (media) {
    add(full, media.title.romaji);
    add(full, media.title.english);
    for (const n of media.synonyms || []) if (!/[^\u0000-\u024f\u2010-\u203a]/.test(n)) add(words(n).includes(' ') ? full : short, n);
    for (const e of (media.staff || {}).edges || []) {
      if (/^(story|art|original (story|creator))\b/i.test(e.role)) authors.push({ full: words(e.node.name.full || ''), last: words(e.node.name.last || e.node.name.full || '') });
    }
  }
  for (const n of [...full]) {
    const head = n.split(/\s*[:~]\s*|\s+[-–—]\s+/)[0];
    if (words(head).length >= 4) add(short, head);
  }
  return { full, short, authors: authors.filter((a) => a.last.length >= 2) };
}

// AniList's entry for this series, or null.
const sameSeries = (name, year, found) => found
  .filter((m) => m.format !== 'NOVEL' && [m.title.romaji, m.title.english, ...(m.synonyms || [])].some((t) => t && loose(t) === loose(name)))
  .sort((a, b) => Math.abs((a.startDate.year || 0) - (year || 0)) - Math.abs((b.startDate.year || 0) - (year || 0)))[0] || null;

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
// `authors` may stand between the name and the volume.
const OTHER_BOOK = /\b(omnibus|perfect|deluxe|kanzenban|double|triple|3 in 1|2 in 1|artbook|databook|guidebook|novel|roman|anime)\b/;
function releaseCoverage(title, seriesName, authors = []) {
  const name = words(seriesName);
  const others = words(title).replace(name, ' ');
  if (OTHER_BOOK.test(others) || VIDEO.test(others)) return null;
  // The release group in front, then brackets kept only when they say something.
  let t = title.replace(/^\s*(\[[^\]]*\]\s*)+/, '');
  t = t.replace(/[([][^)\]]*[)\]]/g, (b) => (/^[([]\s*\d{1,3}\s*-\s*\d{1,3}\s*[)\]]$|int[eé]grale|complete?|\bv(ol)?\.?\s*\d|\bt\d|tomes?/i.test(b) ? ` ${b.slice(1, -1)} ` : ' | '));
  t = fold(t).replace(/[._]+/g, ' ').replace(/[–—~]/g, '-').replace(/\s+/g, ' ').trim();
  const m = t.match(nameRegex(seriesName));
  if (!m) return null;
  // Whatever stands between the name and the first volume marker belongs to the
  // title of another series ("Ao Ashi Brother Foot T01").
  let rest = t.slice(m[0].length).replace(/^[\s|:,-]+/, '');
  for (const a of [...authors, ...authors]) {
    const by = rest.match(nameRegex(a.full)) || rest.match(nameRegex(a.last));
    if (by) rest = rest.slice(by[0].length).replace(/^[\s|:,&-]+/, '');
  }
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

// A release named after the series and nothing else ("Title (2003-2010)
// (Digital)"): what it holds is only known once it is here.
function maybeWhole(release, seriesName) {
  const title = release.title;
  const others = words(title).replace(words(seriesName), ' ');
  if (OTHER_BOOK.test(others) || VIDEO.test(others) || /\b(epub|mobi|pdf|chapters?|chapitres?|scan \d+|c\d+|ch ?\d+)\b/.test(others)) return false;
  if (!(release.size >= 50e6 && release.size <= 60e9)) return false;
  const t = fold(title.replace(/^\s*(\[[^\]]*\]\s*)+/, '').replace(/[([][^)\]]*[)\]]/g, ' ')).replace(/[._]+/g, ' ').trim();
  const m = t.match(nameRegex(seriesName));
  return !!m && /^[^a-z0-9]*((fr|french|vf|en|eng|english|manga|digital|scans?|cbz|cbr|hq|hd|(19|20)\d\d)[^a-z0-9]*)*(-\s*\w+)?$/.test(t.slice(m[0].length));
}

const covers = (c, n) => !!c && (c.all === true || c.ranges.some(([a, b]) => n >= a && n <= b));

// Best release for the wanted volumes, or null. `names` as from seriesNames;
// `confirmed`: releases an indexer returned for "<short name> <authors>";
// `total`: how many volumes the series has; `refused` collects why the others
// were left out.
function pickRelease(results, series, wanted, tried, held = {}, { names = seriesNames(series.name), confirmed = new Set(), total = 0, refused = [] } = {}) {
  const lang = editionLanguage(series);
  const no = (r, why) => { refused.push({ title: r.title, why }); };
  const scored = [];
  for (const r of results) {
    const id = releaseId(r);
    if (r.protocol !== 'torrent') { no(r, 'not a torrent'); continue; }
    if (tried.includes(id)) { no(r, 'already tried'); continue; }
    const t = ` ${words(r.title)} `;
    const allOfIt = (n) => {
      const c = releaseCoverage(r.title, n, names.authors);
      return !!c && !!c.ranges && total >= 5 && c.ranges.length === 1 && c.ranges[0][0] === 1 && c.ranges[0][1] === total;
    };
    const sure = confirmed.has(id) || names.authors.some((a) => t.includes(` ${a.last} `)) || names.short.some(allOfIt);
    let coverage = null;
    let whole = false;
    for (const n of [...names.full, ...(sure ? names.short : [])]) {
      coverage = coverage || releaseCoverage(r.title, n, names.authors);
      whole = whole || maybeWhole(r, n);
    }
    if (!coverage && !whole) {
      no(r, !sure && names.short.some((n) => releaseCoverage(r.title, n, names.authors)) ? 'same short name, but neither its authors nor all its volumes' : 'another series or edition, or no volumes');
      continue;
    }
    if (!(r.seeders > 0)) { no(r, 'nobody shares it'); continue; }
    const rl = releaseLanguage(r.title);
    if (!rl) { no(r, 'neither English nor French'); continue; }
    // Already opened once: we know exactly what it holds.
    const count = wanted.filter((n) => (held[id] ? held[id].volumes.includes(n) : coverage ? covers(coverage, n) : true)).length;
    if (!count) { no(r, 'holds none of the missing volumes'); continue; }
    scored.push({ r, id, count, unsure: !coverage && !held[id], other: rl !== (lang || 'en') });
  }
  scored.sort((a, b) => a.other - b.other || a.unsure - b.unsure || b.count - a.count || b.r.seeders - a.r.seeders);
  return scored[0] || null;
}
const releaseId = (r) => (r.infoHash || `${r.indexer}|${r.title}|${r.size}`).toLowerCase();

// Volume number of a file inside a pack, or null. `strict` also refuses files
// with other words between the series name and the number: packs often carry a
// spin-off ("Ao Ashi Brotherfoot - T01") next to the series.
function fileVolume(file, seriesName, strict = false) {
  const nameRes = list(seriesName).slice().sort((a, b) => words(b).length - words(a).length).map(nameRegex);
  const read = (part) => {
    let t = fold(part.replace(COMIC, '')).replace(/^\s*(\[[^\]]*\]\s*)+/, '').replace(/[._]+/g, ' ').trim();
    t = t.replace(nameRes.find((re) => re.test(t)) || /^$/, ' ').replace(/[([][^)\]]*[)\]]/g, ' ');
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

// Volumes shipped as folders of images: volume -> { pages }.
function mapFolders(files, seriesName) {
  const map = new Map();
  for (const f of files) {
    if (!/\.(jpe?g|png|webp|avif)$/i.test(f.name) || path.basename(f.name).startsWith('.')) continue;
    const dirs = f.name.split('/').slice(0, -1);
    let n = null;
    for (let i = dirs.length - 1; i >= 0 && n === null; i--) n = fileVolume(`${dirs[i]}.zip`, seriesName, true);
    if (n === null) continue;
    if (!map.has(n)) map.set(n, []);
    map.get(n).push(f);
  }
  for (const [n, pages] of map) if (pages.length < 20) map.delete(n); // not a whole volume
  return map;
}

// Zip without compression (images do not shrink), one page in memory at a time.
async function zipPages(pages, dest) {
  const out = await fs.promises.open(dest, 'w');
  const central = [];
  let at = 0;
  const write = async (b) => { await out.write(b); at += b.length; };
  const sorted = [...pages].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  try {
    for (const [i, p] of sorted.entries()) {
      const data = await fs.promises.readFile(p.path);
      const name = Buffer.from(`${String(i + 1).padStart(4, '0')}${path.extname(p.name).toLowerCase()}`);
      const h = Buffer.alloc(26); // version, flags, method, time, date, crc, sizes, name length, extra length
      h.writeUInt16LE(20, 0); h.writeUInt16LE(0x21, 8); h.writeUInt32LE(zlib.crc32(data), 10);
      h.writeUInt32LE(data.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(name.length, 22);
      const tail = Buffer.alloc(14); // comment length, disk, attributes, offset
      tail.writeUInt32LE(at, 10);
      central.push(Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), h, tail, name);
      await write(Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), h, name]));
      await write(data);
      if (at > 4e9) throw new Error('volume too large to zip');
    }
    const dir = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(sorted.length, 8); end.writeUInt16LE(sorted.length, 10);
    end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
    await write(dir);
    await write(end);
  } finally { await out.close(); }
}

// Volumes to look for, per series. Omnibus searches a series' volumes one after
// the other; it forgets a search when it restarts, and the request then stays
// PENDING for ever: one left alone for LOST_AFTER counts as not found.
const LOST_AFTER = 15 * 60e3;
function groupRequests(requests, now) {
  const bySeries = new Map();
  const at = (d) => (d ? new Date(d).getTime() : 0);
  const keyOf = (r) => `${r.metadataSource || 'COMICVINE'}:${r.volumeId}`;
  for (const r of requests) {
    if (!r.volumeId || r.volumeId === '0') continue;
    const s = bySeries.get(keyOf(r)) || { busy: false, numbers: [], parkedAt: 0, movedAt: 0, searching: false };
    bySeries.set(keyOf(r), s);
    s.movedAt = Math.max(s.movedAt, at(r.updatedAt));
    if (r.status === 'PENDING') s.searching = true;
    else s.parkedAt = Math.max(s.parkedAt, at(r.statusNoteAt));
    if (/^\d+$/.test(r.issueNumber || '')) s.numbers.push(Number(r.issueNumber));
  }
  // Omnibus is still searching this series itself: let it finish first.
  for (const s of bySeries.values()) s.busy = s.searching && now - s.movedAt < LOST_AFTER;
  return bySeries;
}

module.exports = { groupRequests, seriesNames, sameSeries, maybeWhole, mapFolders, zipPages, editionLanguage, releaseLanguage, releaseCoverage, covers, pickRelease, fileVolume, mapFiles, words };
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
    select: { volumeId: true, metadataSource: true, issueNumber: true, status: true, statusNoteAt: true, updatedAt: true },
  });
  return groupRequests(requests, Date.now());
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

// The series' other names and its authors, from AniList (asked once a month).
async function namesOf(series, s) {
  if (s.media !== undefined && Date.now() - (s.mediaAt || 0) < 30 * 24 * 3600e3) return seriesNames(series.name, s.media);
  const query = 'query($s:String){Page(perPage:10){media(search:$s,type:MANGA){format startDate{year} title{romaji english} synonyms staff(perPage:6){edges{role node{name{full last}}}}}}}';
  const w = words(series.name).split(' ');
  // Its search wants its own spelling: shorten the name until it answers.
  const tries = [...new Set([series.name, w.slice(0, 3).join(' '), w.slice(0, 2).join(' '), w[0]])];
  try {
    let media = null;
    for (const q of tries) {
      const res = await get('https://graphql.anilist.co', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables: { s: q } }) });
      media = sameSeries(series.name, series.year, (await res.json()).data.Page.media);
      if (media) break;
    }
    s.media = media;
    s.mediaAt = Date.now();
    save();
  } catch (e) { log(`${series.name}: AniList: ${e.message}`); }
  return seriesNames(series.name, s.media);
}

async function prowlarr(text) {
  const ids = JSON.parse(process.env.OMNIBUS_SEED_INDEXERS || '[]').map((i) => `&indexerIds=${i.id}`).join('');
  const url = `${process.env.OMNIBUS_SETTING_PROWLARR_URL}/api/v1/search?type=search&limit=100&query=${encodeURIComponent(text)}`
    + (process.env.OMNIBUS_SETTING_PROWLARR_CATEGORIES || '').split(',').filter(Boolean).map((c) => `&categories=${c}`).join('') + ids;
  return (await get(url, { headers: { 'X-Api-Key': process.env.OMNIBUS_SETTING_PROWLARR_KEY } })).json();
}

// Every name, then the short ones with the authors, which tells which releases
// of a common title are this series.
async function search(names) {
  const found = new Map();
  const confirmed = new Set();
  const plain = (n) => words(n);
  const by = names.authors.slice(0, 2).map((a) => a.last).join(' ');
  const queries = [...names.full.slice(0, 5), ...names.short.slice(0, 3)].map((n) => [plain(n), false]);
  if (by) for (const n of names.short.slice(0, 3)) queries.push([`${plain(n)} ${by}`, true]);
  let failed = null;
  for (const [text, sure] of new Map(queries)) {
    try {
      for (const r of await prowlarr(text)) {
        const id = releaseId(r);
        if (!found.has(id)) found.set(id, r);
        if (sure) confirmed.add(id);
      }
    } catch (e) { failed = e; }
  }
  if (failed && !found.size) throw failed;
  return { results: [...found.values()], confirmed };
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
  const known = await namesOf(series, state[key]);
  const names = [...known.full, ...known.short];
  let volumes = mapFiles(files, names);
  if (!volumes.size) volumes = new Map([...mapFolders(files, names)].map(([n, pages]) => [n, { name: `${n}.cbz`, pages }]));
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
        volumes = mapFiles(out.map((p) => ({ name: path.relative(dest, p), size: fs.statSync(p).size, path: p })), names);
      }
    }
    const owned = new Set();
    const issues = await prisma.issue.findMany({ where: { seriesId: series.id, attachedVolumeId: null }, select: { number: true, filePath: true } });
    for (const i of issues) if (i.filePath) owned.add(Number(i.number));
    const listed = new Set(issues.map((i) => Number(i.number)));
    const safe = series.name.replace(/[<>:"/\\|?*]/g, ' - ').replace(/\s+/g, ' ').trim();
    fs.mkdirSync(series.folderPath, { recursive: true });
    const added = [];
    for (const [n, f] of [...volumes].sort((a, b) => a[0] - b[0])) {
      if (owned.has(n) || !listed.has(n)) continue; // only volumes this edition has
      const dest = path.join(series.folderPath, `${safe} Vol. ${String(n).padStart(3, '0')}${path.extname(f.name).toLowerCase()}`);
      // Copied before a restart, not linked yet: only the scan is missing.
      if (fs.existsSync(dest)) { added.push(n); continue; }
      // A copy: Omnibus writes metadata into it, the torrent keeps seeding.
      const part = path.join(series.folderPath, `.${path.basename(dest)}.part`);
      if (f.pages) await zipPages(f.pages, part);
      else await fs.promises.copyFile(f.path, part);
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
    const issues = await prisma.issue.findMany({ where: { seriesId: series.id, attachedVolumeId: null }, select: { number: true, filePath: true } });
    const owned = new Set(issues.filter((i) => i.filePath).map((i) => Number(i.number)));
    const total = Math.max(0, ...issues.map((i) => Number(i.number)).filter(Number.isInteger));
    const wanted = [...new Set(w.numbers)].filter((n) => !owned.has(n));
    if (!wanted.length) {
      // Here already, but its request was lost while PENDING, which the monitor
      // never closes: as NOT_FOUND it does.
      if (w.searching) {
        const [source, volumeId] = key.split(/:(.*)/s);
        const { count } = await prisma.request.updateMany({
          where: { volumeId, metadataSource: source === 'COMICVINE' ? undefined : source, status: 'PENDING', updatedAt: { lt: new Date(Date.now() - LOST_AFTER) } },
          data: { status: 'NOT_FOUND' },
        });
        if (count) { log(`${series.name}: closing ${count} lost request(s)`); await runMonitor(); }
      }
      continue;
    }
    // A pack fetched earlier may hold volumes that were not in the library's
    // list back then: use it again while qBittorrent still has it.
    const old = Object.entries(s.held || {}).find(([id, h]) => !(s.tried || []).includes(id) && wanted.some((n) => h.volumes.includes(n)));
    if (old) {
      const [t] = await (await qbit(`torrents/info?hashes=${old[1].hash}`)).json();
      if (t) { s.active = { hash: t.hash, id: old[0], title: old[1].title, at: Date.now() }; save(); continue; }
    }
    const names = await namesOf(series, s);
    const { results, confirmed } = await search(names);
    s.searchedAt = Date.now();
    save();
    const refused = [];
    const best = pickRelease(results, series, wanted, s.tried || [], s.held || {}, { names, confirmed, total, refused });
    if (!best) {
      const why = {};
      for (const x of refused) (why[x.why] = why[x.why] || []).push(x.title);
      log(`${series.name}: ${results.length} results, none usable for volumes ${wanted.join(', ')} (searched as ${[...names.full, ...names.short].join(' / ')})`);
      for (const [w1, titles] of Object.entries(why)) log(`  ${titles.length} × ${w1}, e.g. "${titles[0]}"`);
      continue;
    }
    const disk = fs.statfsSync(path.dirname(series.folderPath));
    // Twice: the torrent's copy and the library's.
    if (disk.bavail * disk.bsize - 2 * (best.r.size || 0) < KEEP_FREE) { log(`${series.name}: not enough free space for "${best.r.title}"`); continue; }
    try {
      const hash = await download(best.r, `pack-${series.id}-${Date.now()}`);
      s.active = { hash, id: best.id, title: best.r.title, at: Date.now() };
      log(`${series.name}: downloading "${best.r.title}" (${best.unsure ? 'contents unknown' : `${best.count} of ${wanted.length} missing volumes`})`);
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
