// What an explanation is told about a bill, and who may share the result.
// Pure functions; api/server.js does the reads and the AI call.
//
// A cached explanation is read by everyone with the same key, so the title,
// action and number in its prompt must come from our own row (or LegiScan's
// record), never from the request that happened to generate it.

import crypto from 'node:crypto'

const KNOWN_STAGES = new Set(['introduced', 'in_committee', 'floor_vote', 'passed_one', 'passed_both', 'enrolled', 'enacted', 'signed', 'vetoed', 'failed', 'dead', 'passed'])
const CHAMBER_RE = /^(?:House|Senate|Assembly|Legislature|Council)(?: of (?:Representatives|Delegates))?$/i

const safeStr = v => (typeof v === 'string' ? v.slice(0, 500) : '')
const safeNum = v => (Number.isFinite(+v) ? +v : 0)
// No spaces, so a type can't be a sentence: this goes into the prompt as is.
const safeType = v => String(v ?? '').replace(/[^a-z0-9.]/gi, '').slice(0, 12)
const sameType = (a, b) => safeType(a).replace(/\./g, '').toLowerCase() === safeType(b).replace(/\./g, '').toLowerCase()

/** The facts about a bill from its bills row, or null when there's no usable row. */
export function storedBillMeta(row) {
  if (!row?.title) return null
  const meta = {
    title: row.title,
    latestAction: row.latest_action || '',
    latestActionDate: row.latest_action_date ? String(row.latest_action_date).slice(0, 10) : '',
  }
  if (row.legiscan_bill_id) meta.legiscanBillId = row.legiscan_bill_id
  if (row.origin_chamber) meta.originChamber = row.origin_chamber
  if (row.bill_type) meta.type = row.bill_type
  if (row.bill_number != null) meta.number = row.bill_number
  if (row.jurisdiction) meta.state = row.jurisdiction
  const congress = parseInt(String(row.congress_bill_id || ''), 10)
  if (congress > 0) meta.congress = congress
  return meta
}

/**
 * The bill as the prompt sees it. With `meta`, its title and action are used
 * even when blank, so a request can't fill the gap. Without it, the request's
 * own copy is all there is, and the result must not be shared
 * (explanationIsShareable).
 */
export function buildTrustedBill(reqBill, meta) {
  const type = safeType(reqBill.type)
  const chamber = safeStr(reqBill.originChamber)
  return {
    // The request's spelling ("H.R.") when it names the same type.
    type: meta?.type && !sameType(type, meta.type) ? safeType(meta.type).toUpperCase() : type,
    number: safeNum(meta?.number ?? reqBill.number),
    congress: safeNum(meta?.congress ?? reqBill.congress),
    state: safeStr(meta?.state || reqBill.state),
    isStateBill: meta?.state ? meta.state !== 'US' : !!reqBill.isStateBill,
    originChamber: safeStr(meta?.originChamber) || (CHAMBER_RE.test(chamber) ? chamber : ''),
    title: safeStr(meta?.title || reqBill.title),
    latestAction: safeStr(meta ? meta.latestAction : reqBill.latestAction),
    latestActionDate: safeStr(meta ? meta.latestActionDate : reqBill.latestActionDate),
    // The stage our own bill APIs attached (rowStage: the DB's status_stage).
    // A latest action alone can miss it: CT's "Public Act 26-45" reads as
    // introduced, and the prompt then wrote a signed law conditionally
    // ("If the bill becomes law...", QA HB 5323). Same trust as the cache
    // key's status bucket, and only known stage names get through.
    statusStage: KNOWN_STAGES.has(reqBill.statusStage) ? reqBill.statusStage : '',
    legiscan_bill_id: meta?.legiscanBillId || reqBill.legiscan_bill_id,
  }
}

/**
 * Whether an explanation may go in the cache other readers are served from:
 * only when the bill's facts came from a stored record, and that record is
 * the bill the cache key names.
 */
export function explanationIsShareable(reqBill, meta) {
  if (!meta?.title) return false
  return !reqBill.legiscan_bill_id || String(meta.legiscanBillId || '') === String(reqBill.legiscan_bill_id)
}

/**
 * Whether an explanation was written without the bill's text only because a
 * read failed. It's kept a few minutes, not 30 days: the cache key may not
 * change when the source answers again. A bill that simply has no text is
 * cached as usual, so it doesn't cost an AI call every few minutes.
 */
export function explanationIsProvisional(billData, blocks) {
  if (!billData?.lookupFailed || blocks.crs) return false
  return !blocks.text || billData.version === 'description only'
}

/**
 * The key for an explanation written from the request's own copy of the bill:
 * it carries a hash of that copy, so only a request saying exactly the same
 * things can be answered from it.
 */
export function unsharedExplanationKey(cacheKey, reqBill) {
  const said = { ...buildTrustedBill(reqBill, null), session: safeStr(reqBill.session) }
  return `${cacheKey}-req${crypto.createHash('sha256').update(JSON.stringify(said)).digest('hex').slice(0, 24)}`
}

/**
 * What to join simultaneous requests on. A stored bill (text tag other than
 * '0') is joined by the bill named; otherwise by everything the request said.
 */
export function explanationDedupKey(cacheKey, textTag, reqBill) {
  if (!textTag || textTag === '0') return unsharedExplanationKey(cacheKey, reqBill)
  const t = buildTrustedBill(reqBill, null)
  return `${cacheKey}-${t.isStateBill ? t.state.toUpperCase() : t.congress}-${t.type.replace(/\./g, '').toLowerCase()}${t.number}`
}
