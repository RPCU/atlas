const $ = id => document.getElementById(id)
const wait = ms => new Promise(r => setTimeout(r, ms))
const lost = { error: 'Could not reach Komga. Check your connection and try again.' }

const get = async path => {
  const res = await fetch(path).catch(() => null)
  return { status: res?.status ?? 0, ...(res ? await res.json().catch(() => lost) : lost) }
}

function send(file, folder, progress) {
  return new Promise(done => {
    const x = new XMLHttpRequest()
    x.open('PUT', `/add/api/books?${new URLSearchParams({ name: file.name, folder })}`)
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
  const li = document.createElement('li'), name = document.createElement('b'), text = document.createElement('span'), bar = document.createElement('progress')
  name.textContent = file.name
  text.textContent = 'Waiting…'
  bar.value = 0
  bar.setAttribute('aria-label', `Sending ${file.name}`)
  li.append(name, text, bar)
  $('list').prepend(li)
  return { li, text, bar, say(t, kind = '') { text.textContent = t; li.className = kind; if (kind) bar.remove() } }
}

// Komga reads the file after the upload: a big one takes a while.
async function follow(path, r) {
  for (let i = 0; i < 40; i++) {
    await wait(3000)
    const b = await get(`/add/api/book?${new URLSearchParams({ path })}`)
    if (!b.id) continue
    if (!b.ready) return r.say('Added, but Komga could not open this file.', 'bad')
    r.say('In Komga. ', 'done')
    const a = document.createElement('a')
    a.href = `/book/${b.id}`
    a.textContent = 'Open'
    a.setAttribute('aria-label', `Open ${b.title}`)
    return r.text.append(a)
  }
  r.say('Added. Komga will show it when it has read it.', 'done')
}

let last = Promise.resolve(), sending = 0
function add(files) {
  const folder = $('folder').value
  for (const file of files) {
    const r = row(file)
    sending++
    // One after the other: the order stays, and one slow line isn't shared.
    last = last.then(async () => {
      r.say('Sending…')
      const a = await send(file, folder, p => { r.bar.value = p; if (p === 1) r.say('Checking…') })
      sending--
      if (!a.path) return r.say(a.error ?? lost.error, 'bad')
      r.say(`Added to ${a.folder}. Komga is reading it…`, 'done')
      follow(a.path, r)
    })
  }
}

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
