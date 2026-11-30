#!/usr/bin/env node
// ┌──────────────────────────────────────────────────────────────────────────┐
// │ NEEDS DANNY'S APPROVAL. Proposed in the PR for HR 2347 / FL SB 1134.    │
// │ Not run by that PR. Dry run by default; nothing is written without      │
// │ --apply, and --apply saves every row's before/after to a snapshot file. │
// └──────────────────────────────────────────────────────────────────────────┘
//
// The PR fixes these on read (detail, search, prerender) and repairs a row
// lazily when someone opens its page. This one-shot pass corrects the stored
// columns for every row at once, so the surfaces that read them raw (OG card,
// feed ranker, bookmarks' "status changed" banner) are right without waiting
// for a visit.
//
//   --stages  bills.status_stage → 'enacted' / 'vetoed' / 'failed' where the
//             latest action proves it (api/billStatus.js deriveStage +
//             stageToWriteBack): Florida's "Chapter No. 2026-43" rows were
//             stored as introduced or passed_one, its "Died in ..." rows as
//             in_committee, and many states' signing formats ("Governor
//             Signed", "Act No. 66 of 2026") as introduced. Only ever writes
//             an outcome, and "failed" only for a definite ending
//             (isDeadAction), never a loose "failed".
//   --crs     bills.crs_summary for federal bills whose stored CRS describes
//             text a whole substitute replaced (crsSummaryIsStale; HR 2347):
//             replaced with Congress.gov's newest summary when that one
//             matches the current text, else set to NULL so the page shows no
//             blurb and the sync's Phase 3 fills it once CRS catches up.
//             Needs CONGRESS_API_KEY.
//
//   node --env-file=.env scripts/backfill-stale-stage-and-crs.mjs --stages --crs            # dry run
//   node --env-file=.env scripts/backfill-stale-stage-and-crs.mjs --stages --crs --apply    # write
//
// Old v16 personalization_cache entries need no cleanup: the PR's v17 prefix
// stops them being read, and they age out with the 30-day TTL.

import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { deriveStage, stageToWriteBack } from '../api/billStatus.js'
import { crsSummaryIsStale } from '../api/billExcerpt.js'
import { fetchLatestCongressSummary, mayHaveReplacedText, cleanSummaryText } from '../api/crsFreshness.js'

const apply = process.argv.includes('--apply')
const doStages = process.argv.includes('--stages')
const doCrs = process.argv.includes('--crs')
if (!doStages && !doCrs) {
  console.error('Pass --stages and/or --crs (and --apply to write).')
  process.exit(1)
}
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY)
const snapshot = { stages: [], crs: [] }

if (doStages) {
  let scanned = 0
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('bills')
      .select('id, jurisdiction, session, bill_type, bill_number, origin_chamber, status_stage, latest_action')
      .not('latest_action', 'is', null)
      .order('id')
      .range(from, from + 999)
    if (error) { console.error(error.message); process.exit(1) }
    if (!data.length) break
    for (const b of data) {
      scanned++
      const computed = deriveStage({ storedStage: b.status_stage, lastAction: b.latest_action, originChamber: b.origin_chamber || b.bill_type })
      const next = stageToWriteBack(b.status_stage, computed, b.latest_action)
      if (next) snapshot.stages.push({ id: b.id, bill: `${b.jurisdiction} ${b.session} ${b.bill_type}${b.bill_number}`, before: b.status_stage, after: next, latest_action: b.latest_action })
    }
  }
  const byState = {}
  for (const c of snapshot.stages) byState[c.bill.split(' ')[0]] = (byState[c.bill.split(' ')[0]] || 0) + 1
  console.log(`[stages] scanned ${scanned}; ${snapshot.stages.length} to correct`, byState)
  for (const c of snapshot.stages.slice(0, 25)) console.log(`  ${c.bill}: ${c.before} → ${c.after}  "${String(c.latest_action).slice(0, 90)}"`)
}

if (doCrs) {
  if (!process.env.CONGRESS_API_KEY) { console.error('[crs] CONGRESS_API_KEY is required'); process.exit(1) }
  let scanned = 0
  for (let from = 0; ; from += 200) {
    // Candidates only: federal, CRS present, text past its introduced version.
    const { data, error } = await sb.from('bills')
      .select('id, congress_bill_id, session, bill_type, bill_number, crs_summary, text_version')
      .eq('jurisdiction', 'US')
      .not('crs_summary', 'is', null)
      .not('text_version', 'is', null)
      .not('text_version', 'ilike', 'introduced%')
      .order('id')
      .range(from, from + 199)
    if (error) { console.error(error.message); process.exit(1) }
    if (!data.length) break
    for (const b of data) {
      if (!mayHaveReplacedText(b, b.bill_type)) continue
      scanned++
      const { data: t } = await sb.from('bills').select('full_text').eq('id', b.id).maybeSingle()
      if (!crsSummaryIsStale({ crsSummary: b.crs_summary, text: t?.full_text, billType: b.bill_type })) continue
      const latest = await fetchLatestCongressSummary({ congress: b.session, type: b.bill_type, number: b.bill_number, apiKey: process.env.CONGRESS_API_KEY })
      const fresh = latest?.text && latest.text !== cleanSummaryText(b.crs_summary)
        && !crsSummaryIsStale({ crsSummary: latest.text, text: t?.full_text, billType: b.bill_type })
      snapshot.crs.push({ id: b.id, congress_bill_id: b.congress_bill_id, before: b.crs_summary, after: fresh ? latest.text : null, source: fresh ? `${latest.actionDesc} (${latest.actionDate})` : 'none: cleared' })
      await new Promise(r => setTimeout(r, 1000)) // Congress.gov rate limit
    }
  }
  console.log(`[crs] checked ${scanned} candidates; ${snapshot.crs.length} stale`)
  for (const c of snapshot.crs) console.log(`  ${c.congress_bill_id}: ${c.source}`)
}

if (!apply) {
  console.log('\nDry run. Re-run with --apply to write.')
  process.exit(0)
}

const file = join(tmpdir(), `backfill-stale-stage-and-crs-${Date.now()}.json`)
writeFileSync(file, JSON.stringify(snapshot, null, 2))
console.log(`\nSnapshot (before/after for undo): ${file}`)
for (const c of snapshot.stages) {
  const { error } = await sb.from('bills').update({ status_stage: c.after }).eq('id', c.id)
  if (error) console.error(`[stages] ${c.bill}: ${error.message}`)
}
for (const c of snapshot.crs) {
  const { error } = await sb.from('bills').update({ crs_summary: c.after }).eq('id', c.id)
  if (error) console.error(`[crs] ${c.congress_bill_id}: ${error.message}`)
}
console.log(`Wrote ${snapshot.stages.length} stages and ${snapshot.crs.length} CRS summaries. Restart the API (or wait out the 1h detail / 6h prerender caches) to see them everywhere.`)
