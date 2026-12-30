// The bill page's main request, and its head start.
//
// The page's title comes from this request, and the request used to wait for
// the app, then the page's code, to load and draw first. On a phone that was
// most of the time to the title. Now src/bill-request.js, a small script in
// the page's HTML, sends it straight away, and BillDetail picks up the answer.
import { getApiBase } from './api'

// Personalization waits for this request (it carries the stored stage), so it
// must end; same bound as the full-text fetch.
const DETAIL_FETCH_TIMEOUT_MS = 15000

export function billDetailUrl({ congress, state, session, type, number, legiscanId }) {
  if (state) {
    // State bills resolve from the path alone (no legiscan_id needed).
    return `${getApiBase()}/api/state-bill/${state}/${type}/${number}`
      + (session ? `?session=${encodeURIComponent(session)}` : '')
  }
  return `${getApiBase()}/api/bill/${congress}/${type}/${number}`
    + (legiscanId ? `?legiscan_id=${legiscanId}` : '')
}

const send = (url) => fetch(url, { signal: AbortSignal.timeout(DETAIL_FETCH_TIMEOUT_MS) })

/** The address's bill request URL, or null when it isn't a bill page. */
export function billUrlForLocation({ pathname, search }) {
  let parts
  try { parts = pathname.replace(/\/+$/, '').split('/').slice(1).map(decodeURIComponent) } catch { return null }
  const kind = parts[0]?.toLowerCase()
  if (kind === 'bill' && parts.length === 4) {
    const [, congress, type, number] = parts
    return billDetailUrl({ congress, type, number, legiscanId: new URLSearchParams(search).get('legiscan_id') || '' })
  }
  if (kind === 'states' && (parts.length === 4 || parts.length === 5)) {
    const state = parts[1]
    const session = parts.length === 5 ? parts[2] : undefined
    const [type, number] = parts.slice(-2)
    return billDetailUrl({ state, session, type, number })
  }
  return null
}

let early = null
let started = false

/** Sends the request for a bill address. Only the first call does anything. */
export function startBillRequest(location) {
  if (started) return
  started = true
  const url = billUrlForLocation(location)
  // Runs before the polyfills: an old browser skips the head start.
  if (!url || typeof AbortSignal.timeout !== 'function') return
  const response = send(url)
  response.catch(() => {}) // BillDetail handles it, if it gets that far
  early = { url, response }
}

/** The early answer if it is for this URL (used once), else a new request. */
export function fetchBillDetail(url) {
  const head = early
  early = null
  return head?.url === url ? head.response : send(url)
}
