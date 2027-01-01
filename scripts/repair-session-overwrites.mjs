#!/usr/bin/env node
// Repairs state bills that the nightly LegiScan catalog sync overwrote with a
// later session's bill of the same number (e.g. California's 2027-2028 AB 1
// written over a 2025-2026 AB 1).
//
//   node --env-file=.env scripts/repair-session-overwrites.mjs                          # dry run
//   node --env-file=.env scripts/repair-session-overwrites.mjs --state CA --limit 10    # dry run, one state
//   node --env-file=.env scripts/repair-session-overwrites.mjs --state CA --limit 10 --apply
//
// DRY RUN BY DEFAULT: reads the bills table, prints what it found, writes
// nothing and calls no outside API. --apply also needs LEGISCAN_API_KEY.
//
// RUN --apply ONLY AFTER createCatalogMatcher (api/billSync.js) IS DEPLOYED.
// The old number-only match would overwrite the repaired rows the next night.
//
// What a damaged row looks like
//   New bill's: legiscan_bill_id, title, status, latest_action(_date), url,
//               change_hash.
//   Old bill's: session, openstates_id, sponsors, description, topics,
//               subjects, status_stage.
//   full_text could be either one's, or empty.
//
// Detection
//   A LegiScan URL ends in the year its session began
//   (legiscan.com/CA/bill/AB1/2027). If that year is after the last year the
//   row's own session string covers, the row holds a later session's bill.
//   Never flagged:
//   - latest_action_date on its own. Governors sign, and effective dates land,
//     after the session's last year, so a late date proves nothing.
//   - A URL year BEFORE the session string. "2026" with a /2025 URL is one
//     two-year session that the two sources label differently.
//   - Session strings parseSessionString can't read. Counted only.
//   - The second year of the same two-year legislature ("2025" with a /2026
//     URL). It can be the same bill carried over. Counted only.
//   Missed, because no stored column shows it: a special and a regular session
//   of the same years overwriting each other, and a row whose URL Open States
//   has rewritten since.
//
// Repair: put the OLD bill back on its row
//   The row's URL (/states/ca/20252026/ab/1), its id, its class pin count and
//   its Open States fields all belong to the old bill, and that is what people
//   bookmarked and assigned. The old session's LegiScan masterlist supplies
//   the lost fields, including the old legiscan_bill_id that saved bookmarks
//   carry. Text and everything derived from it is cleared, because it may be
//   the new bill's; the nightly text pass refetches it.
//
//   Trade-off: the new bill is missing from our table until the next nightly
//   catalog sync inserts it under its own session and URL. Anyone who saved
//   the old URL while it showed the new bill will see the old bill again.
//   The alternative, relabelling the row with the new session, needs no API
//   calls but loses the old bill for good and breaks every old link to it.
//
//   Not done: inserting the new bill, touching bookmarks or assignments, or
//   changing status_stage/topics. A row with no single clear match in the old
//   session's masterlist is reported and left alone.
//
// Cost: one getSessionList per state and one getMasterList per old session,
// so never more than 2 calls per repaired row and usually far fewer. Calls go
// through legiscanFetch (under 2/s). --limit caps the rows (default 50).

import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import {
  isSameSession,
  normalizeLegiScanSession,
  parseLegiScanBillNumber,
  parseSessionString,
  sanitizeLegiScanDate,
} from '../api/billSync.js'
import { legiscanFetch, legiscanCallCount } from '../api/legiscanClient.js'

// Two-year legislatures that begin in even years; the rest begin in odd ones.
const EVEN_YEAR_TERMS = new Set(['NJ', 'VA'])

/** 'overwritten' | 'possible' | 'unreadable' | 'ok', from stored columns only. */
export function overwriteVerdict(row) {
  const m = String(row.url || '').match(/^https?:\/\/(?:www\.)?legiscan\.com\/([a-z]{2})\/bill\/[^/]+\/(\d{4})(?:\/[^/]+)?\/?$/i) // specials add a suffix
  if (!m || m[1].toUpperCase() !== row.jurisdiction || row.legiscan_bill_id == null) return 'ok'
  const urlYear = Number(m[2])
  const span = parseSessionString(row.session, row.jurisdiction)
  if (!span) return 'unreadable'
  if (urlYear <= span.end) return 'ok'
  const beginsTerm = (span.end % 2 === 0) === EVEN_YEAR_TERMS.has(row.jurisdiction)
  return span.start === span.end && beginsTerm && urlYear === span.end + 1 ? 'possible' : 'overwritten'
}

const label = r => `${r.jurisdiction} ${r.bill_type.toUpperCase()} ${r.bill_number} [${r.session}]`

async function legiscan(op, params) {
  const qs = new URLSearchParams({ key: process.env.LEGISCAN_API_KEY, op, ...params })
  const resp = await legiscanFetch(`https://api.legiscan.com/?${qs}`, { signal: AbortSignal.timeout(30000) })
  if (!resp.ok) throw new Error(`${op}: HTTP ${resp.status}`)
  const json = await resp.json()
  if (json.status !== 'OK') throw new Error(`${op}: ${JSON.stringify(json).slice(0, 200)}`)
  return json
}

async function main() {
  const args = process.argv.slice(2)
  const valueOf = name => {
    const i = args.findIndex(a => a === name || a.startsWith(`${name}=`))
    if (i < 0) return null
    return args[i].includes('=') ? args[i].split('=')[1] : args[i + 1] || ''
  }
  const apply = args.includes('--apply')
  const state = valueOf('--state')?.toUpperCase() ?? null
  const limit = valueOf('--limit') == null ? 50 : Number(valueOf('--limit'))
  if (state !== null && (!/^[A-Z]{2}$/.test(state) || state === 'US')) {
    console.error('--state needs a two-letter state code.')
    process.exit(1)
  }
  if (!Number.isInteger(limit) || limit < 1) {
    console.error('--limit needs a positive whole number.')
    process.exit(1)
  }
  if (apply && !process.env.LEGISCAN_API_KEY) {
    console.error('--apply needs LEGISCAN_API_KEY.')
    process.exit(1)
  }
  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY)

  const COLS = 'id, jurisdiction, session, bill_type, bill_number, legiscan_bill_id, title, status, latest_action, latest_action_date, url, change_hash'
  const found = { overwritten: [], possible: [], unreadable: [], ok: [] }
  for (let from = 0; ; from += 1000) {
    let q = sb.from('bills').select(COLS)
      .neq('jurisdiction', 'US')
      .not('legiscan_bill_id', 'is', null)
      .ilike('url', '%legiscan.com/%')
    if (state) q = q.eq('jurisdiction', state)
    const { data, error } = await q.order('id').range(from, from + 999)
    if (error) { console.error(error.message); process.exit(1) }
    for (const r of data) found[overwriteVerdict(r)].push(r)
    if (data.length < 1000) break
  }
  const tally = rows => {
    const t = {}
    for (const r of rows) t[`${r.jurisdiction} ${r.session}`] = (t[`${r.jurisdiction} ${r.session}`] || 0) + 1
    return t
  }
  console.log(`Provably overwritten: ${found.overwritten.length}`, tally(found.overwritten))
  console.log(`Possible, left alone (may be a carried-over bill): ${found.possible.length}`, tally(found.possible))
  console.log(`Unreadable session string, left alone: ${found.unreadable.length}`, tally(found.unreadable))

  const batch = found.overwritten.slice(0, limit)
  console.log(`\n${batch.length} selected (--limit ${limit}):`)
  for (const r of batch) console.log(`  ${label(r)} now holds ${r.url} (last action ${r.latest_action_date || 'undated'}) "${String(r.title).slice(0, 70)}"`)
  if (!apply) {
    const calls = new Set(batch.map(r => r.jurisdiction)).size + new Set(batch.map(r => `${r.jurisdiction}|${r.session}`)).size
    console.log(`\nDry run. --apply would make at most ${calls} LegiScan calls for these rows.`)
    return
  }
  if (!batch.length) return

  // Plan everything first, so the snapshot is on disk before any write.
  const groups = new Map()
  for (const r of batch) {
    const key = `${r.jurisdiction}|${r.session}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(r)
  }
  const sessionLists = new Map()
  const plans = []
  for (const rows of groups.values()) {
    const { jurisdiction, session } = rows[0]
    try {
      if (!sessionLists.has(jurisdiction)) {
        // Stored before the call, so a failing state isn't asked again.
        sessionLists.set(jurisdiction, [])
        sessionLists.set(jurisdiction, (await legiscan('getSessionList', { state: jurisdiction })).sessions || [])
      }
      const sessions = sessionLists.get(jurisdiction).filter(s => isSameSession(session, s, jurisdiction))
      const named = sessions.filter(s => normalizeLegiScanSession(s, jurisdiction) === session)
      const old = sessions.length === 1 ? sessions[0] : named.length === 1 ? named[0] : null
      if (!old) {
        console.log(`  skip ${jurisdiction} ${session}: ${sessions.length} LegiScan sessions match (${rows.length} rows)`)
        continue
      }
      const { masterlist = {} } = await legiscan('getMasterList', { id: String(old.session_id) })
      const byNumber = new Map()
      for (const [key, b] of Object.entries(masterlist)) {
        if (key === 'session' || !b?.bill_id) continue
        const { type, number } = parseLegiScanBillNumber(b.number)
        if (!type || !number) continue
        const nat = `${type}-${number}`
        byNumber.set(nat, byNumber.has(nat) ? null : b) // null: ambiguous
      }
      for (const r of rows) {
        const b = byNumber.get(`${r.bill_type}-${r.bill_number}`)
        if (!b?.title || Number(b.bill_id) === Number(r.legiscan_bill_id)) {
          console.log(`  skip ${label(r)}: no single clear match in LegiScan's "${old.session_name}"`)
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
      console.error(`  skip ${jurisdiction} ${session}: ${err.message}`)
    }
  }

  const file = join(tmpdir(), `repair-session-overwrites-${Date.now()}.json`)
  writeFileSync(file, JSON.stringify(plans, null, 2))
  console.log(`\nSnapshot (before/after, without bill text): ${file}`)

  let written = 0
  for (const { before, after } of plans) {
    // The id check makes this a no-op if the row changed since it was read.
    const { data, error } = await sb.from('bills').update(after)
      .eq('id', before.id)
      .eq('legiscan_bill_id', before.legiscan_bill_id)
      .select('id')
    if (error) console.error(`  ${label(before)}: ${error.message}`)
    else if (!data.length) console.log(`  ${label(before)}: changed since it was read, left alone`)
    else {
      written++
      console.log(`  restored ${label(before)}: "${after.title.slice(0, 70)}"${after.legiscan_bill_id ? '' : ' (another row holds its LegiScan id)'}`)
    }
  }
  console.log(`\nRestored ${written} of ${batch.length} rows with ${legiscanCallCount()} LegiScan calls. ${found.overwritten.length - written} overwritten rows remain. The next nightly catalog sync inserts the newer bills.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
