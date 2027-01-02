// LegiScan names a two-year session as two years run together ("20252026").
// Shown to a reader it becomes "2025–2026". Display only: URL slugs keep the
// stored string (slugifySession).
export function formatSessionYears(session) {
  // The character before the run is captured and put back instead of checked
  // with a lookbehind: Safari before 16.4 throws on one, and that took the
  // whole bill page down with it.
  return String(session ?? '').replace(/(^|\D)((?:19|20)\d{2})(\d{4})(?!\d)/g,
    (run, before, first, second) => (Number(second) === Number(first) + 1 ? `${before}${first}–${second}` : run))
}

// Some states number their legislatures, so the stored session is a bare code
// ("891", "114") that tells a reader nothing. Returns '' for those.
export function readableSession(session) {
  const label = formatSessionYears(session).trim()
  return /(?:19|20)\d{2}|regular|special|session|assembly|legislature|general court/i.test(label) ? label : ''
}
