// LegiScan names a two-year session as two years run together ("20252026").
// Shown to a reader it becomes "2025–2026". Display only: URL slugs keep the
// stored string (slugifySession).
export function formatSessionYears(session) {
  return String(session ?? '').replace(/(?<!\d)((?:19|20)\d{2})(\d{4})(?!\d)/g,
    (run, first, second) => (Number(second) === Number(first) + 1 ? `${first}–${second}` : run))
}
