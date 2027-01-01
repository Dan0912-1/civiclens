import { slugifySession } from './billUrl.js'

// Canonical bill-id generator, used by the app and by api/server.js. Historically BillDetail, Results, Search,
// BillCard, AssignBillModal, etc. each had their own template literal, and
// they disagreed on case (`hr123-119` vs `HR123-119`), which let the same
// bill bookmark itself twice and split interaction history into two buckets.
// Everything now goes through this one helper.

/**
 * Build the canonical bill id from a bill-shaped object.
 * - LegiScan-backed bills: `ls-<legiscan_bill_id>`
 * - State bills without a LegiScan id:
 *   `<state>-<session slug>-<type><number>-0`  (e.g. `ct-2026-hb5001-0`),
 *   lowercase, same parts as billIdentityKey in api/stateBills.js
 * - Everything else: `<type-lower><number>-<congress>`  (e.g. `hr123-119`)
 *
 * Accepts both Congress.gov shape (type/number) and bills-table shape
 * (bill_type/bill_number) because the caller doesn't always know which
 * API surface produced the object.
 */
export function makeBillId(bill) {
  const state = bill && !bill.legiscan_bill_id ? billStateCode(bill) : ''
  if (!state) return legacyBillId(bill)
  const type = String(bill.type ?? bill.bill_type ?? '').toLowerCase().replace(/\./g, '')
  const number = bill.number ?? bill.bill_number ?? ''
  return `${state}-${slugifySession(bill.session) || 'any'}-${type}${number}-0`
}

// 'ct' for a state bill, '' for a federal one or when the state isn't known
// (stored assignments say jurisdiction 'Federal').
function billStateCode(bill) {
  if (Number(bill.congress) > 0) return ''
  const code = String(bill.state || bill.jurisdiction || '').toLowerCase()
  return /^[a-z]{2}$/.test(code) && code !== 'us' ? code : ''
}

/**
 * The id makeBillId gave before state bills carried their state and session:
 * CT HB 5001 and VA HB 5001 were both `hb5001-0`. Bookmarks and classroom
 * assignments saved under it still exist, and older app builds still use it.
 */
export function legacyBillId(bill) {
  if (!bill) return ''
  if (bill.legiscan_bill_id) return `ls-${bill.legiscan_bill_id}`
  const type = bill.type ?? bill.bill_type ?? ''
  const number = bill.number ?? bill.bill_number ?? ''
  const congress = bill.congress ?? bill.session ?? ''
  return `${String(type).toLowerCase()}${number}-${congress}`
}

/**
 * Variant for callers that only have loose route params (string `type`,
 * string `number`, string `congress`). Keeps callers from having to
 * build a fake bill just to call makeBillId.
 */
export function makeCongressBillId(type, number, congress) {
  return `${String(type || '').toLowerCase()}${number}-${congress}`
}

/**
 * Case-insensitive equality for bill ids. Used when comparing an id we
 * just built (lowercase) against rows already stored in the database
 * from legacy uppercase code paths.
 */
export function sameBillId(a, b) {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase()
}

/**
 * Is this saved row (a bookmark or a classroom assignment) the given bill?
 * Either it has the bill's id, or it has the legacy id and its stored copy of
 * the bill names no other state or session.
 */
export function isSavedBill(row, bill) {
  if (!row || !bill) return false
  if (sameBillId(row.bill_id, makeBillId(bill))) return true
  if (!sameBillId(row.bill_id, legacyBillId(bill))) return false
  const saved = row.bill_data?.bill || row.bill_data || {}
  const agree = (a, b) => !a || !b || a === b
  return agree(billStateCode(saved), billStateCode(bill))
    && agree(slugifySession(saved.session), slugifySession(bill.session))
}

/** The ids a bill is saved under: more than one if an older app build saved it too. */
export function savedBillIds(rows, bill) {
  return rows.filter(row => isSavedBill(row, bill)).map(row => row.bill_id)
}

// Every id a student's interactions with this bill may be stored under,
// lowercase: the one cards record, the legacy one, and the
// <type><number>-<congress> one the bill page recorded for LegiScan bills.
function interactionIds(bill) {
  const ids = [makeBillId(bill), legacyBillId(bill)]
  const type = bill.type ?? bill.bill_type
  const number = bill.number ?? bill.bill_number
  if (bill.legiscan_bill_id && type && number != null && bill.congress != null) {
    ids.push(makeCongressBillId(type, number, bill.congress))
  }
  return [...new Set(ids.map(id => id.toLowerCase()))]
}

/** A student's interactions with this bill. `byId` is keyed by lowercase id. */
export function billInteractions(byId, bill) {
  return interactionIds(bill).flatMap(id => byId.get(id) || [])
}

/**
 * Is this bill in the set of popular (lowercase) ids? An old state id such as
 * `hb5001-0` is every state's HB 5001, so it doesn't count here.
 */
export function isPopularBill(popularIds, bill) {
  return interactionIds(bill).some(id => !/^[a-z]+\d+-0$/.test(id) && popularIds.has(id))
}

// True when no other bill in the list shares this bill's legacy id.
function legacyIdIsUnique(bill, bills) {
  const id = legacyBillId(bill)
  return bills.filter(b => legacyBillId(b) === id).length === 1
}

/**
 * A batch response's entry for a bill. During a deploy the server can still be
 * the version that keys by legacy id.
 */
export function batchEntry(byId, bill, bills) {
  return byId?.[makeBillId(bill)]
    ?? (legacyIdIsUnique(bill, bills) ? byId?.[legacyBillId(bill)] : undefined)
}

/**
 * Add each entry under its bill's legacy id too, which is where older app
 * builds look. Left out when two bills in the batch share that id: no summary
 * is better than the other bill's.
 */
export function withLegacyBillIds(byId, bills) {
  const out = { ...byId }
  for (const bill of bills) {
    const entry = byId[makeBillId(bill)]
    if (entry !== undefined && legacyIdIsUnique(bill, bills)) out[legacyBillId(bill)] = entry
  }
  return out
}

// Fields the server attaches to /api/legislation results for its own
// internal use (state-bill full text + CRS summary). They can each be tens
// of KB; a batch of state bills that includes them blows past the server's
// 2 MB body limit and 413s. The server already re-fetches text from its DB
// when the field is absent, so stripping here is safe.
const SERVER_INTERNAL_BILL_FIELDS = [
  '_localText',
  '_localCrsSummary',
  '_localTextWordCount',
  '_localTextVersion',
]

/**
 * Strip large server-internal fields from a bill before posting it back
 * to /api/personalize-batch. Use for any client → server round-trip that
 * sends bills the server already has indexed.
 */
export function stripBillForPersonalize(bill) {
  if (!bill || typeof bill !== 'object') return bill
  const out = { ...bill }
  for (const k of SERVER_INTERNAL_BILL_FIELDS) delete out[k]
  return out
}
