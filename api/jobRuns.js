// Pure helpers for the job_runs ledger (supabase/create_job_runs.sql).
// No I/O here: api/server.js does the reads and writes, these functions only
// decide. Covered by scripts/test-job-runs.mjs.

// A running job writes stats.heartbeatAt every HEARTBEAT_INTERVAL_MS. A
// 'started' row whose newest sign of life is older than STALE_AFTER_MS
// belongs to a process that is gone (deploy, restart, OOM, crash).
export const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000
export const STALE_AFTER_MS = 20 * 60 * 1000

// Every row closed by reconciliation has an error starting with this, so
// ops can tell "killed by a deploy" apart from a job that threw.
export const INTERRUPTED_PREFIX = 'interrupted:'

// How far back the catch-up window may reach. Open States and Congress.gov
// both page through "updated since" results, so a long outage would turn
// one nightly run into thousands of calls; past this, runBackfill-style
// tooling is the right fix, not the nightly job.
export const MAX_CATCH_UP_DAYS = 7

export function lastSignOfLife(row) {
  const hb = row?.stats?.heartbeatAt ? Date.parse(row.stats.heartbeatAt) : NaN
  const started = Date.parse(row?.started_at)
  if (Number.isFinite(hb) && (!Number.isFinite(started) || hb >= started)) return hb
  return Number.isFinite(started) ? started : NaN
}

// rows: job_runs rows with status 'started'. activeIds: ids this process is
// running right now (never orphaned, whatever their heartbeat says).
// Returns [{ row, lastSeenMs }] for rows to close as interrupted.
export function findOrphanedRuns(rows, nowMs, { staleAfterMs = STALE_AFTER_MS, activeIds = new Set() } = {}) {
  const orphans = []
  for (const row of rows || []) {
    if (!row || row.status !== 'started') continue
    if (activeIds.has(row.id)) continue
    const lastSeenMs = lastSignOfLife(row)
    if (!Number.isFinite(lastSeenMs)) continue
    if (nowMs - lastSeenMs > staleAfterMs) orphans.push({ row, lastSeenMs })
  }
  return orphans
}

export function interruptedErrorText(lastSeenMs, hadHeartbeat) {
  const when = new Date(lastSeenMs).toISOString()
  return hadHeartbeat
    ? `${INTERRUPTED_PREFIX} process stopped mid-run (deploy, restart or crash); last heartbeat ${when}`
    : `${INTERRUPTED_PREFIX} process stopped mid-run (deploy, restart or crash); no heartbeat recorded, started ${when}`
}

export function isInterrupted(row) {
  return row?.status === 'error' && typeof row.error === 'string' && row.error.startsWith(INTERRUPTED_PREFIX)
}

// A daily_sync row counts as a completed catch-up only when it finished ok
// AND neither metadata source reported an error (runDailySync swallows
// per-phase errors into the stats so the rest of the run continues).
export function metadataSyncSucceeded(row) {
  if (row?.status !== 'ok') return false
  const sync = row.stats?.sync
  if (!sync || sync.skippedBecauseAlreadyRunning) return false
  if (sync.congress?.error || sync.openstates?.error) return false
  return true
}

// okRows: recent daily_sync rows, newest first. Returns the YYYY-MM-DD to
// pass as runDailySync's `since`, or undefined to keep its default
// (yesterday).
//
// The window starts on the UTC date the last good run started, so anything
// updated after that run began is re-read. It is never later than yesterday
// (the old default, so no run ever looks back less than before) and never
// earlier than MAX_CATCH_UP_DAYS ago.
export function computeSyncSince(rows, nowMs) {
  const yesterday = utcDate(nowMs - 86400000)
  const floor = utcDate(nowMs - MAX_CATCH_UP_DAYS * 86400000)
  const lastGood = (rows || []).find(metadataSyncSucceeded)
  if (!lastGood) return floor
  const started = Date.parse(lastGood.started_at)
  if (!Number.isFinite(started)) return undefined
  let since = utcDate(started)
  if (since > yesterday) since = yesterday
  if (since < floor) since = floor
  return since === yesterday ? undefined : since
}

function utcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10)
}
