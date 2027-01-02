#!/usr/bin/env node
// The one-time repair production runs unattended (api/sessionRepair.js), against
// an in-memory bills table. No database, no LegiScan.
import assert from 'node:assert/strict'
import { applyRepairs, findOverwrittenRows, planRepairs, runSessionRepair, shouldRunRepair, urlFitsSession } from '../api/sessionRepair.js'

// Only the query-builder calls the module makes. Enforces the unique LegiScan id.
function fakeDb(rows) {
  const db = { rows, updates: 0, failReads: false }
  db.from = table => {
    assert.equal(table, 'bills')
    const filters = []
    let patch = null, range = null, columns = null
    const run = () => {
      if (db.failReads) return { data: null, error: { message: 'read failed' } }
      let hit = db.rows.filter(r => filters.every(f => f(r)))
      if (patch) {
        db.updates++
        const id = patch.legiscan_bill_id
        if (hit.length && id != null && db.rows.some(r => r.legiscan_bill_id === id && !hit.includes(r))) {
          return { data: null, error: { message: 'duplicate key' } }
        }
        for (const r of hit) Object.assign(r, patch)
      }
      if (range) hit = hit.slice(range[0], range[1] + 1)
      return { data: hit.map(r => Object.fromEntries(columns.map(c => [c, r[c]]))), error: null }
    }
    const q = {
      select(c) { columns = c.split(',').map(s => s.trim()); return q },
      update(p) { patch = p; return q },
      eq(c, v) { filters.push(r => r[c] === v); return q },
      neq(c, v) { filters.push(r => r[c] !== v); return q },
      not(c, op, v) { assert.deepEqual([op, v], ['is', null]); filters.push(r => r[c] != null); return q },
      ilike(c, p) { const s = p.replaceAll('%', ''); filters.push(r => String(r[c]).includes(s)); return q },
      order(c) { assert.equal(c, 'id'); db.rows.sort((a, b) => a.id - b.id); return q },
      range(a, b) { range = [a, b]; return q },
      async maybeSingle() { const { data, error } = run(); return { data: data?.[0] ?? null, error } },
      then(ok, fail) { return Promise.resolve().then(run).then(ok, fail) },
    }
    return q
  }
  return db
}

let nextId = 1
// A 2025-2026 row holding the 2027 bill of the same number.
const damaged = (jurisdiction, number, over = {}) => ({
  id: nextId++, jurisdiction, session: '20252026', bill_type: 'ab', bill_number: number,
  legiscan_bill_id: 9000 + nextId, title: 'New bill', status: '1', latest_action: 'Introduced',
  latest_action_date: '2027-01-05', url: `https://legiscan.com/${jurisdiction}/bill/AB${number}/2027`,
  change_hash: 'new', full_text: 'new text', text_word_count: 2, text_version: 'v1',
  structured_excerpt: 'x', section_topic_scores: { a: 1 }, text_fetch_attempts: 3, synced_at: '2027-01-06',
  sponsors: ['Old Sponsor'], ...over,
})
const oldBill = (number, bill_id, over = {}, state = 'CA') => ({
  bill_id, number: `AB${number}`, title: `Old bill ${number}`, status: 4, last_action: 'Chaptered',
  last_action_date: '2025-10-01', url: `https://legiscan.com/${state}/bill/AB${number}/2025`, change_hash: `old${number}`, ...over,
})
const regular = (session_id, over = {}) => ({
  session_id, year_start: 2025, year_end: 2026, special: 0,
  session_title: '2025-2026 Regular Session', session_name: '2025-2026 Regular Session', ...over,
})
const masterlist = bills => ({ session: { session_id: 1 }, ...Object.fromEntries(bills.map((b, i) => [i, b])) })

// sessions: state → list; lists: session_id → bills. A missing one throws.
function fakeLegiscan({ sessions, lists }) {
  const calls = []
  const legiscan = async (op, params) => {
    calls.push(`${op} ${params.state ?? params.id}`)
    const answer = op === 'getSessionList' ? sessions[params.state] : lists[params.id]
    if (!answer) throw new Error(`${op}: HTTP 500`)
    return op === 'getSessionList' ? { status: 'OK', sessions: answer } : { status: 'OK', masterlist: masterlist(answer) }
  }
  return { legiscan, calls }
}
const log = () => {}
async function repair(db, legiscan) {
  const { overwritten } = await findOverwrittenRows(db)
  const planned = await planRepairs(db, overwritten, { legiscan, log })
  return { ...planned, ...await applyRepairs(db, planned.plans, { log }) }
}

// A damaged row gets the old bill back; text and what derives from it is cleared.
{
  const row = damaged('CA', 1)
  const healthy = damaged('CA', 50, { url: 'https://legiscan.com/CA/bill/AB50/2025' })
  const healthyBefore = { ...healthy }
  const db = fakeDb([row, healthy])
  const { legiscan } = fakeLegiscan({ sessions: { CA: [regular(1)] }, lists: { 1: [oldBill(1, 101), oldBill(50, 150)] } })
  const r = await repair(db, legiscan)
  assert.deepEqual([r.written, r.skipped, r.failedGroups, r.errors], [1, 0, 0, 0])
  assert.deepEqual(row, {
    id: row.id, jurisdiction: 'CA', session: '20252026', bill_type: 'ab', bill_number: 1,
    legiscan_bill_id: 101, title: 'Old bill 1', status: '4', latest_action: 'Chaptered',
    latest_action_date: '2025-10-01', url: 'https://legiscan.com/CA/bill/AB1/2025', change_hash: 'old1',
    full_text: null, text_word_count: 0, text_version: null, structured_excerpt: null,
    section_topic_scores: null, text_fetch_attempts: 0, synced_at: null, sponsors: ['Old Sponsor'],
  })
  assert.deepEqual(healthy, healthyBefore)
  assert.equal((await findOverwrittenRows(db)).overwritten.length, 0, 'a repaired row is not found again')
}

// Left alone: a number listed twice, a number not listed, an id the row already has.
{
  const rows = [damaged('CA', 1), damaged('CA', 2), damaged('CA', 3)]
  const db = fakeDb(rows)
  const { legiscan } = fakeLegiscan({
    sessions: { CA: [regular(1)] },
    lists: { 1: [oldBill(1, 101), oldBill(1, 102), oldBill(3, rows[2].legiscan_bill_id)] },
  })
  const r = await repair(db, legiscan)
  assert.deepEqual([r.plans.length, r.skipped, r.failedGroups, db.updates], [0, 3, 0, 0])
}

// Zero or two matching LegiScan sessions: the whole group is skipped, by design.
for (const list of [[regular(1, { year_start: 2023, year_end: 2024 })], [regular(1), regular(2)]]) {
  const db = fakeDb([damaged('CA', 1), damaged('CA', 2)])
  const { legiscan, calls } = fakeLegiscan({ sessions: { CA: list }, lists: { 1: [oldBill(1, 101)], 2: [oldBill(1, 101)] } })
  const r = await repair(db, legiscan)
  assert.deepEqual([r.plans.length, r.skipped, r.failedGroups], [0, 2, 0])
  assert.deepEqual(calls, ['getSessionList CA'])
}

// Another row already holds the old LegiScan id: it keeps it.
{
  const row = damaged('CA', 1)
  const holder = damaged('CA', 1, { session: '2025-2026 Regular Session', legiscan_bill_id: 101, url: 'https://legiscan.com/CA/bill/AB1/2025' })
  const db = fakeDb([row, holder])
  const { legiscan } = fakeLegiscan({ sessions: { CA: [regular(1)] }, lists: { 1: [oldBill(1, 101)] } })
  const r = await repair(db, legiscan)
  assert.deepEqual([r.written, r.errors], [1, 0])
  assert.equal(row.legiscan_bill_id, null)
  assert.equal(row.title, 'Old bill 1')
  assert.equal(holder.legiscan_bill_id, 101)
}

// A row that changed between the read and the write is left alone. A failed write is counted.
{
  const rows = [damaged('CA', 1), damaged('CA', 2)]
  const db = fakeDb(rows)
  const { legiscan } = fakeLegiscan({ sessions: { CA: [regular(1)] }, lists: { 1: [oldBill(1, 101), oldBill(2, 102)] } })
  const { plans } = await planRepairs(db, (await findOverwrittenRows(db)).overwritten, { legiscan, log })
  rows[0].legiscan_bill_id = 555
  db.rows.push(damaged('NY', 7, { legiscan_bill_id: 102 })) // takes the id meanwhile
  assert.deepEqual(await applyRepairs(db, plans, { log }), { written: 0, changedSinceRead: 1, errors: 1 })
  assert.equal(rows[0].title, 'New bill')
  assert.equal(rows[1].title, 'New bill')
}

// One getSessionList per state, one getMasterList per old session, none per row.
{
  const older = { session: '20232024' }
  const db = fakeDb([damaged('CA', 1), damaged('CA', 2), damaged('CA', 3), damaged('CA', 1, older), damaged('CA', 2, older)])
  const { legiscan, calls } = fakeLegiscan({
    sessions: { CA: [regular(1), regular(2, { year_start: 2023, year_end: 2024 })] },
    lists: { 1: [1, 2, 3].map(n => oldBill(n, 100 + n)), 2: [1, 2].map(n => oldBill(n, 200 + n, { url: `https://legiscan.com/CA/bill/AB${n}/2023` })) },
  })
  assert.equal((await repair(db, legiscan)).written, 5)
  assert.deepEqual(calls, ['getSessionList CA', 'getMasterList 1', 'getMasterList 2'])
}

// The same session stored under two strings: its master list is fetched once.
{
  const db = fakeDb([damaged('CA', 1), damaged('CA', 2, { session: '2025-2026 Regular Session' })])
  const { legiscan, calls } = fakeLegiscan({ sessions: { CA: [regular(1)] }, lists: { 1: [oldBill(1, 101), oldBill(2, 102)] } })
  assert.equal((await repair(db, legiscan)).written, 2)
  assert.deepEqual(calls, ['getSessionList CA', 'getMasterList 1'])
}

// An empty answer from LegiScan is a failure to retry, never "nothing to match".
for (const fake of [{ sessions: { CA: [] }, lists: {} }, { sessions: { CA: [regular(1)] }, lists: { 1: [] } }]) {
  const db = fakeDb([damaged('CA', 1)])
  const r = await repair(db, fakeLegiscan(fake).legiscan)
  assert.deepEqual([r.plans.length, r.skipped, r.failedGroups], [0, 0, 1])
}

// A match is written only if the old bill's own URL fits the row: same state,
// and a year the row's session covers. Anything else would swap one wrong bill
// for another.
{
  const row = { jurisdiction: 'CA', session: '20252026' }
  for (const [url, fits] of [
    ['https://legiscan.com/CA/bill/AB1/2025', true],
    ['https://legiscan.com/CA/bill/AB1/2026', true],
    ['https://legiscan.com/CA/bill/AB1/2025/X1', true],
    ['https://legiscan.com/CA/bill/AB1/2024', true], // sources can label a session a year apart
    ['https://legiscan.com/CA/bill/AB1/2027', false],
    ['https://legiscan.com/CA/bill/AB1/2023', false],
    ['https://legiscan.com/NY/bill/AB1/2025', false],
    ['', false], [undefined, false],
  ]) assert.equal(urlFitsSession(url, row), fits, String(url))

  const db = fakeDb([damaged('CA', 1), damaged('CA', 2), damaged('CA', 3)])
  const { legiscan } = fakeLegiscan({ sessions: { CA: [regular(1)] }, lists: { 1: [
    oldBill(1, 101),
    oldBill(2, 102, { url: 'https://legiscan.com/CA/bill/AB2/2027' }),
    oldBill(3, 103, { url: null }),
  ] } })
  const r = await repair(db, legiscan)
  assert.deepEqual([r.written, r.skipped, r.failedGroups], [1, 2, 0])
}

// A database error while reading throws, so the run is recorded as failed.
{
  const db = fakeDb([damaged('CA', 1)])
  db.failReads = true
  await assert.rejects(findOverwrittenRows(db), /read failed/)
}

// The whole run: one state's LegiScan failure leaves the others repaired and the
// job not done; the next run picks up only what is left.
{
  const ca = damaged('CA', 1), ny = damaged('NY', 1)
  const db = fakeDb([ca, ny])
  const caLegiscanId = ca.legiscan_bill_id
  const fake = { sessions: { NY: [regular(2)] }, lists: { 1: [oldBill(1, 101)], 2: [oldBill(1, 201, {}, 'NY')] } }
  const { legiscan, calls } = fakeLegiscan(fake)
  const realFetch = globalThis.fetch
  globalThis.fetch = async url => {
    const { op, key, ...params } = Object.fromEntries(new URL(url).searchParams)
    assert.equal(key, 'test-key')
    try { return Response.json(await legiscan(op, params)) } catch { return new Response('', { status: 500 }) }
  }
  const lines = []
  const run = () => runSessionRepair(db, { apiKey: 'test-key', log: line => lines.push(line) })
  try {
    assert.deepEqual(await run(), {
      found: 2, possible: 0, unreadable: 0, planned: 1, restored: 1, states: ['NY'], skippedNoMatch: 0,
      changedSinceRead: 0, failedGroups: 1, writeErrors: 0, done: false,
    })
    assert.equal(ny.legiscan_bill_id, 201)
    assert.equal(ca.title, 'New bill')

    fake.sessions.CA = [regular(1)]
    calls.length = 0
    const second = await run()
    assert.deepEqual([second.found, second.restored, second.done, second.states], [1, 1, true, ['CA']])
    assert.deepEqual(calls, ['getSessionList CA', 'getMasterList 1'])
  } finally {
    globalThis.fetch = realFetch
  }
  // The log is the only before/after record in production.
  const line = lines.filter(l => l.includes(`restored ${ca.id} `))
  assert.equal(line.length, 1)
  for (const part of ['CA AB 1 [20252026]', String(caLegiscanId), '101']) assert.ok(line[0].includes(part), part)
  assert.ok(!lines.some(l => l.includes('Old bill') || l.includes('test-key')))
}

// Once: not after a finished run, and not after three tries of any kind.
const started = { status: 'started', stats: null }
const failed = { status: 'error', stats: { durationMs: 5 } }
const partial = { status: 'ok', stats: { done: false } }
assert.equal(shouldRunRepair([]), true)
assert.equal(shouldRunRepair([{ status: 'ok', stats: { done: true } }]), false)
assert.equal(shouldRunRepair([started]), true)
assert.equal(shouldRunRepair([failed, partial]), true)
assert.equal(shouldRunRepair([failed, failed, failed]), false)
assert.equal(shouldRunRepair([started, failed, partial]), false)

console.log('session repair: all checks passed')
