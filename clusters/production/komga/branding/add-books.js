// A link to /add/ (../add), only for people who may add books. Not over a book.
const res = await fetch('/add/api/me').catch(() => null)
if (res?.ok) {
  const a = document.createElement('a')
  a.id = 'add-books'
  a.href = '/add/'
  a.textContent = '+ Add books'
  document.body.append(a)
  const show = () => { a.hidden = /\/read(-|$)|^\/(login|startup)/.test(location.pathname) }
  show()
  setInterval(show, 500)
}
