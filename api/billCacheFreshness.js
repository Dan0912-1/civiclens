// Is the stored LegiScan getBill response older than the bill's current state?
// `currentHash` is bills.change_hash, which the nightly catalog sync keeps from
// getMasterList. No hash there means we can't tell, so the copy stands.
//
// A refetch records the hash it was made for in bill_cache.change_hash, and the
// response carries its own. Matching either one counts as fresh, so a getBill
// that is already newer than last night's catalog isn't fetched again and again.
export function isBillCacheStale(cached, currentHash) {
  if (!currentHash) return false
  return currentHash !== cached?.change_hash
    && currentHash !== cached?.bill_data?.bill?.change_hash
}
