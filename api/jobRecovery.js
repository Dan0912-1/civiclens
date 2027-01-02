// What to do about scheduled jobs a restart cut off.
//
// A job runs inside the server process, so a deploy kills it and its job_runs
// row stays 'started' for good. recordJobRun (server.js) therefore stamps the
// row every minute while the job runs, and after a boot this module closes the
// rows whose stamps stopped and runs the nightly sync again, once, if it was
// the one cut off. Everything is decided from job_runs, because during a deploy
// two servers can be up at the same time.

export const INTERRUPTED = 'interrupted by a restart'
// Written over INTERRUPTED by the one server that gets to do the rerun.
export const INTERRUPTED_RERUN = 'interrupted by a restart, run again'

const BEAT_MS = 60 * 1000
const BEAT_LOST_MS = 10 * 60 * 1000
// For a row with no stamp at all. The longest job takes about 3 hours.
const NO_BEAT_MAX_MS = 6 * 60 * 60 * 1000
// Later than this, a rerun would still be going during the school day.
const RERUN_BEFORE_HOUR_UTC = 12
// These two must never overlap a nightly sync.
const BLOCKS_RERUN = ['daily_sync', 'repair_session_overwrites']

export const firstBeat = (now = Date.now()) => ({ heartbeatAt: new Date(now).toISOString() })

/** Stamp a running job's row until the returned function is called. */
export function startHeartbeat(supabase, runId, everyMs = BEAT_MS) {
  const timer = setInterval(async () => {
    try {
      // Only while 'started': a late stamp must not replace the final stats.
      await supabase.from('job_runs').update({ stats: firstBeat() }).eq('id', runId).eq('status', 'started')
    } catch { /* the next one may get through */ }
  }, everyMs)
  timer.unref?.()
  return () => clearInterval(timer)
}

function isGone(row, now) {
  const beat = Date.parse(row.stats?.heartbeatAt)
  return Number.isNaN(beat)
    ? now - Date.parse(row.started_at) > NO_BEAT_MAX_MS
    : now - beat > BEAT_LOST_MS
}

/**
 * `rows`: every job_runs row still 'started', and all of today's (UTC)
 * daily_sync rows.
 *
 * close: ids whose process is gone. rerun: the id of the interrupted nightly
 * run to repeat, or null. waiting: a run may still be going elsewhere (or just
 * died), so look again later.
 */
export function planJobRecovery(rows, now = Date.now()) {
  const started = rows.filter(r => r.status === 'started')
  const close = started.filter(r => isGone(r, now)).map(r => r.id)
  const alive = started.filter(r => !close.includes(r.id))

  const today = new Date(now).toISOString().slice(0, 10)
  const nightly = rows.filter(r => r.job_name === 'daily_sync' && new Date(r.started_at).toISOString().slice(0, 10) === today)
  // A rerun adds a second row for the day, so one row means none has happened.
  const only = nightly.length === 1 ? nightly[0] : null
  const interrupted = only && (close.includes(only.id) || (only.status === 'error' && only.error === INTERRUPTED))
  const canRerun = interrupted &&
    new Date(now).getUTCHours() < RERUN_BEFORE_HOUR_UTC &&
    !alive.some(r => BLOCKS_RERUN.includes(r.job_name))

  return { close, rerun: canRerun ? only.id : null, waiting: alive.length > 0 }
}

/**
 * One look at the ledger. `rerunNightly` is called, not awaited, by at most one
 * server. Returns true when it is worth looking again in a few minutes.
 */
export async function recoverInterruptedJobs(supabase, { rerunNightly = null, now = Date.now() } = {}) {
  const today = new Date(now).toISOString().slice(0, 10)
  const { data, error } = await supabase
    .from('job_runs')
    .select('id, job_name, started_at, status, stats, error')
    .or(`status.eq.started,and(job_name.eq.daily_sync,started_at.gte.${today})`)
    .order('started_at', { ascending: false })
    .limit(500)
  if (error) throw new Error(error.message)

  const { close, rerun, waiting } = planJobRecovery(data || [], now)
  if (close.length) {
    const { error: closeErr } = await supabase
      .from('job_runs')
      .update({ status: 'error', error: INTERRUPTED, finished_at: new Date(now).toISOString() })
      .in('id', close)
      .eq('status', 'started')
    if (closeErr) throw new Error(closeErr.message)
    console.log(`[job-recovery] Closed ${close.length} interrupted run(s): ${close.join(', ')}`)
  }

  if (rerun != null && rerunNightly) {
    // Of two servers here at once, only one finds the text still unclaimed.
    const { data: claimed, error: claimErr } = await supabase
      .from('job_runs')
      .update({ error: INTERRUPTED_RERUN })
      .eq('id', rerun)
      .eq('status', 'error')
      .eq('error', INTERRUPTED)
      .select('id')
    if (claimErr) throw new Error(claimErr.message)
    if (claimed?.length) {
      console.log(`[job-recovery] Running tonight's sync again: run ${rerun} was interrupted`)
      rerunNightly()
    }
  }
  return waiting
}

const FIRST_LOOK_MS = 60 * 1000
const LOOK_AGAIN_MS = 5 * 60 * 1000
const MAX_LOOKS = 100 // about 8 hours, past the 6 that close any row

/**
 * Start looking a minute after boot. The server this one replaces may still be
 * stopping then, and its last stamp is recent, so keep looking until every
 * started row is settled.
 */
export function scheduleJobRecovery(supabase, options) {
  let looks = 0
  const look = async () => {
    let again = true
    try {
      again = await recoverInterruptedJobs(supabase, options)
    } catch (err) {
      console.error('[job-recovery] Failed:', err.message)
    }
    if (again && ++looks < MAX_LOOKS) setTimeout(look, LOOK_AGAIN_MS).unref()
  }
  setTimeout(look, FIRST_LOOK_MS).unref()
}
