// Where to go once a session lands. App.jsx takes the path when `user`
// appears.
//
// A same-tab sign-in (email, or a Google/Apple redirect to the site root)
// uses sessionStorage. A new account is confirmed from an email link that
// opens another tab, which can't see it, so sign-up also stores the path in
// localStorage, for one hour.
const TAB_KEY = 'ck_return_to'
const SIGNUP_KEY = 'ck_signup_return_to'
const SIGNUP_TTL_MS = 60 * 60 * 1000

export function setReturnTo(path) {
  try { sessionStorage.setItem(TAB_KEY, path) } catch { /* storage blocked: land on the page, signed in */ }
}

export function setSignupReturnTo(path) {
  try { localStorage.setItem(SIGNUP_KEY, JSON.stringify({ path, at: Date.now() })) } catch { /* as above */ }
}

/** Drops this tab's return if it is still `path` (another page may own it). */
export function clearReturnTo(path) {
  try { if (sessionStorage.getItem(TAB_KEY) === path) sessionStorage.removeItem(TAB_KEY) } catch { /* nothing stored */ }
}

/** The stored path, or null. Reading it uses it up. */
export function takeReturnTo() {
  let target = null
  try {
    target = sessionStorage.getItem(TAB_KEY)
    sessionStorage.removeItem(TAB_KEY)
  } catch { /* ignore */ }
  try {
    const saved = JSON.parse(localStorage.getItem(SIGNUP_KEY) || 'null')
    localStorage.removeItem(SIGNUP_KEY)
    if (!target && saved && Date.now() - saved.at < SIGNUP_TTL_MS) target = saved.path
  } catch { /* ignore */ }
  return typeof target === 'string' && target.startsWith('/') && !target.startsWith('//') ? target : null
}
