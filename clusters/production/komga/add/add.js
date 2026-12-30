const $ = id => document.getElementById(id)
const wait = ms => new Promise(r => setTimeout(r, ms))
const lost = { error: 'Could not reach Komga. Check your connection and try again.' }

const get = async (path, options) => {
  const res = await fetch(path, options).catch(() => null)
  return { status: res?.status ?? 0, ...(res ? await res.json().catch(() => lost) : lost) }
}

function send(file, folder, library, progress) {
  return new Promise(done => {
    const x = new XMLHttpRequest()
    x.open('PUT', `/add/api/books?${new URLSearchParams({ name: file.name, folder, library })}`)
    x.setRequestHeader('X-Add', '1')
    x.setRequestHeader('Content-Type', 'application/octet-stream')
    x.responseType = 'json'
    x.upload.onprogress = e => { if (e.lengthComputable) progress(e.loaded / e.total) }
    x.onload = () => done(x.response ?? lost)
    x.onerror = x.onabort = () => done(lost)
    x.send(file)
  })
}

function row(file) {
  const li = document.createElement('li'), name = document.createElement('b'), text = document.createElement('span'), more = document.createElement('small'), bar = document.createElement('progress')
  name.textContent = file.name
  text.textContent = 'Waiting…'
  more.textContent = 'Looking for its details…'
  bar.value = 0
  bar.setAttribute('aria-label', `Sending ${file.name}`)
  li.append(name, text, bar)
  $('list').prepend(li)
  return { li, text, more, bar, say(t, kind = '') { text.textContent = t; li.className = kind; if (kind) bar.remove() } }
}

// Komga reads the file after the upload: a big one takes a while.
const names = { title: 'title', authors: 'author', releaseDate: 'year', summary: 'summary', cover: 'cover' }

const outcome = d => d.failed ? 'Open Library did not answer: other details left as they are.'
  : !d.found ? 'No sure match on Open Library: other details left as they are.'
  : `${d.added.length ? `Added from Open Library: ${d.added.map(k => names[k]).join(', ')}.` : 'Open Library had nothing to add.'} Matched “${d.found}”.`

async function follow(path, look, r) {
  let shown = false
  for (let i = 0; i < 40; i++) {
    await wait(3000)
    const b = await get(`/add/api/book?${new URLSearchParams({ path })}`)
    if (!b.id) continue
    if (!b.ready) return r.say('Added, but Komga could not open this file.', 'bad')
    if (!shown) {
      shown = true
      r.say('In Komga. ', 'done')
      const a = document.createElement('a')
      a.href = `/book/${b.id}`
      a.textContent = 'Open'
      a.setAttribute('aria-label', `Open ${b.title}`)
      r.text.append(a)
      if (look) r.li.append(r.more)
    }
    if (!look) return
    const d = b.details
    if (!d) continue
    r.more.textContent = outcome(d)
    return list()
  }
  if (shown) return r.more.remove()
  r.say('Added. Komga will show it when it has read it.', 'done')
}

let last = Promise.resolve(), sending = 0
function add(files) {
  const library = $('form').library.value, folder = library === 'books' ? $('folder').value : ''
  for (const file of files) {
    const r = row(file)
    sending++
    // One after the other: the order stays, and one slow line isn't shared.
    last = last.then(async () => {
      r.say('Sending…')
      const a = await send(file, folder, library, p => { r.bar.value = p; if (p === 1) r.say('Checking…') })
      sending--
      if (a.manga) {
        r.say('Sent to Omnibus.', 'done')
        r.more.textContent = 'It files it into Manga within 15 minutes, or keeps it under Unmatched for an admin.'
        return r.li.append(r.more)
      }
      if (!a.path) return r.say(a.error ?? lost.error, 'bad')
      r.say(`Added to ${a.folder}. Komga is reading it…`, 'done')
      follow(a.path, a.look, r)
    })
  }
}

// The books already there, for those who may change them.
// Lower case, without accents: "lievre" finds "Lièvre".
const plain = t => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

function describe(li, b) {
  // The path too: a book without an author is often in a folder named after them.
  li.dataset.find = plain(`${b.title} ${b.author} ${b.path}`)
  li.querySelector('b').textContent = b.title
  const folder = b.path.includes('/') ? b.path.slice(0, b.path.lastIndexOf('/')) : ''
  li.querySelector('small').textContent = [b.author || `No author${folder ? ` (folder ${folder})` : ''}`, b.missing.length && `missing: ${b.missing.map(k => names[k]).join(', ')}`].filter(Boolean).join(' · ')
}

async function update(e, li, b) {
  e.preventDefault()
  const form = e.target, say = form.querySelector('[role=status]'), button = form.querySelector('button')
  button.disabled = true
  say.textContent = 'Saving…'
  const a = await get('/add/api/details', { method: 'POST', headers: { 'X-Add': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id: b.id, title: form.title.value, author: form.author.value, replace: form.replace.checked }) })
  let text = a.error ?? 'Saved. Still looking for the rest.'
  if (a.path) {
    say.textContent = 'Saved. Looking for the rest…'
    for (let i = 0; i < 40; i++) {
      await wait(2000)
      const { details } = await get(`/add/api/details?${new URLSearchParams({ path: a.path })}`)
      if (!details) continue
      text = `${a.changed ? 'Saved. ' : ''}${outcome(details)}`
      break
    }
    const now = (await get('/add/api/books')).books?.find(x => x.id === b.id)
    if (now) { describe(li, now); form.title.value = now.title; form.author.value = now.author; form.replace.checked = false }
  }
  say.textContent = text
  button.disabled = false
}

const shown = new Set()
async function list() {
  if (!me.edit) return
  const { books = [] } = await get('/add/api/books')
  for (const b of books) {
    if (shown.has(b.id)) continue // may be open, being changed
    shown.add(b.id)
    const li = $('book').content.cloneNode(true).querySelector('li'), form = li.querySelector('form')
    describe(li, b)
    form.title.value = b.title
    form.author.value = b.author
    form.addEventListener('submit', e => update(e, li, b))
    $('books').append(li)
  }
  $('there').hidden = !shown.size
}
$('filter').addEventListener('input', e => {
  const words = plain(e.target.value).split(/\s+/)
  for (const li of $('books').children) li.hidden = !words.every(w => li.dataset.find.includes(w))
})

addEventListener('beforeunload', e => { if (sending) e.preventDefault() })
$('form').addEventListener('submit', e => e.preventDefault())
$('files').addEventListener('change', e => { add([...e.target.files]); e.target.value = '' })
// Anywhere on the page: a file dropped beside the box must not replace the page.
for (const kind of ['dragover', 'dragleave', 'drop']) {
  addEventListener(kind, e => {
    e.preventDefault()
    $('drop').classList.toggle('over', kind === 'dragover')
    if (kind === 'drop' && !$('form').hidden) add([...e.dataTransfer.files])
  })
}

const me = await get('/add/api/me')
if (me.folders) {
  $('note').hidden = true
  $('form').hidden = false
  $('folders').append(...me.folders.map(f => new Option(f, f)))
  $('where').hidden = !me.manga
  $('where').addEventListener('change', () => {
    const manga = $('form').library.value === 'manga'
    $('bookonly').hidden = manga
    $('mangahint').hidden = !manga
    $('files').accept = manga ? '.cbz,.zip,.cbr,.rar,.epub' : '.epub,.pdf,.cbz,.zip,.cbr,.rar'
    $('kinds').textContent = manga ? 'CBZ, CBR or EPUB, up to 2 GB each' : 'EPUB, PDF, CBZ or CBR, up to 2 GB each'
  })
  list()
} else {
  $('note').textContent = me.error
  if (me.status === 401) {
    const a = document.createElement('a')
    a.href = '/login'
    a.textContent = 'Sign in'
    $('note').textContent = 'Sign in to Komga, then come back to this page. '
    $('note').append(a)
  }
}
