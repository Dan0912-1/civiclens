// Status notifications for saved federal bills that came from Congress.gov and
// so have no LegiScan id. The daily sync keeps their latest action in `bills`;
// this compares it with what each bookmark last saw. Used by checkBillUpdates
// in server.js, which covers LegiScan-backed bookmarks itself and sends the
// email and push for both. No outside API calls here.

import { deriveStage, isEnactedAction, normalizeStatus, STAGE_RANK } from './billStatus.js'
import { amendedStage, endedCongressStatus } from '../src/lib/billStage.js'

// An action older than this is recorded but not announced.
export const NOTIFY_MAX_AGE_DAYS = 7

const MS_PER_DAY = 86400000
const FEDERAL_BILL_TYPES = new Set(['hr', 's', 'hjres', 'sjres', 'hconres', 'sconres', 'hres', 'sres'])
const ROW_COLUMNS = 'congress_bill_id, title, status_stage, latest_action, latest_action_date, origin_chamber, text_version'
const ROWS_PER_QUERY = 200
const BOOKMARKS_PER_UPDATE = 100

// Compare action text without whitespace, trailing punctuation or casing, so a
// cosmetic re-import isn't a change.
export function normalizeActionText(s) {
  return String(s || '').replace(/\s+/g, ' ').replace(/[.,;]+$/g, '').trim().toLowerCase()
}

// LegiScan's getBill carries no last_action or status_desc (those are
// getMasterList and search fields): the latest action is the last entry of
// `history`. Reading the missing fields gave '' every time, so the saved-bill
// check never saw a change. History is oldest first.
export function legiscanLatestAction(b) {
  const last = Array.isArray(b?.history) ? b.history.filter(h => h?.action).at(-1) : null
  return {
    text: b?.last_action || last?.action || b?.status_desc || '',
    date: b?.last_action_date || last?.date || b?.status_date || '',
  }
}

/**
 * Has this user asked for status emails? Only an explicit yes counts: the
 * toggle on the Saved page is off until they turn it on, so a missing profile
 * or a missing value is a no.
 */
export function optedInToEmail(profile) {
  return profile?.email_notifications === true
}

/** Same rule for push: a registered device token is not a yes. */
export function optedInToPush(profile) {
  return profile?.push_notifications === true
}

function savedBill(bookmark) {
  return bookmark?.bill_data?.bill || bookmark?.bill_data || {}
}

function hasLegiscanId(bookmark) {
  return Boolean(savedBill(bookmark).legiscan_bill_id) || /^ls-/i.test(String(bookmark?.bill_id || ''))
}

function federalRef(type, number, congress) {
  const t = String(type ?? '').toLowerCase().replace(/[^a-z]/g, '')
  const n = Number(number)
  const c = Number(congress)
  if (!FEDERAL_BILL_TYPES.has(t) || !Number.isInteger(n) || n <= 0 || !Number.isInteger(c) || c <= 0) return null
  return { type: t, number: n, congress: c, congressBillId: `${c}-${t}-${n}` }
}

/**
 * The federal bill a bookmark without a LegiScan id points at, from its
 * `hr1-119` id (makeBillId), or null. Null too when the stored copy of the bill
 * says it is a state bill or a different bill.
 */
export function federalBookmarkRef(bookmark) {
  if (!bookmark || hasLegiscanId(bookmark)) return null
  const m = /^([a-z]+)(\d+)-(\d+)$/i.exec(String(bookmark.bill_id || '').trim())
  const ref = m && federalRef(m[1], m[2], m[3])
  if (!ref) return null

  const bill = savedBill(bookmark)
  if (bill.isStateBill) return null
  const state = String(bill.state || '').toLowerCase()
  if (/^[a-z]{2}$/.test(state) && state !== 'us' && !(Number(bill.congress) > 0)) return null
  const type = bill.type ?? bill.bill_type
  const number = bill.number ?? bill.bill_number
  if (type && String(type).toLowerCase().replace(/[^a-z]/g, '') !== ref.type) return null
  if (number && Number(number) !== ref.number) return null
  if (bill.congress && Number(bill.congress) !== ref.congress) return null
  return ref
}

// Only a date in the last week counts: a missing or future one doesn't.
export function isRecentAction(actionDate, now = Date.now()) {
  const day = Date.parse(`${String(actionDate || '').slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(day)) return false
  const age = Math.floor(now / MS_PER_DAY) - Math.floor(day / MS_PER_DAY)
  return age >= 0 && age <= NOTIFY_MAX_AGE_DAYS
}

const MILESTONES = { passed_one: 'Passed one chamber', passed_both: 'Passed both chambers', enacted: 'Signed into Law' }
// Votes about a bill that aren't votes on it ("Rule H. Res. 5 passed House.",
// "Motion to proceed to consideration of measure agreed to in Senate.").
const PROCEDURAL_RE = /^\s*(?:rule|motion)\b|\bcloture\b|\bmotion\s+to\s+proceed\b/i

// The email and push say "HR 1 advanced to <milestone>", so name one only when
// this action is the one that got the bill there. Otherwise '' ("has a new
// status update").
function milestoneFor(ref, row, oldAction, now) {
  const origin = row.origin_chamber || ref.type
  const reached = normalizeStatus('', row.latest_action, origin)
  if (!MILESTONES[reached] || PROCEDURAL_RE.test(row.latest_action)) return ''
  if (reached === 'enacted') return MILESTONES.enacted
  const before = normalizeStatus('', oldAction, origin)
  if (!(STAGE_RANK[before] < STAGE_RANK[reached]) || row.status_stage !== reached) return ''
  if (reached === 'passed_both' && amendedStage(row.text_version, row.latest_action)) return ''
  // Nothing but a signature is progress once the Congress is over.
  const over = endedCongressStatus({ congress: ref.congress, type: 'hr', stage: 'introduced' }, now)
  return over ? '' : MILESTONES[reached]
}

// "Passed Senate Education Committee" is a committee vote, not a chamber's.
const COMMITTEE_PASS_RE = /\bpassed\s+(?:out\s+of\s+)?(?:[\w&]+\s+){0,4}?committee\b/i

/**
 * milestoneFor's rule for a LegiScan-backed bookmark: name a milestone only
 * when the new action is the one that got the bill there. `stage` is the bill's
 * stage from LegiScan, which has to agree for a passage.
 */
export function legiscanMilestone({ oldAction, newAction, stage, originChamber } = {}) {
  const action = String(newAction || '')
  const reached = normalizeStatus('', action, originChamber)
  if (!MILESTONES[reached] || PROCEDURAL_RE.test(action) || COMMITTEE_PASS_RE.test(action)) return ''
  if (reached === 'enacted') return isEnactedAction(oldAction) ? '' : MILESTONES.enacted
  const before = normalizeStatus('', oldAction, originChamber)
  return STAGE_RANK[before] < STAGE_RANK[reached] && stage === reached ? MILESTONES[reached] : ''
}

/**
 * What to do for one bookmark given its `bills` row:
 *   skip    not ours (LegiScan-backed, unresolvable) or nothing to compare
 *   none    nothing changed
 *   seed    store the row's action as the baseline, tell nobody
 *   notify  store it and announce `change`
 */
export function decideBookmarkUpdate(bookmark, row, now = Date.now()) {
  const ref = federalBookmarkRef(bookmark)
  if (!ref) return { action: 'skip', reason: 'not_federal' }
  const newAction = String(row?.latest_action || '').trim()
  if (!newAction || row.congress_bill_id !== ref.congressBillId) return { action: 'skip', reason: 'no_row' }

  // A change_hash means the baseline came from LegiScan, which words the same
  // action differently. This path never stores one.
  const oldAction = bookmark.last_known_action
  if (!oldAction || bookmark.change_hash) return { action: 'seed', reason: 'first_sight', newAction }
  if (normalizeActionText(oldAction) === normalizeActionText(newAction)) return { action: 'none', reason: 'unchanged' }
  if (!isRecentAction(row.latest_action_date, Number(now))) return { action: 'seed', reason: 'old_action', newAction }
  // "Signed by President." then "Became Public Law No: 119-9." is one event.
  if (isEnactedAction(oldAction) && isEnactedAction(newAction)) return { action: 'seed', reason: 'already_law', newAction }

  const ended = endedCongressStatus({
    congress: ref.congress,
    type: ref.type,
    stage: deriveStage({ storedStage: row.status_stage, lastAction: newAction, originChamber: row.origin_chamber || ref.type }),
    textVersion: row.text_version,
    latestAction: newAction,
  }, now)
  if (ended?.dead) return { action: 'seed', reason: 'dead', newAction }

  return {
    action: 'notify',
    reason: 'changed',
    newAction,
    change: {
      type: ref.type.toUpperCase(),
      number: ref.number,
      congress: ref.congress,
      title: row.title || savedBill(bookmark).title || 'Unknown bill',
      oldAction,
      newAction,
      milestone: milestoneFor(ref, row, oldAction, Number(now)),
    },
  }
}

/**
 * Check every Congress.gov-only federal bookmark and store the new baselines.
 * Returns { changes: [{ userId, change }], stats }. A change is returned only
 * once its baseline is confirmed stored, so a failed write means a later
 * notification, never a repeated one.
 */
export async function checkFederalBookmarks(supabase, bookmarks, now = Date.now()) {
  const stats = { checked: 0, seeded: 0, notified: 0, failed: 0 }
  const changes = []

  const refs = new Map() // bookmark → federal ref
  const coveredByLegiscan = new Set() // `user|bill` the LegiScan path reports already
  for (const bm of bookmarks) {
    const ref = federalBookmarkRef(bm)
    if (ref) refs.set(bm, ref)
    else if (hasLegiscanId(bm) && bm.last_known_action) {
      const bill = savedBill(bm)
      const other = bill.isStateBill ? null : federalRef(bill.type, bill.number, bill.congress)
      if (other) coveredByLegiscan.add(`${bm.user_id}|${other.congressBillId}`)
    }
  }

  const rows = new Map() // congress_bill_id → bills row
  const ids = [...new Set([...refs.values()].map(r => r.congressBillId))]
  for (let i = 0; i < ids.length; i += ROWS_PER_QUERY) {
    const { data, error } = await supabase
      .from('bills')
      .select(ROW_COLUMNS)
      .eq('jurisdiction', 'US')
      .in('congress_bill_id', ids.slice(i, i + ROWS_PER_QUERY))
    if (error) console.error('[cron] Federal bill lookup failed:', error.message)
    for (const row of data || []) rows.set(row.congress_bill_id, row)
  }

  // Bookmarks making the same move (bill, old text, new text) share one write.
  const writes = new Map()
  for (const [bm, ref] of refs) {
    const row = rows.get(ref.congressBillId)
    if (!row) continue
    stats.checked++
    const decision = decideBookmarkUpdate(bm, row, now)
    if (decision.action !== 'seed' && decision.action !== 'notify') continue
    const key = JSON.stringify([ref.congressBillId, bm.last_known_action ?? null])
    if (!writes.has(key)) writes.set(key, { oldAction: bm.last_known_action ?? null, newAction: decision.newAction, items: [] })
    writes.get(key).items.push({ bm, ref, decision })
  }

  const announced = new Set() // `user|bill`: one bill can be saved under two spellings of its id
  for (const { oldAction, newAction, items } of writes.values()) {
    for (let i = 0; i < items.length; i += BOOKMARKS_PER_UPDATE) {
      const batch = items.slice(i, i + BOOKMARKS_PER_UPDATE)
      // Only rows still holding the baseline we compared with: an overlapping
      // run, or a bookmark removed since, gets nothing back and sends nothing.
      let query = supabase
        .from('bookmarks')
        .update({ last_known_action: newAction, change_hash: null })
        .in('id', batch.map(x => x.bm.id))
      query = oldAction === null ? query.is('last_known_action', null) : query.eq('last_known_action', oldAction)
      const { data, error } = await query.select('id')
      if (error) {
        stats.failed += batch.length
        console.error('[cron] Federal bookmark update failed:', error.message)
        continue
      }
      const stored = new Set((data || []).map(r => r.id))
      for (const { bm, ref, decision } of batch) {
        if (!stored.has(bm.id)) continue
        const key = `${bm.user_id}|${ref.congressBillId}`
        if (decision.action !== 'notify' || announced.has(key) || coveredByLegiscan.has(key)) {
          stats.seeded++
          continue
        }
        announced.add(key)
        stats.notified++
        changes.push({ userId: bm.user_id, change: decision.change })
      }
    }
  }
  return { changes, stats }
}
