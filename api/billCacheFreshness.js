// Is the stored LegiScan getBill response older than the bill's current state?
// `currentHash` is bills.change_hash, which the nightly catalog sync keeps from
// getMasterList. No hash there means we can't tell (see billRefreshReason).
//
// A refetch records the hash it was made for in bill_cache.change_hash, and the
// response carries its own. Matching either one counts as fresh, so a getBill
// that is already newer than last night's catalog isn't fetched again and again.
export function isBillCacheStale(cached, currentHash) {
  if (!currentHash) return false
  return currentHash !== cached?.change_hash
    && currentHash !== cached?.bill_data?.bill?.change_hash
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Why a stored getBill copy should be fetched again, or null:
 *   catalog  the nightly catalog holds a different hash
 *   known    the caller has a newer hash, from a getMasterList it just made
 *   age      no hash to compare (the catalog doesn't poll Congress) and the
 *            copy is over a day old
 * 'known' and 'age' are limited by createRefreshLimiter below.
 */
export function billRefreshReason(cached, { catalogHash = null, knownHash = null, now = Date.now() } = {}) {
  if (isBillCacheStale(cached, catalogHash)) return 'catalog'
  if (knownHash) return isBillCacheStale(cached, knownHash) ? 'known' : null
  if (catalogHash) return null
  return now - Date.parse(cached?.updated_at) > DAY_MS ? 'age' : null
}

// LegiScan allows about 10,000 queries a month, so these refreshes get a fixed
// daily allowance each, whatever the traffic: at most 60 calls in 24 hours.
export const DAILY_OPEN_REFRESHES = 30 // bills someone opened
export const DAILY_SAVED_REFRESHES = 30 // saved bills, in the nightly update job

/**
 * allow(id) → may this bill be fetched again now? At most `max` yeses in any
 * 24 hours and, with `oncePerBill`, one per bill. A yes is spent even if the
 * fetch then fails. In memory: a restart starts the count again.
 * allow.count() → how many were spent in the last 24 hours.
 */
export function createRefreshLimiter({ max, oncePerBill = false, now = Date.now }) {
  let spent = [] // [{ id, at }]
  const count = () => {
    const at = now()
    spent = spent.filter(s => at - s.at < DAY_MS)
    return spent.length
  }
  function allow(id) {
    if (count() >= max) return false
    if (oncePerBill && spent.some(s => s.id === String(id))) return false
    spent.push({ id: String(id), at: now() })
    return true
  }
  allow.count = count
  return allow
}
