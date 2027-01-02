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
// PRODUCTION RUNS THIS BY ITSELF, ONCE: repairSessionOverwritesOnce in
// api/server.js, just before the nightly sync, for every row and with no
// snapshot file (the log has each row's old and new LegiScan id). The logic for
// both is in api/sessionRepair.js.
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
//   the new bill's. The nightly text pass refetches it for rows that came
//   from Open States; the rest get text when someone next opens the bill.
//
//   Trade-off: the new bill is missing from our table until a nightly catalog
//   sync that polls its state inserts it under its own session and URL (the
//   production run has that night's sync poll every repaired state). Anyone who saved
//   the old URL while it showed the new bill will see the old bill again.
//   The alternative, relabelling the row with the new session, needs no API
//   calls but loses the old bill for good and breaks every old link to it.
//
//   Not done: inserting the new bill, touching bookmarks or assignments, or
//   changing status_stage/topics. A row with no single clear match in the old
//   session's masterlist, or whose match has a LegiScan URL from another
//   state or outside the row's session years, is reported and left alone.
//
// Cost: one getSessionList per state and one getMasterList per old session,
// so never more than 2 calls per repaired row and usually far fewer. Calls go
// through legiscanFetch (under 2/s). --limit caps the rows (default 50).

import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { applyRepairs, createLegiscanCaller, findOverwrittenRows, planRepairs, rowLabel } from '../api/sessionRepair.js'
import { legiscanCallCount, startLegiscanUsage, flushLegiscanUsage } from '../api/legiscanClient.js'
import { supabaseUsageStore } from '../api/legiscanBudget.js'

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

  let found
  try {
    found = await findOverwrittenRows(sb, { state })
  } catch (err) {
    console.error(err.message)
    process.exit(1)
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
  for (const r of batch) console.log(`  ${rowLabel(r)} now holds ${r.url} (last action ${r.latest_action_date || 'undated'}) "${String(r.title).slice(0, 70)}"`)
  if (!apply) {
    const calls = new Set(batch.map(r => r.jurisdiction)).size + new Set(batch.map(r => `${r.jurisdiction}|${r.session}`)).size
    console.log(`\nDry run. --apply would make at most ${calls} LegiScan calls for these rows.`)
    return
  }
  if (!batch.length) return

  // Count these calls in the shared monthly LegiScan total.
  await startLegiscanUsage(supabaseUsageStore(sb))
  process.once('SIGINT', () => flushLegiscanUsage().finally(() => process.exit(130)))

  // Plan everything first, so the snapshot is on disk before any write.
  const legiscan = createLegiscanCaller(process.env.LEGISCAN_API_KEY)
  const { plans } = await planRepairs(sb, batch, { legiscan, log: console.log, logError: console.error })
    .finally(flushLegiscanUsage) // planning makes every LegiScan call

  const file = join(tmpdir(), `repair-session-overwrites-${Date.now()}.json`)
  writeFileSync(file, JSON.stringify(plans, null, 2))
  console.log(`\nSnapshot (before/after, without bill text): ${file}`)

  const { written } = await applyRepairs(sb, plans, {
    log: console.log,
    logError: console.error,
    restoredLine: ({ before, after }) => `  restored ${rowLabel(before)}: "${after.title.slice(0, 70)}"${after.legiscan_bill_id ? '' : ' (another row holds its LegiScan id)'}`,
  })
  console.log(`\nRestored ${written} of ${batch.length} rows with ${legiscanCallCount()} LegiScan calls. ${found.overwritten.length - written} overwritten rows remain. The next nightly catalog sync inserts the newer bills.`)
}

await main()
