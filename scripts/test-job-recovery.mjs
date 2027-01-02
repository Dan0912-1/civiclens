// What happens to scheduled jobs a restart cut off (api/jobRecovery.js).
// Plain node + assert, no network.
import assert from 'node:assert/strict'
import { planJobRecovery, recoverInterruptedJobs, startHeartbeat, INTERRUPTED, INTERRUPTED_RERUN } from '../api/jobRecovery.js'

console.log = () => {} // the module logs what it does
const MIN = 60000
const at = (time, day = '2027-01-20') => Date.parse(`${day}T${time}:00Z`)
const iso = ms => new Date(ms).toISOString()
// A run that started at `start` and was last heard from at `beat`.
const run = (id, start, beat, over = {}) => ({
  id, job_name: 'daily_sync', status: 'started', started_at: iso(start), stats: beat ? { heartbeatAt: iso(beat) } : null, error: null, ...over,
})
const nightly = (beat, over) => run(1, at('05:00'), beat, over)

// Cut off at 06:00.
const cut = nightly(at('06:00'))
assert.deepEqual(planJobRecovery([cut], at('06:02')), { close: [], rerun: null, waiting: true }, 'may still be running on the old server')
assert.deepEqual(planJobRecovery([cut], at('06:11')), { close: [1], rerun: 1, waiting: false })
assert.deepEqual(planJobRecovery([cut], at('12:00')), { close: [1], rerun: null, waiting: false }, 'too late in the day')
assert.deepEqual(planJobRecovery([cut], at('06:00', '2027-01-21')), { close: [1], rerun: null, waiting: false }, 'yesterday')
assert.deepEqual(planJobRecovery([nightly(at('08:30'))], at('08:31')).close, [], 'a long run that is alive')

// Closed, but the server died before it could start the rerun.
const closed = nightly(null, { status: 'error', error: INTERRUPTED })
assert.equal(planJobRecovery([closed], at('06:30')).rerun, 1)
// Claimed, failed for another reason, or finished: nothing to repeat.
for (const over of [{ status: 'error', error: INTERRUPTED_RERUN }, { status: 'error', error: 'Ranking failed: x' }, { status: 'ok' }]) {
  assert.deepEqual(planJobRecovery([nightly(null, over)], at('06:30')), { close: [], rerun: null, waiting: false })
}
// One rerun a day, even if that one is cut off as well.
assert.deepEqual(
  planJobRecovery([run(2, at('06:30'), at('07:00')), nightly(null, { status: 'error', error: INTERRUPTED_RERUN })], at('08:00')),
  { close: [2], rerun: null, waiting: false },
)
assert.equal(planJobRecovery([cut, run(2, at('06:20'), at('06:30'))], at('06:31')).rerun, null, 'another run is active')
assert.equal(planJobRecovery([cut, run(3, at('06:20'), at('06:30'), { job_name: 'repair_session_overwrites' })], at('06:31')).rerun, null)

// Rows from before heartbeats: only age can tell.
assert.deepEqual(planJobRecovery([nightly(null)], at('10:59')), { close: [], rerun: null, waiting: true })
assert.deepEqual(planJobRecovery([nightly(null)], at('11:01')).close, [1])
// Other jobs are closed and never repeated: bill_updates sends email.
const mail = run(4, at('08:00'), at('08:01'), { job_name: 'bill_updates' })
assert.deepEqual(planJobRecovery([mail], at('08:30')), { close: [4], rerun: null, waiting: false })
assert.deepEqual(planJobRecovery([]), { close: [], rerun: null, waiting: false })

// Against a stand-in job_runs table.
function ledger(rows) {
  return { from: () => {
    const tests = []
    let patch = null
    const q = {
      select: () => q, or: () => q, order: () => q, limit: () => q,
      update(p) { patch = p; return q },
      eq(c, v) { tests.push(r => r[c] === v); return q },
      in(c, v) { tests.push(r => v.includes(r[c])); return q },
      then(ok, no) {
        const hit = rows.filter(r => tests.every(t => t(r)))
        const data = hit.map(r => ({ ...r }))
        if (patch) for (const r of hit) Object.assign(r, patch)
        return Promise.resolve({ data, error: null }).then(ok, no)
      },
    }
    return q
  } }
}
{
  const rows = [{ ...cut }, { ...mail, started_at: iso(at('05:30')), stats: { heartbeatAt: iso(at('05:31')) } }]
  let reruns = 0
  const look = () => recoverInterruptedJobs(ledger(rows), { now: at('06:30'), rerunNightly: () => { reruns++ } })
  await Promise.all([look(), look()])
  await look()
  assert.equal(reruns, 1, 'two servers, one rerun')
  assert.deepEqual(rows.map(r => [r.status, r.error]), [['error', INTERRUPTED_RERUN], ['error', INTERRUPTED]])
  assert.ok(rows.every(r => r.finished_at))

  const fresh = [{ ...cut }]
  assert.equal(await recoverInterruptedJobs(ledger(fresh), { now: at('06:05'), rerunNightly: () => { reruns++ } }), true, 'look again')
  assert.equal(fresh[0].status, 'started')
  assert.equal(reruns, 1)
  await assert.rejects(recoverInterruptedJobs({ from() { throw new Error('down') } }), /down/)
}

// The stamp moves while a job runs, and never touches a finished row.
{
  const rows = [{ id: 1, status: 'started', stats: { heartbeatAt: iso(0) } }]
  const stop = startHeartbeat(ledger(rows), 1, 5)
  const wait = () => new Promise(r => setTimeout(r, 40))
  await wait()
  assert.ok(Date.now() - Date.parse(rows[0].stats.heartbeatAt) < MIN)
  Object.assign(rows[0], { status: 'ok', stats: { synced: 3 } })
  await wait()
  assert.deepEqual(rows[0].stats, { synced: 3 })
  stop()
}

console.info('✓ interrupted-job recovery tests passed')
