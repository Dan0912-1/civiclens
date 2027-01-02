// The one-time code Google sends back when a teacher connects Google Classroom.
//
// The server's OAuth callback can't tell who is at the browser, so it passes the
// code and the signed state to us, and the page sends them back with the
// teacher's sign-in (finishGoogleConnect in ./googleClassroom.js).
//
// main.jsx imports this before anything that reports page addresses: loading it
// takes the code out of the address bar and history, and keeps it in memory
// until a page uses it, once.

let pending = null

// The app's custom-scheme link carries them in its query; the website's address
// carries them after the #.
export function parseGoogleReturn(params) {
  const code = params.get('gauth')
  const state = params.get('gstate')
  return code && state ? { code, state } : null
}

function captureGoogleReturn() {
  const query = new URLSearchParams(window.location.search)
  const fragment = new URLSearchParams(window.location.hash.slice(1))
  if (query.get('google') !== 'finish' && !fragment.has('gauth')) return
  pending = parseGoogleReturn(fragment)
  query.delete('google')
  const qs = query.toString()
  window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''))
}
if (typeof window !== 'undefined') captureGoogleReturn()

export function takeGoogleReturn() {
  const taken = pending
  pending = null
  return taken
}
