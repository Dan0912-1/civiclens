// Federal bill labels as the browse API writes them (api/billBrowse.js
// FEDERAL_TYPE_LABELS), so a Home card and a topic-page card read the same:
// "H.R. 11165", "S.Res. 12".
const FEDERAL_TYPE_LABELS = {
  hr: 'H.R.', s: 'S.',
  hjres: 'H.J.Res.', sjres: 'S.J.Res.',
  hconres: 'H.Con.Res.', sconres: 'S.Con.Res.',
  hres: 'H.Res.', sres: 'S.Res.',
}

export function federalBillLabel(type, number) {
  const t = String(type ?? '').toLowerCase()
  const n = String(number ?? '').trim()
  if (!t || !n) return n
  return `${FEDERAL_TYPE_LABELS[t] || t.toUpperCase()} ${n}`
}
