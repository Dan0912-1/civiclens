#!/usr/bin/env node
// Re-score stored federal bill stages with the chamber-aware normalizeStatus
// (api/billSync.js). Before it, a bill's stage came from its latest action
// alone, so House bills "Received in the Senate and referred to..." read
// "in committee", Senate bills "Held at the desk" read "introduced", and
// HR 2347 read "introduced" after passing both chambers.
//
// Only ever moves a stage forward (laterStage), the same rule the sync now
// uses. Dry run by default; --apply writes, after saving every row's
// before/after to a snapshot file so the change can be undone.
//
//   node --env-file=.env scripts/backfill-federal-stages.mjs            # dry run
//   node --env-file=.env scripts/backfill-federal-stages.mjs --apply    # write
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { normalizeStatus, laterStage } from '../api/billSync.js'

const apply = process.argv.includes('--apply')
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY)

const changes = []
let scanned = 0
for (let from = 0; ; from += 1000) {
  const { data, error } = await sb.from('bills')
    .select('id, congress_bill_id, bill_type, bill_number, origin_chamber, status_stage, latest_action')
    .eq('jurisdiction', 'US')
    .not('latest_action', 'is', null)
    .order('id')
    .range(from, from + 999)
  if (error) { console.error(error.message); process.exit(1) }
  if (!data.length) break
  for (const b of data) {
    scanned++
    const next = laterStage(b.status_stage, normalizeStatus('', b.latest_action, b.origin_chamber || b.bill_type))
    if (next !== b.status_stage) changes.push({ id: b.id, congress_bill_id: b.congress_bill_id, before: b.status_stage, after: next, latest_action: b.latest_action })
  }
}

const byMove = {}
for (const c of changes) byMove[`${c.before} -> ${c.after}`] = (byMove[`${c.before} -> ${c.after}`] || 0) + 1
console.log(JSON.stringify({ scanned, changes: changes.length, byMove }, null, 2))

if (!apply) {
  console.log('Dry run. Re-run with --apply to write.')
  process.exit(0)
}

const snapshot = join(tmpdir(), `federal-stage-backfill-${Date.now()}.json`)
writeFileSync(snapshot, JSON.stringify(changes, null, 1))
console.log(`Snapshot of every change: ${snapshot}`)

let written = 0
for (const c of changes) {
  // Guarded on the old value, so a row the sync touched in the meantime is
  // left to the sync.
  const { error } = await sb.from('bills').update({ status_stage: c.after }).eq('id', c.id).eq('status_stage', c.before)
  if (error) console.error(`${c.congress_bill_id}: ${error.message}`)
  else written++
}
console.log(`Updated ${written} of ${changes.length}.`)
