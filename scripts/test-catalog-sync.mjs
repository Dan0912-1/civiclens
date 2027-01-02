#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createCatalogMatcher, isSameSession, normalizeLegiScanSession, syncLegiScanCatalog, syncOpenStates } from '../api/billSync.js'
import { overwriteVerdict } from '../api/sessionRepair.js'

const ls = (title, year_start, year_end, extra = {}) => ({ session_title: title, session_name: title, year_start, year_end, special: 0, sine_die: 0, ...extra })
let nextId = 0
const row = (session, legiscan_bill_id = null, extra = {}) => ({ id: `row-${++nextId}`, bill_type: 'ab', bill_number: 1, session, legiscan_bill_id, ...extra })
const matcher = (state, info, rows) => createCatalogMatcher(rows, { state, sessionInfo: info, session: normalizeLegiScanSession(info, state) })
const match = (state, info, rows, id = 900) => matcher(state, info, rows)('ab', 1, id)

const CA27 = ls('2027-2028 Regular Session', 2027, 2028)
const CA25 = ls('2025-2026 Regular Session', 2025, 2026)
const MA25 = ls('194th General Court', 2025, 2026)

// A new session reusing a number is a new bill, whatever else is stored.
assert.equal(match('CA', CA27, [row('20252026 Special Session 1', 100), row('20252026', 101), row('2025-2026 Regular Session', 102)]).action, 'insert')

// Same session, same string.
const same = row('2027-2028 Regular Session', 900)
assert.deepEqual(match('CA', CA27, [row('20252026', 101), same]), { action: 'reuse', row: same })
const sameNoId = row('2027-2028 Regular Session')
assert.deepEqual(match('CA', CA27, [sameNoId]), { action: 'reuse', row: sameNoId })

// Open States-only row, same session under another string. MA's normalizer
// shortens LegiScan's name, so check the raw name against "194th" too.
const ma = row('194th')
assert.deepEqual(match('MA', MA25, [row('193rd'), ma]), { action: 'reuse', row: ma })
assert.deepEqual(createCatalogMatcher([ma], { state: 'MA', sessionInfo: MA25, session: '194th General Court' })('ab', 1, 900), { action: 'reuse', row: ma })
// Every candidate is considered, not the first one stored.
const caNew = row('20272028')
assert.deepEqual(match('CA', CA27, [row('20252026 Special Session 1'), row('20252026'), caNew]), { action: 'reuse', row: caNew })

// Open States-only row from another session.
assert.equal(match('CA', CA27, [row('20252026')]).action, 'insert')
assert.equal(match('CT', ls('2027 Regular Session', 2027, 2027), [row('2026')]).action, 'insert')
assert.equal(match('CA', CA25, [row('20252026 Special Session 1')]).action, 'insert')

// The row carrying this id wins, over a same-session row without one.
const own = row('194th General Court', 900)
assert.deepEqual(match('MA', MA25, [row('194th'), own]), { action: 'reuse', row: own })

// Already overwritten: new id, old session string. It must stay the bill's
// row, since a second row with that id would break UNIQUE(legiscan_bill_id).
// Moving it back to its old bill is the repair script's job.
const corrupted = row('20252026 Special Session 1', 900)
assert.deepEqual(match('CA', CA27, [corrupted]), { action: 'reuse', row: corrupted })

// The natural key is held by a different bill: neither overwrite nor insert.
assert.equal(match('CA', CA27, [row('2027-2028 Regular Session', 555)]).action, 'skip')
// TN's normalizer stores a special session as "114", the regular one's string.
assert.equal(match('TN', ls('114th General Assembly 1st Extraordinary Session', 2025, 2025, { special: 1 }), [row('114')]).action, 'skip')

// Repeats inside one masterlist are handed out once.
const once = matcher('CA', CA27, [])
assert.deepEqual([once('ab', 1, 900), once('ab', 1, 901), once('ab', 2, 900)].map(m => m.action), ['insert', 'skip', 'skip'])

// Session strings across sources.
for (const [state, stored, info, expected] of [
  ['TX', '89R', ls('89th Legislature Regular Session', 2025, 2025), true],
  ['TX', '89R', ls('90th Legislature Regular Session', 2027, 2027), false],
  ['TX', '892', ls('89th Legislature 2nd Special Session', 2025, 2025, { special: 1 }), true],
  ['TX', '891', ls('89th Legislature 2nd Special Session', 2025, 2025, { special: 1 }), false],
  ['TX', '89R', ls('89th Legislature 2nd Special Session', 2025, 2025, { special: 1 }), false],
  ['CA', '20252026 Special Session 1', ls('2025-2026 First Extraordinary Session', 2025, 2026, { special: 1 }), true],
  ['AL', '2026rs', ls('2026 Regular Session', 2026, 2026), true],
  ['KY', '2026RS', ls('2027 Regular Session', 2027, 2027), false],
  ['GA', '2025_26', ls('2025-2026 Regular Session', 2025, 2026), true],
  ['NC', '2025', ls('2025-2026 Session', 2025, 2026), true],
  ['NJ', '222', ls('2026-2027 Regular Session', 2026, 2027), true],
  ['AZ', '57th-2nd-regular', ls('2026 Regular Session', 2026, 2026), true],
  ['AZ', '57th-1st-regular', ls('2026 Regular Session', 2026, 2026), false],
  ['FL', '2026C', ls('2026 Regular Session', 2026, 2026), false],
  ['FL', '', ls('2026 Regular Session', 2026, 2026), false],
]) assert.equal(isSameSession(stored, info, state), expected, `${state} "${stored}" vs "${info.session_name}"`)

// End to end against an in-memory table that enforces the unique keys.
const today = new Date().toISOString().slice(0, 10)
const year = new Date().getUTCFullYear()
const info = ls(`${year}-${year + 1} Regular Session`, year, year + 1)
const oldSession = `${year - 2}${year - 1}`
const table = [
  { id: 'a', jurisdiction: 'CA', bill_type: 'ab', bill_number: 1, session: oldSession, legiscan_bill_id: 11, title: 'Old AB 1', change_hash: 'x' },
  { id: 'b', jurisdiction: 'CA', bill_type: 'ab', bill_number: 2, session: oldSession, legiscan_bill_id: 22, title: 'Overwritten AB 2', change_hash: 'x', status_stage: 'passed_one' },
  { id: 'c', jurisdiction: 'CA', bill_type: 'ab', bill_number: 3, session: `${year}${year + 1}`, legiscan_bill_id: null, title: 'Open States AB 3', change_hash: null, origin_chamber: 'Senate' },
]
const assertUnique = () => {
  for (const key of [r => r.legiscan_bill_id, r => `${r.session}|${r.bill_type}|${r.bill_number}`]) {
    const keys = table.map(key).filter(k => k != null)
    assert.equal(new Set(keys).size, keys.length, 'unique constraint hit')
  }
}
let markFails = false
const supabase = {
  from: () => ({
    select() { return this }, eq() { return this }, order() { return this },
    range: async (from, to) => ({ data: table.slice(from, to + 1).map(r => ({ ...r })), error: null }),
    update(patch) {
      const filters = []
      const q = {
        in(c, v) { filters.push(r => v.includes(r[c])); return q },
        not(c) { filters.push(r => r[c] != null); return q },
        or(f) { assert.equal(f, 'text_fetch_last_error.is.null,text_fetch_last_error.not.like."outdated since %"'); filters.push(r => !r.text_fetch_last_error?.startsWith('outdated since ')); return q },
        then(ok) {
          if (markFails) return Promise.resolve({ error: { message: 'down' } }).then(ok)
          for (const r of table) if (filters.every(f => f(r))) Object.assign(r, patch)
          return Promise.resolve({ error: null }).then(ok)
        },
      }
      return q
    },
    insert: async rows => { table.push(...rows.map((r, i) => ({ id: `n${table.length + i}`, ...r }))); assertUnique(); return { error: null } },
    upsert: async rows => {
      assert.equal(new Set(rows.map(r => r.id)).size, rows.length, 'one row updated twice in a batch')
      assert.ok(rows.every(r => 'origin_chamber' in r), 'a batch upsert nulls a column only some rows carry')
      const shape = r => Object.keys(r).sort().join(',')
      assert.ok(rows.every(r => shape(r) === shape(rows[0])), 'rows in one upsert must carry the same columns, or the missing ones are written as NULL')
      for (const r of rows) Object.assign(table.find(t => t.id === r.id), r)
      assertUnique()
      return { error: null }
    },
  }),
}
const bill = (bill_id, number, title) => ({ bill_id, number, title, change_hash: `h${bill_id}`, last_action_date: today, status: 1 })
const masterlist = { session: info, 0: bill(21, 'AB1', 'New AB 1'), 1: bill(22, 'AB2', 'New AB 2'), 2: bill(23, 'AB3', 'New AB 3'), 3: bill(24, 'AB3', 'Repeat AB 3') }
const realFetch = globalThis.fetch
globalThis.fetch = async () => ({ ok: true, json: async () => ({ status: 'OK', masterlist }) })
try {
  const first = await syncLegiScanCatalog(supabase, 'test', { states: ['CA'] })
  assert.deepEqual([first.totalNew, first.totalUpdated], [1, 2])
  const second = await syncLegiScanCatalog(supabase, 'test', { states: ['CA'] })
  assert.deepEqual([second.totalNew, second.totalUpdated], [0, 0], 'a second run must be a no-op')
} finally {
  globalThis.fetch = realFetch
}
assert.equal(table.find(r => r.id === 'a').title, 'Old AB 1')
assert.equal(table.find(r => r.legiscan_bill_id === 21).session, `${year}-${year + 1} Regular Session`)
assert.equal(table.find(r => r.id === 'c').legiscan_bill_id, 23)
assert.equal(table.length, 4)
assert.equal(table.find(r => r.legiscan_bill_id === 21).origin_chamber, 'House', 'set on insert')
assert.equal(table.find(r => r.id === 'b').origin_chamber, 'House', 'a missing chamber is filled on update')
assert.equal(table.find(r => r.id === 'a').origin_chamber, undefined, 'untouched row')
assert.equal(table.find(r => r.id === 'c').origin_chamber, 'Senate', 'a stored chamber is kept')

// Stages: 'n' (new) and 'c' had none; 'b' was further along than status 1.
assert.equal(table.find(r => r.legiscan_bill_id === 21).status_stage, 'introduced', 'set on insert')
assert.equal(table.find(r => r.id === 'c').status_stage, 'introduced', 'filled on update')
assert.equal(table.find(r => r.id === 'b').status_stage, 'passed_one', 'never moved backward')

// After sine die, signings in the response are stored for as long as the
// session has moved in the last 30 days. Still one LegiScan call per state.
{
  const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
  const closed = { ...info, sine_die: 1 }
  const stage = () => table.find(r => r.id === 'b').status_stage
  const sync = async (lastActionDate, session = closed) => {
    const signed = { ...bill(22, 'AB2', 'New AB 2'), status: 4, change_hash: `s${lastActionDate}`, last_action: 'Signed by the Governor', last_action_date: lastActionDate }
    const effective = { ...bill(21, 'AB1', 'New AB 1'), last_action: 'Effective Date', last_action_date: day(200) }
    let calls = 0
    globalThis.fetch = async () => { calls++; return { ok: true, json: async () => ({ status: 'OK', masterlist: { session, 0: signed, 1: effective } }) } }
    try { await syncLegiScanCatalog(supabase, 'test', { states: ['CA'] }) } finally { globalThis.fetch = realFetch }
    assert.equal(calls, 1)
  }
  await sync(day(-40))
  assert.equal(stage(), 'passed_one', 'a closed session quiet for over 30 days is skipped')
  await sync(day(-20), { ...closed, year_end: year - 2 })
  assert.equal(stage(), 'passed_one', 'a session from before last year is skipped')
  await sync(day(-20))
  assert.equal(stage(), 'enacted', 'signed after sine die')
  assert.equal(table.find(r => r.id === 'b').latest_action, 'Signed by the Governor')
}

// A changed bill keeps its text, marked with the date of the first change, where
// the nightly text step can fetch it again. DC has no URL synthesizer, so a
// LegiScan-only row there is cleared.
{
  const mark = `outdated since ${today}`
  const changed = async (state, hash) => {
    const list = { session: info, 0: { ...bill(91, 'HB1', 'One'), change_hash: hash }, 1: { ...bill(92, 'HB2', 'Two'), change_hash: hash }, 2: { ...bill(93, 'HB3', 'Three'), change_hash: hash } }
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ status: 'OK', masterlist: list }) })
    try { await syncLegiScanCatalog(supabase, 'test', { states: [state] }) } finally { globalThis.fetch = realFetch }
  }
  const rows = (state, source) => [91, 92, 93].map((id, i) => ({
    id: `t${id}`, jurisdiction: state, bill_type: 'hb', bill_number: i + 1, session: `${year}-${year + 1} Regular Session`, legiscan_bill_id: id,
    source, change_hash: 'x', full_text: i === 1 ? null : 'old text', text_fetch_last_error: i === 1 ? 'HTTP 404' : null,
  }))
  const saved = table.splice(0)
  table.push(...rows('NC', 'legiscan'))
  table[2].text_fetch_last_error = 'outdated since 2026-01-05; HTTP 503'
  markFails = true
  await changed('NC', 'y')
  assert.ok(table.every(r => r.change_hash === 'x'), 'a change that could not be marked is seen again next time')
  markFails = false
  await changed('NC', 'y')
  assert.ok(table.every(r => r.change_hash === 'y'))
  assert.deepEqual(table.map(r => [r.full_text, r.text_fetch_last_error]), [['old text', mark], [null, 'HTTP 404'], ['old text', 'outdated since 2026-01-05; HTTP 503']])

  for (const [source, text] of [['openstates', 'old text'], ['legiscan', null]]) {
    table.splice(0, table.length, ...rows('DC', source))
    await changed('DC', 'y')
    assert.equal(table[0].full_text, text, source)
  }
  table.splice(0, table.length, ...saved)
}

// Open States sync: a bill LegiScan stored first is updated, not stored twice.
{
  const TITLE = 'An Act Concerning School Lunch Programs'
  const ls = (id, over = {}) => ({ id, openstates_id: null, legiscan_bill_id: 70, source: 'legiscan', jurisdiction: 'CT', session: '2027 Regular Session', bill_type: 'hb', bill_number: 5, title: TITLE, status_stage: 'passed_one', topics: ['education'], full_text: 'kept', ...over })
  const incoming = (over = {}) => ({ id: 'ocd-bill/1', identifier: 'HB 5', session: '2027', title: TITLE, latest_action_description: 'Referred to committee', versions: [{ links: [{ url: 'https://x.test/a.pdf' }] }], ...over })
  const sync = async (rows, bills) => {
    const calls = { reads: 0, http: 0 }
    const db = { from: () => {
      const filters = []; let patch = null
      const q = {
        select() { calls.reads++; return q },
        update(p) { patch = p; return q },
        eq(c, v) { filters.push(r => r[c] === v); return q },
        in(c, v) { filters.push(r => v.includes(r[c])); return q },
        async upsert(row) {
          const own = rows.find(r => r.openstates_id === row.openstates_id)
          if (own) Object.assign(own, row); else rows.push({ id: `new${rows.length}`, ...row })
          return { error: null }
        },
        then(ok) {
          const hit = rows.filter(r => filters.every(f => f(r)))
          if (patch) for (const r of hit) Object.assign(r, patch)
          return Promise.resolve({ data: hit.map(r => ({ ...r })), error: null }).then(ok)
        },
      }
      return q
    } }
    globalThis.fetch = async () => { calls.http++; return Response.json({ results: bills, pagination: { max_page: 1 } }) }
    try { await syncOpenStates(db, 'test', { states: ['CT'] }) } finally { globalThis.fetch = realFetch }
    return calls
  }

  const rows = [ls('a')]
  const two = [incoming(), incoming({ id: 'ocd-bill/2', identifier: 'HB 6', title: 'An Act Concerning Highway Repairs' })]
  const calls = await sync(rows, two)
  assert.deepEqual(calls, { reads: 1, http: 1 }, 'one lookup for the page, no extra Open States call')
  assert.equal(rows.length, 2)
  const [merged] = rows
  assert.deepEqual([merged.openstates_id, merged.legiscan_bill_id, merged.source, merged.full_text], ['ocd-bill/1', 70, 'openstates', 'kept'])
  assert.equal(merged.session, '2027 Regular Session', 'the page address does not change')
  assert.equal(merged.status_stage, 'passed_one', 'the stage does not move back')
  await sync(rows, two)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].session, '2027 Regular Session', 'nor does it the next night')

  // Anything that may be another bill gets its own row.
  for (const other of [
    { session: '2025 Regular Session' }, { session: '2027 1st Special Session' }, { session: 'unreadable' },
    { title: 'An Act Concerning Highway Repairs' }, { openstates_id: 'ocd-bill/9' }, { bill_type: 'sb' },
  ]) {
    const stored = [ls('a', other)]
    await sync(stored, [incoming()])
    assert.equal(stored.length, 2, JSON.stringify(other))
  }
  // An existing pair is left alone.
  const pair = [ls('a'), ls('b', { openstates_id: 'ocd-bill/1', legiscan_bill_id: null, source: 'openstates', session: '2027' })]
  await sync(pair, [incoming()])
  assert.deepEqual([pair.length, pair[0].openstates_id, pair[1].session], [2, null, '2027'])
}

// Repair detection: only what the stored columns prove.
for (const [jurisdiction, session, urlYear, expected] of [
  ['CA', '20252026 Special Session 1', 2027, 'overwritten'],
  ['CA', '20252026', 2025, 'ok'],
  ['TX', '89R', 2027, 'overwritten'],
  ['TX', '89R', 2025, 'ok'],
  ['MA', '194th', 2025, 'ok'],
  ['AL', '2026rs', 2027, 'overwritten'],
  ['CT', '2026', 2027, 'overwritten'],
  ['MN', '2026', 2025, 'ok'],
  ['NH', '2025', 2026, 'possible'],
  ['VA', '2026', 2027, 'possible'],
  ['VA', '2025', 2026, 'overwritten'],
  ['FL', '2026C', 2027, 'overwritten'],
  ['FL', '2026 C-1', 2027, 'unreadable'],
]) assert.equal(overwriteVerdict({ jurisdiction, session, legiscan_bill_id: 1, url: `https://legiscan.com/${jurisdiction}/bill/AB1/${urlYear}` }), expected, `${jurisdiction} ${session} /${urlYear}`)
assert.equal(overwriteVerdict({ jurisdiction: 'CA', session: '20252026', legiscan_bill_id: 1, url: 'https://legiscan.com/CA/bill/AB1/2027/X1' }), 'overwritten')
assert.equal(overwriteVerdict({ jurisdiction: 'CA', session: '20252026', legiscan_bill_id: 1, url: 'https://openstates.org/ca/bills/20252026/AB1/', latest_action_date: '2027-01-01' }), 'ok')

console.log('✓ catalog sync session-matching tests passed')
