#!/usr/bin/env node
// Regression tests for api/jobRuns.js: closing job_runs rows left 'started'
// by a killed process, and the daily_sync catch-up window.
//
// The orphan cases mirror production on 2026-11-30: daily_sync rows #229,
// #232 and #235 stuck at 'started' with stats = null after deploys killed
// them, and #225 the last good run (2026-11-27).
//
// Plain node + assert to match the other scripts/test-*.mjs checks.

import assert from 'node:assert/strict'
import {
  STALE_AFTER_MS,
  findOrphanedRuns,
  interruptedErrorText,
  isInterrupted,
  computeSyncSince,
  metadataSyncSucceeded,
  lastSignOfLife,
} from '../api/jobRuns.js'

let passed = 0
function check(name, fn) {
  fn()
  passed++
  console.log(`  ok  ${name}`)
}

const NOW = Date.parse('2026-11-30T23:42:00Z')
const MIN = 60 * 1000

const stuck = [
  { id: 229, job_name: 'daily_sync', status: 'started', started_at: '2026-11-28T05:00:00.012Z', stats: null },
  { id: 232, job_name: 'daily_sync', status: 'started', started_at: '2026-11-29T05:00:00.026Z', stats: null },
  { id: 235, job_name: 'daily_sync', status: 'started', started_at: '2026-11-30T05:00:00.008Z', stats: null },
]

check('pre-heartbeat rows stuck for days are orphans', () => {
  const ids = findOrphanedRuns(stuck, NOW).map(o => o.row.id)
  assert.deepEqual(ids, [229, 232, 235])
})

check('a run with a fresh heartbeat is never an orphan', () => {
  const live = {
    id: 300, job_name: 'state_texts', status: 'started',
    started_at: '2026-11-30T05:40:00Z',
    stats: { heartbeatAt: new Date(NOW - 4 * MIN).toISOString() },
  }
  assert.equal(findOrphanedRuns([live], NOW).length, 0)
})

check('a long run whose heartbeat stopped is an orphan, timed at the last heartbeat', () => {
  const hb = NOW - (STALE_AFTER_MS + MIN)
  const dead = {
    id: 301, job_name: 'state_texts', status: 'started',
    started_at: '2026-11-30T05:40:00Z',
    stats: { heartbeatAt: new Date(hb).toISOString() },
  }
  const [o] = findOrphanedRuns([dead], NOW)
  assert.equal(o.row.id, 301)
  assert.equal(o.lastSeenMs, hb)
})

check('a job that just started is not an orphan before its first heartbeat', () => {
  const fresh = { id: 302, job_name: 'daily_sync', status: 'started', started_at: new Date(NOW - 2 * MIN).toISOString(), stats: null }
  assert.equal(findOrphanedRuns([fresh], NOW).length, 0)
})

check('runs this process is executing are skipped whatever their heartbeat', () => {
  assert.deepEqual(findOrphanedRuns(stuck, NOW, { activeIds: new Set([235]) }).map(o => o.row.id), [229, 232])
})

check('finished rows are ignored', () => {
  const ok = { id: 225, status: 'ok', started_at: '2026-11-27T05:00:00Z', stats: {} }
  assert.equal(findOrphanedRuns([ok], NOW).length, 0)
})

check('a heartbeat older than started_at falls back to started_at', () => {
  const row = { started_at: '2026-11-30T05:00:00Z', stats: { heartbeatAt: '2026-11-29T05:00:00Z' } }
  assert.equal(lastSignOfLife(row), Date.parse('2026-11-30T05:00:00Z'))
})

check('interrupted rows are recognisable', () => {
  const text = interruptedErrorText(Date.parse('2026-11-30T14:50:28Z'), true)
  assert.match(text, /^interrupted: .*last heartbeat 2026-11-30T14:50:28/)
  assert.equal(isInterrupted({ status: 'error', error: text }), true)
  assert.equal(isInterrupted({ status: 'error', error: 'interrupted: SIGTERM received (deploy or restart)' }), true)
  assert.equal(isInterrupted({ status: 'error', error: 'bookmarks query failed: timeout' }), false)
  assert.equal(isInterrupted({ status: 'started', error: null }), false)
  assert.equal(isInterrupted(null), false)
})

// ─── catch-up window ────────────────────────────────────────────────────────

const good = (startedAt, sync = { congress: { calls: 1 }, openstates: { calls: 1 } }) =>
  ({ status: 'ok', started_at: startedAt, stats: { sync } })

check('after the 2026-11-28..30 outage, the window reaches back to the last good run', () => {
  assert.equal(computeSyncSince([good('2026-11-27T05:00:00.007Z')], NOW), '2026-11-27')
})

check('a normal night keeps the old default (yesterday)', () => {
  assert.equal(computeSyncSince([good('2026-11-29T05:00:00Z')], NOW), undefined)
  assert.equal(computeSyncSince([good('2026-11-30T05:00:00Z')], NOW), undefined)
})

check('the window never reaches back more than 7 days', () => {
  assert.equal(computeSyncSince([good('2026-11-01T05:00:00Z')], NOW), '2026-11-23')
  assert.equal(computeSyncSince([], NOW), '2026-11-23')
})

check('runs whose metadata phases failed or were skipped do not count as good', () => {
  const rows = [
    good('2026-11-30T05:00:00Z', { congress: { error: 'HTTP 500' }, openstates: { calls: 3 } }),
    good('2026-11-29T05:00:00Z', { congress: { calls: 3 }, openstates: { error: 'fetch failed' } }),
    { status: 'ok', started_at: '2026-11-29T06:00:00Z', stats: { sync: { skippedBecauseAlreadyRunning: true } } },
    { status: 'ok', started_at: '2026-11-29T07:00:00Z', stats: { skippedBecauseAlreadyRunning: true } },
    good('2026-11-26T05:00:00Z'),
  ]
  assert.equal(computeSyncSince(rows, NOW), '2026-11-26')
})

check('metadataSyncSucceeded tolerates the pre-split stats shape', () => {
  // #225's real stats: Phase 4 counts lived inside sync back then.
  assert.equal(metadataSyncSucceeded(good('2026-11-27T05:00:00Z', {
    congress: { calls: 308, synced: 29 },
    openstates: { calls: 476, synced: 7229 },
    stateTexts: { calls: 1750, synced: 11, rateLimited: true },
  })), true)
  assert.equal(metadataSyncSucceeded({ status: 'error', started_at: '2026-11-27T05:00:00Z', stats: null }), false)
})

console.log(`\n${passed} job-run checks passed`)
