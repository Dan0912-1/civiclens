// Puts back state bills that the old nightly catalog sync overwrote with a later
// session's bill of the same number. What is detected, what is written and why:
// the header of scripts/repair-session-overwrites.mjs, the hand-run version.

import {
  isSameSession,
  normalizeLegiScanSession,
  parseLegiScanBillNumber,
  parseSessionString,
  sanitizeLegiScanDate,
} from './billSync.js'
import { legiscanFetch } from './legiscanClient.js'

// Two-year legislatures that begin in even years; the rest begin in odd ones.
const EVEN_YEAR_TERMS = new Set(['NJ', 'VA'])

// State and the year the session began. Special sessions add a suffix.
const LEGISCAN_BILL_URL = /^https?:\/\/(?:www\.)?legiscan\.com\/([a-z]{2})\/bill\/[^/]+\/(\d{4})(?:\/[^/]+)?\/?$/i

/** 'overwritten' | 'possible' | 'unreadable' | 'ok', from stored columns only. */
export function overwriteVerdict(row) {
  const m = String(row.url || '').match(LEGISCAN_BILL_URL)
  if (!m || m[1].toUpperCase() !== row.jurisdiction || row.legiscan_bill_id == null) return 'ok'
  const urlYear = Number(m[2])
  const span = parseSessionString(row.session, row.jurisdiction)
  if (!span) return 'unreadable'
  if (urlYear <= span.end) return 'ok'
  const beginsTerm = (span.end % 2 === 0) === EVEN_YEAR_TERMS.has(row.jurisdiction)
  return span.start === span.end && beginsTerm && urlYear === span.end + 1 ? 'possible' : 'overwritten'
}

// Checks a match before it is written: the old bill's own LegiScan URL has to
// name this row's state and a year its session covers (or the year before, as
// the two sources label some two-year sessions a year apart).
export function urlFitsSession(url, row) {
  const m = String(url || '').match(LEGISCAN_BILL_URL)
  const span = parseSessionString(row.session, row.jurisdiction)
  if (!m || !span || m[1].toUpperCase() !== row.jurisdiction) return false
  return Number(m[2]) >= span.start - 1 && Number(m[2]) <= span.end
}

export const rowLabel = r => `${r.jurisdiction} ${r.bill_type.toUpperCase()} ${r.bill_number} [${r.session}]`

const COLS = 'id, jurisdiction, session, bill_type, bill_number, legiscan_bill_id, title, status, latest_action, latest_action_date, url, change_hash'

/** Every flagged row, by verdict. Reads only. */
export async function findOverwrittenRows(sb, { state } = {}) {
  const found = { overwritten: [], possible: [], unreadable: [] }
  for (let from = 0; ; from += 1000) {
    let q = sb.from('bills').select(COLS)
      .neq('jurisdiction', 'US')
      .not('legiscan_bill_id', 'is', null)
      .ilike('url', '%legiscan.com/%')
    if (state) q = q.eq('jurisdiction', state)
    const { data, error } = await q.order('id').range(from, from + 999)
    if (error) throw new Error(error.message)
    for (const r of data) found[overwriteVerdict(r)]?.push(r)
    if (data.length < 1000) break
  }
  return found
}

/** The `legiscan(op, params)` that planRepairs takes. */
export function createLegiscanCaller(apiKey) {
  return async (op, params) => {
    const qs = new URLSearchParams({ key: apiKey, op, ...params })
    const resp = await legiscanFetch(`https://api.legiscan.com/?${qs}`, { timeoutMs: 30000 })
    if (!resp.ok) throw new Error(`${op}: HTTP ${resp.status}`)
    const json = await resp.json()
    if (json.status !== 'OK') throw new Error(`${op}: ${JSON.stringify(json).slice(0, 200)}`)
    return json
  }
}

/**
 * Look up each row's old bill. Writes nothing. `skipped` counts rows with no
 * clear match; `failedGroups` counts state/session groups worth another try.
 */
export async function planRepairs(sb, overwritten, { legiscan, log = console.log, logError = log }) {
  const groups = new Map()
  for (const r of overwritten) {
    const key = `${r.jurisdiction}|${r.session}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }
  const sessionLists = new Map()
  const masterLists = new Map() // by session_id: one state can store a session under two strings
  const plans = []
  let skipped = 0
  let failedGroups = 0
  for (const rows of groups.values()) {
    const { jurisdiction, session } = rows[0]
    try {
      if (!sessionLists.has(jurisdiction)) {
        // Stored before the call, so a failing state isn't asked again.
        sessionLists.set(jurisdiction, [])
        sessionLists.set(jurisdiction, (await legiscan('getSessionList', { state: jurisdiction })).sessions || [])
      }
      // An empty answer is a failure to retry, not "nothing to match".
      if (!sessionLists.get(jurisdiction).length) throw new Error('getSessionList: no sessions returned')
      const sessions = sessionLists.get(jurisdiction).filter(s => isSameSession(session, s, jurisdiction))
      const named = sessions.filter(s => normalizeLegiScanSession(s, jurisdiction) === session)
      const old = sessions.length === 1 ? sessions[0] : named.length === 1 ? named[0] : null
      if (!old) {
        log(`  skip ${jurisdiction} ${session}: ${sessions.length} LegiScan sessions match (${rows.length} rows)`)
        skipped += rows.length
        continue
      }
      if (!masterLists.has(old.session_id)) {
        const { masterlist = {} } = await legiscan('getMasterList', { id: String(old.session_id) })
        const byNumber = new Map()
        for (const [key, b] of Object.entries(masterlist)) {
          if (key === 'session' || !b?.bill_id) continue
          const { type, number } = parseLegiScanBillNumber(b.number)
          if (!type || !number) continue
          const nat = `${type}-${number}`
          byNumber.set(nat, byNumber.has(nat) ? null : b) // null: ambiguous
        }
        if (!byNumber.size) throw new Error(`getMasterList: no bills returned for "${old.session_name}"`)
        masterLists.set(old.session_id, byNumber)
      }
      const byNumber = masterLists.get(old.session_id)
      for (const r of rows) {
        const b = byNumber.get(`${r.bill_type}-${r.bill_number}`)
        if (!b?.title || Number(b.bill_id) === Number(r.legiscan_bill_id) || !urlFitsSession(b.url, r)) {
          log(`  skip ${rowLabel(r)}: no single clear match in LegiScan's "${old.session_name}"`)
          skipped++
          continue
        }
        // Another row may already be this old bill (the two sources each had
        // one). legiscan_bill_id is unique, so that row keeps the id.
        const { data: holder, error } = await sb.from('bills').select('id').eq('legiscan_bill_id', b.bill_id).maybeSingle()
        if (error) throw new Error(error.message)
        plans.push({
          before: r,
          after: {
            legiscan_bill_id: holder ? null : b.bill_id,
            title: b.title,
            status: b.status != null ? String(b.status) : null,
            latest_action: b.last_action || null,
            latest_action_date: sanitizeLegiScanDate(b.last_action_date),
            url: b.url || null,
            change_hash: b.change_hash || null,
            full_text: null,
            text_word_count: 0,
            text_version: null,
            structured_excerpt: null,
            section_topic_scores: null,
            text_fetch_attempts: 0,
            synced_at: null,
          },
        })
      }
    } catch (err) {
      failedGroups++
      logError(`  skip ${jurisdiction} ${session}: ${err.message}`)
    }
  }
  return { plans, skipped, failedGroups }
}

// Ids only: in production the log is the before/after record.
const idLine = ({ before, after }) =>
  `  restored ${before.id} ${rowLabel(before)}: LegiScan id ${before.legiscan_bill_id} -> ${after.legiscan_bill_id ?? 'none (another row holds it)'}`

export async function applyRepairs(sb, plans, { log = console.log, logError = log, restoredLine = idLine } = {}) {
  let written = 0
  let changedSinceRead = 0
  let errors = 0
  for (const plan of plans) {
    const { before, after } = plan
    // The id check makes this a no-op if the row changed since it was read.
    const { data, error } = await sb.from('bills').update(after)
      .eq('id', before.id)
      .eq('legiscan_bill_id', before.legiscan_bill_id)
      .select('id')
    if (error) {
      errors++
      logError(`  ${rowLabel(before)}: ${error.message}`)
    } else if (!data.length) {
      changedSinceRead++
      log(`  ${rowLabel(before)}: changed since it was read, left alone`)
    } else {
      written++
      log(restoredLine(plan))
    }
  }
  return { written, changedSinceRead, errors }
}

const MAX_RUNS = 3

/** `priorRuns`: this job's earlier job_runs rows. Gives up after MAX_RUNS of any status. */
export function shouldRunRepair(priorRuns) {
  return priorRuns.length < MAX_RUNS && !priorRuns.some(r => r.stats?.done === true)
}

/** The whole repair, unattended. Repaired rows are no longer found, so a rerun resumes. */
export async function runSessionRepair(sb, { apiKey, log = console.log }) {
  const { overwritten, possible, unreadable } = await findOverwrittenRows(sb)
  log(`[session-repair] ${overwritten.length} overwritten rows found`)
  const { plans, skipped, failedGroups } = await planRepairs(sb, overwritten, { legiscan: createLegiscanCaller(apiKey), log })
  const { written, changedSinceRead, errors } = await applyRepairs(sb, plans, { log })
  const stats = {
    found: overwritten.length,
    possible: possible.length,
    unreadable: unreadable.length,
    planned: plans.length,
    restored: written,
    // Polled by tonight's catalog sync, which puts the newer bills back under
    // their own session.
    states: [...new Set(plans.map(p => p.before.jurisdiction))].sort(),
    skippedNoMatch: skipped,
    changedSinceRead,
    failedGroups,
    writeErrors: errors,
    done: failedGroups === 0 && errors === 0,
  }
  log(`[session-repair] finished: ${JSON.stringify(stats)}`)
  return stats
}
