// Helpers for exact bill-number searches. Keyword search is intentionally
// fuzzy; a query that names a bill identity is not. Keeping the type and
// number together prevents `S 5225` from silently returning `HB 5225`.

import { deriveStage } from './billStatus.js'
import { slugifySession } from './stateBills.js'

const FEDERAL_TYPES = {
  HR: 'hr', HB: 'hr',
  S: 's', SB: 's',
  HRES: 'hres', SRES: 'sres',
  HJRES: 'hjres', HJR: 'hjres',
  SJRES: 'sjres', SJR: 'sjres',
  HCONRES: 'hconres', HCR: 'hconres',
  SCONRES: 'sconres', SCR: 'sconres',
}

const STATE_TYPES = {
  HR: 'hb', HB: 'hb',
  S: 'sb', SB: 'sb',
  HRES: 'hr', SRES: 'sr',
  HJRES: 'hjr', HJR: 'hjr',
  SJRES: 'sjr', SJR: 'sjr',
  HCONRES: 'hcr', HCR: 'hcr',
  SCONRES: 'scr', SCR: 'scr',
}

const CHAMBER_TERMS = {
  HR: 'house bill', HB: 'house bill',
  S: 'senate bill', SB: 'senate bill',
  HRES: 'house resolution', SRES: 'senate resolution',
  HJR: 'house joint resolution', HJRES: 'house joint resolution',
  SJR: 'senate joint resolution', SJRES: 'senate joint resolution',
  HCR: 'house concurrent resolution', HCONRES: 'house concurrent resolution',
  SCR: 'senate concurrent resolution', SCONRES: 'senate concurrent resolution',
}

function normalizeType(type) {
  return String(type || '').toLowerCase().replace(/[.\s-]/g, '')
}

export function parseBillNumberQuery(query, jurisdiction = 'US') {
  const normalized = String(query || '')
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
  const match = normalized.match(
    /^(HR|S|HB|SB|HRES|SRES|HJRES|SJRES|HCONRES|SCONRES|HJR|SJR|HCR|SCR)\s*(\d+)$/
  )
  if (!match) return null

  const prefix = match[1]
  const number = Number.parseInt(match[2], 10)
  const type = (jurisdiction === 'US' ? FEDERAL_TYPES : STATE_TYPES)[prefix]
  if (!type || !Number.isFinite(number)) return null

  return {
    prefix,
    type,
    number,
    searchQuery: `${CHAMBER_TERMS[prefix] || prefix.toLowerCase()} ${number}`,
  }
}

export function exactBillMatches(bills, query) {
  if (!query) return bills
  return (bills || []).filter(bill =>
    Number(bill?.number) === query.number
    && normalizeType(bill?.type) === query.type
  )
}

/**
 * Give state search hits the session our bills table stored for them, so a
 * result links straight to its canonical /states/<st>/<session>/<type>/<n>
 * page (src/lib/billUrl.js billHref) instead of the legacy
 * /bill/0/<type>/<n>?legiscan_id= URL that only redirects there (QA,
 * CT HB 5323). LegiScan's search hits carry no session. A row only counts
 * when its LegiScan id, state, type and number all match the hit; a hit we
 * don't store keeps the legacy URL, the only one that resolves for it.
 */
export function attachStateSessions(bills, rows) {
  const byId = new Map()
  for (const r of rows || []) if (r?.legiscan_bill_id != null && r.session) byId.set(String(r.legiscan_bill_id), r)
  return (bills || []).map(b => {
    if (!b?.isStateBill || b.session || b.legiscan_bill_id == null) return b
    const row = byId.get(String(b.legiscan_bill_id))
    if (!row) return b
    const same = String(row.jurisdiction || '').toUpperCase() === String(b.state || '').toUpperCase()
      && String(row.bill_type || '').toLowerCase() === String(b.type || '').toLowerCase()
      && String(row.bill_number) === String(b.number)
    return same ? { ...b, session: row.session } : b
  })
}

/**
 * The bills a page of LegiScan hits comes down to. A bill-number query keeps
 * only that exact bill and is never companion-deduped: dedupe keeps whichever
 * near-identical title comes first, so it could drop the very bill the student
 * typed. `dedupe` is the server's companion dedupe.
 */
export function narrowSearchHits(bills, billNumberQuery, dedupe) {
  return billNumberQuery ? exactBillMatches(bills, billNumberQuery) : dedupe(bills)
}

const LEGISCAN_SEARCH_PAGE_SIZE = 50
export const MAX_SEARCH_PAGE = 20 // /api/search clamps ?page= to this

/** Is there another LegiScan results page worth spending a query on? */
export function searchHasMore(page, totalResults) {
  return page < MAX_SEARCH_PAGE && page * LEGISCAN_SEARCH_PAGE_SIZE < Number(totalResults || 0)
}

/**
 * bill_type values a parsed bill number may be stored under. Some legislatures
 * (NY, NJ, MA, NC) number bills "S 12" / "H 12", stored as 's' / 'h', while
 * parseBillNumberQuery always answers 'sb' / 'hb' for a state.
 */
export function storedBillTypes(type, jurisdiction) {
  if (jurisdiction === 'US') return [type]
  return { hb: ['hb', 'h'], sb: ['sb', 's'] }[type] || [type]
}

/**
 * Shape a `bills` row like a LegiScan search hit (server.js
 * transformLegiScanBill / transformLegiScanStateBill), so a card links, labels
 * and bookmarks the same way whichever source found it. Null when the row
 * can't produce a working link.
 */
export function billRowToSearchCard(row, searchTerm = '') {
  if (!row) return null
  const isState = row.jurisdiction !== 'US'
  const type = String(row.bill_type || '').toLowerCase()
  // A federal row's own Congress ("119-hr-1" / session "119"), never today's:
  // H.R. 1 is a different bill in every Congress.
  const congress = isState
    ? 0
    : parseInt(row.congress_bill_id, 10) || parseInt(row.session, 10) || 0
  const linkable = isState ? (slugifySession(row.session) || row.legiscan_bill_id) : congress
  if (!type || row.bill_number == null || !linkable) return null

  // LegiScan-sourced rows have no origin_chamber; the type prefix gives it.
  const originChamber = row.origin_chamber || (type.startsWith('s') ? 'Senate' : 'House')
  return {
    congress,
    type,
    number: Number(row.bill_number),
    title: row.title || '',
    originChamber,
    latestAction: row.latest_action || 'No recent action',
    latestActionDate: row.latest_action_date || '',
    url: row.url || '',
    updateDate: row.latest_action_date || '',
    searchTerm,
    legiscan_bill_id: row.legiscan_bill_id || null,
    state: row.jurisdiction,
    session: row.session || null,
    ...(isState ? { isStateBill: true } : {}),
    statusStage: deriveStage({ storedStage: row.status_stage, lastAction: row.latest_action, originChamber }),
    textVersion: row.text_version || null,
  }
}
