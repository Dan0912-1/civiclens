#!/usr/bin/env node
import assert from 'node:assert/strict'
import {
  currentFederalCongress,
  previousCongressToSync,
  congressFromLegiscanUrl,
  federalBillCongress,
  PREVIOUS_CONGRESS_SYNC_DAYS,
} from '../api/federalCongress.js'
import { endedCongressStatus, SIGNING_WINDOW_DAYS } from '../src/lib/billStage.js'
import { computeScore } from '../api/billRanker.js'
import { buildBillView } from '../api/billBrowse.js'
import { renderBillHtml, renderStateBillHtml } from '../api/billRenderer.js'
import { syncCongressGov, congressSyncSince, openStatesSyncSince, refreshHotBillTexts, runDailySync } from '../api/billSync.js'

// Local-time dates, matching how the helpers read the clock.
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h)

// LegiScan search-hit url → the bill's Congress
const url = year => `https://legiscan.com/US/bill/HB11491/${year}`
assert.equal(congressFromLegiscanUrl(url(2025), 120), 119)
assert.equal(congressFromLegiscanUrl(url(2026), 120), 119)
assert.equal(congressFromLegiscanUrl(url(2027), 119), 120)
assert.equal(congressFromLegiscanUrl(`${url(2025)}?x=1`, 120), 119)
for (const bad of ['', undefined, 'not a url', 'https://legiscan.com/US/bill/HB2025', url('abcd'), url('0001')]) {
  assert.equal(congressFromLegiscanUrl(bad, 120), 120, `fallback for ${bad}`)
}

// Bill detail: LegiScan session, then route param, then today's Congress
const bill = { session: { session_id: 2199, year_start: 2025, year_end: 2026 } }
assert.equal(federalBillCongress(bill, '120', 121), 119)
assert.equal(federalBillCongress({}, '119', 120), 119)
assert.equal(federalBillCongress({ session: {} }, '119', 120), 119)
for (const bad of ['0', '-1', 'abc', '119abc', '', undefined]) {
  assert.equal(federalBillCongress({}, bad, 120), 120, `fallback for ${bad}`)
}

// Turnover and the 60-day window
assert.equal(currentFederalCongress(at(2027, 1, 2)), 119)
assert.equal(previousCongressToSync(at(2027, 1, 2)), null)
for (const day of [at(2027, 1, 3, 0), at(2027, 2, 1), at(2027, 3, 3, 23)]) {
  assert.equal(currentFederalCongress(day), 120)
  assert.equal(previousCongressToSync(day), 119)
}
assert.equal(previousCongressToSync(at(2027, 3, 4, 0)), null)
assert.equal(previousCongressToSync(at(2027, 6, 1)), null)
assert.equal(previousCongressToSync(at(2028, 1, 10)), null)

// ── Bills whose Congress has ended ──
// The 119th ends at noon Eastern on Jan 3, 2027 = 17:00 UTC.
const jan2 = Date.UTC(2027, 0, 2, 17)
const beforeNoon = Date.UTC(2027, 0, 3, 16, 59)
const noon = Date.UTC(2027, 0, 3, 17)
const inWindow = Date.UTC(2027, 1, 1)
const afterWindow = Date.UTC(2027, 2, 5)
const ended = (over, now) => endedCongressStatus({ congress: 119, type: 'hr', stage: 'in_committee', latestAction: 'Referred to the House Committee on Ways and Means.', ...over }, now)
const DIED = 'Did not pass before the 119th Congress ended'

assert.equal(SIGNING_WINDOW_DAYS, PREVIOUS_CONGRESS_SYNC_DAYS)
for (const now of [jan2, beforeNoon]) {
  for (const stage of ['introduced', 'in_committee', 'passed_one', 'passed_both']) assert.equal(ended({ stage }, now), null)
}
for (const now of [noon, inWindow, afterWindow]) {
  for (const stage of ['introduced', 'in_committee', 'floor_vote', 'passed_one']) {
    const s = ended({ stage }, now)
    assert.equal(s.label, DIED)
    assert.equal(s.dead, true)
    assert.equal(s.outcomes.passes, 'If it had passed')
  }
  // Outcomes that stand, and things that aren't an ended federal bill
  for (const stage of ['enacted', 'vetoed', 'failed', '', null, 'bogus']) assert.equal(ended({ stage }, now), null)
  for (const congress of [120, '120', 0, null, undefined, 'abc']) assert.equal(ended({ congress }, now), null)
  // An adopted resolution did pass; one still in committee didn't.
  assert.equal(ended({ type: 'sres', stage: 'passed_one' }, now), null)
  assert.equal(ended({ type: 'hconres', stage: 'passed_both' }, now), null)
  assert.equal(ended({ type: 'sres' }, now).label, DIED)
  assert.equal(ended({ type: 'hconres', stage: 'passed_one' }, now).label, DIED)
}
// Passed both chambers: may still be signed in the window, never "did not pass"
const presented = { stage: 'passed_both', textVersion: 'Enrolled Bill', latestAction: 'Presented to President.' }
assert.equal(ended(presented, noon), null)
assert.equal(ended(presented, inWindow), null)
assert.equal(ended(presented, afterWindow).label, 'Did not become law in the 119th Congress')
// In different versions: no longer "pending in the House", not called dead
const amended = { stage: 'passed_both', textVersion: 'Engrossed Amendment Senate', latestAction: 'Message on Senate action sent to the House.' }
assert.equal(ended(amended, beforeNoon), null)
assert.deepEqual([ended(amended, noon).dead, ended(amended, noon).label], [false, 'Passed both chambers in different versions'])
assert.equal(ended(amended, afterWindow).dead, true)
// A last action that can follow the second chamber's vote: wait for the sync
const reconsider = { stage: 'passed_one', type: 's', latestAction: 'Motion to reconsider laid on the table Agreed to without objection.' }
assert.equal(ended(reconsider, inWindow), null)
assert.equal(ended(reconsider, afterWindow).label, DIED)
assert.equal(ended({ congress: 121 }, Date.UTC(2031, 0, 4)).label, 'Did not pass before the 121st Congress ended')

// Surfaces that read the clock themselves
const realNow = Date.now
try {
  const row = { jurisdiction: 'US', session: '119', congress_bill_id: '119-hr-7', bill_type: 'hr', bill_number: 7, title: 'Test Act', topics: ['education'], full_text: true, text_word_count: 600, status_stage: 'in_committee', latest_action: 'Referred to the Subcommittee on Health.', latest_action_date: '2026-12-20', origin_chamber: 'House' }
  const law = { ...row, status_stage: 'enacted', latest_action: 'Became Public Law No: 119-99.' }
  const html = bill => renderBillHtml({ congress: '119', type: 'hr', number: '7', bill })
  Date.now = () => jan2
  const stateBill = { ...row, jurisdiction: 'CT', bill_type: 'hb' }
  const before = { dead: computeScore(row), law: computeScore(law), state: computeScore(stateBill) }
  assert.equal(buildBillView(row).statusLabel, 'In committee')
  assert.match(html(row), /Status: In committee/)
  Date.now = () => noon
  assert.equal(computeScore(row), before.dead - 25, 'no recency for a bill that died with its Congress')
  assert.equal(computeScore(law), before.law)
  assert.equal(computeScore({ ...row, session: '120' }), before.dead)
  assert.equal(computeScore(stateBill), before.state)
  const view = buildBillView(row)
  assert.deepEqual([view.statusLabel, view.statusStage], [DIED, 'in_committee'], 'the label changes, the stage does not')
  assert.match(html(row), new RegExp(`Status: ${DIED}`))
  assert.match(html(law), /Status: Signed into law/)
  assert.match(renderStateBillHtml({ state: 'ct', session: '2026', type: 'hb', number: '7', row: { ...row, jurisdiction: 'CT', session: '2026', bill_type: 'hb' } }), /Status: In committee/)
} finally {
  Date.now = realNow
}

// A listed bill with no url gets the congress.gov page for its type, with the
// right ordinal ("121st", not "121th").
{
  const realFetch = globalThis.fetch
  const pages = [[
    { type: 'HR', number: '1', title: 'One', updateDate: '2029-01-10' },
    { type: 'SJRES', number: '2', title: 'Two', updateDate: '2029-01-10' },
    { type: 'HCONRES', number: '3', title: 'Three', updateDate: '2029-01-10' },
  ], []]
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ bills: pages.shift() || [] }) })
  const urls = []
  const supabase = {
    from: () => ({
      select: () => ({ in: async () => ({ data: [] }) }),
      upsert: async (row) => { urls.push(row.url); return {} },
    }),
  }
  try {
    await syncCongressGov(supabase, 'test-key', { congress: 121, since: '2029-01-01', metadataOnly: true })
  } finally {
    globalThis.fetch = realFetch
  }
  assert.deepEqual(urls, [
    'https://www.congress.gov/bill/121st-congress/house-bill/1',
    'https://www.congress.gov/bill/121st-congress/senate-joint-resolution/2',
    'https://www.congress.gov/bill/121st-congress/house-concurrent-resolution/3',
  ])
}

// The nightly list starts a day before the last good run, 14 days back at most.
{
  const DAY = 86400000
  const now = Date.UTC(2027, 0, 20, 5)
  const day = n => new Date(now - n * DAY).toISOString().slice(0, 10)
  const asked = []
  // job_runs answers with `lastOk`; the other tables are empty and take writes.
  const db = (lastOk, error = null) => ({
    from: table => {
      const q = new Proxy({}, {
        get: (_, name) => {
          if (name === 'maybeSingle') return async () => ({ data: lastOk ? { started_at: lastOk } : null, error })
          if (name === 'then') return ok => ok({ data: [], error: null })
          return (...args) => { if (table === 'job_runs') asked.push([name, ...args]); return q }
        },
      })
      return q
    },
  })
  const at = n => new Date(now - n * DAY).toISOString()
  assert.equal(await congressSyncSince(db(at(1)), now), day(2), 'a normal night')
  assert.ok(asked.some(c => c.join() === 'eq,job_name,daily_sync') && asked.some(c => c.join() === 'eq,status,ok'))
  assert.equal(await congressSyncSince(db(at(3)), now), day(4), 'two nights missed')
  assert.equal(await congressSyncSince(db(at(40)), now), day(14))
  assert.equal(await congressSyncSince(db(null), now), day(14))
  assert.equal(await congressSyncSince(db(null, { message: 'no table' }), now), day(14))
  assert.equal(await congressSyncSince({ from() { throw new Error('down') } }, now), day(14))

  // Open States: from the last good run's own day, 3 days back at most.
  assert.equal(await openStatesSyncSince(db(at(1)), now), day(1), 'a normal night asks for no more than before')
  assert.equal(await openStatesSyncSince(db(at(2)), now), day(2), 'one night missed')
  assert.equal(await openStatesSyncSince(db(at(9)), now), day(3))
  assert.equal(await openStatesSyncSince(db(at(0)), now), day(1))
  assert.equal(await openStatesSyncSince(db(null, { message: 'no table' }), now), day(3))

  // A failed list page is an error, and the text and summary steps still run.
  const realFetch = globalThis.fetch
  const reads = []
  const logged = db(new Date(Date.now() - 5 * DAY).toISOString())
  const counting = { from: table => { reads.push(table); return logged.from(table) } }
  const bill = updateDate => ({ type: 'HR', number: '1', title: 'One', updateDate })
  const edge = new Date(Date.now() - 5.5 * DAY).toISOString().slice(0, 10)
  let pages = 0
  try {
    globalThis.fetch = async () => new Response('', { status: 503 })
    await assert.rejects(syncCongressGov(counting, 'test-key', { congress: 119, since: '2027-01-01' }), /HTTP 503 at offset 0/)
    assert.ok(reads.length >= 4, 'text and summary lookups ran')
    await assert.rejects(syncCongressGov(counting, 'test-key', { congress: 119, since: '2027-01-01', metadataOnly: true }), /HTTP 503/)
    const failed = await runDailySync(logged, { congressApiKey: 'test-key', congress: 120, previousCongress: 119 })
    assert.match(failed.congress.error, /congress 120/)
    assert.match(failed.previousCongress.error, /congress 119/)

    // runDailySync passes the start date on: a 5-day-old update is still synced.
    globalThis.fetch = async () => { pages++; return Response.json({ bills: [bill(edge), bill('2020-01-01')] }) }
    const ok = await runDailySync(logged, { congressApiKey: 'test-key', congress: 120 })
    assert.deepEqual([ok.congress.synced, pages], [1, 1])

    // And to Open States, whose failed states end up in the stats.
    const asked = []
    globalThis.fetch = async url => {
      const q = new URL(url).searchParams
      asked.push([q.get('jurisdiction'), q.get('updated_since')])
      if (q.get('jurisdiction') === 'Utah') throw new Error('timed out')
      return q.get('jurisdiction') === 'Texas' ? new Response('quota', { status: 429 }) : Response.json({ results: [], pagination: { max_page: 1 } })
    }
    const states = await runDailySync(logged, { openStatesApiKey: 'test-key', states: ['CT', 'TX', 'UT'] })
    const since = new Date(Date.now() - 3 * DAY).toISOString().slice(0, 10)
    assert.deepEqual(asked, [['Connecticut', since], ['Texas', since], ['Utah', since]])
    assert.deepEqual(states.openstates, { synced: 0, calls: 2, failedStates: { TX: 'HTTP 429', UT: 'timed out' } })
  } finally {
    globalThis.fetch = realFetch
  }
}

// The nightly text check: bills with text and recent action, least recently
// checked first, downloading only a version we don't have.
{
  const ago = days => new Date(Date.now() - days * 86400000).toISOString()
  const row = (n, over = {}) => ({
    id: n, jurisdiction: 'US', session: '119', bill_type: 'hr', bill_number: n, full_text: 'old', text_word_count: 1,
    text_version: 'Introduced in House', latest_action_date: ago(10).slice(0, 10), text_refreshed_at: ago(3), pinned_classroom_count: 0, ...over,
  })
  const rows = [
    row(1),
    row(2, { text_refreshed_at: null, text_version: 'Engrossed in House' }),
    row(3, { text_refreshed_at: ago(9) }),
    row(4, { text_refreshed_at: ago(0.1) }),
    row(5, { latest_action_date: ago(50).slice(0, 10) }),
    row(6, { full_text: null }),
    row(7, { latest_action_date: ago(60).slice(0, 10), pinned_classroom_count: 2 }),
    row(8, { jurisdiction: 'CT' }),
    row(9, { text_refreshed_at: ago(8) }),
    row(10, { text_refreshed_at: ago(7) }),
    row(11, { text_refreshed_at: ago(6), text_version: 'Engrossed in House', text_word_count: 0 }),
    row(12, { text_refreshed_at: ago(5) }),
    row(13, { text_refreshed_at: ago(4) }),
  ]
  const db = { from: () => {
    const filters = [], orders = []
    let patch = null, max = Infinity
    const q = {
      select() { return q }, update(p) { patch = p; return q }, limit(n) { max = n; return q },
      eq(c, v) { filters.push(r => r[c] === v); return q },
      gt(c, v) { filters.push(r => r[c] > v); return q },
      gte(c, v) { filters.push(r => r[c] >= v); return q },
      not(c) { filters.push(r => r[c] != null); return q },
      order(c, o) { orders.push([c, o]); return q },
      then(ok) {
        const hit = rows.filter(r => filters.every(f => f(r)))
        if (patch) for (const r of hit) Object.assign(r, patch)
        hit.sort((a, b) => {
          for (const [c, o] of orders) {
            if (a[c] === b[c]) continue
            if (a[c] == null || b[c] == null) return (a[c] == null) === !!o.nullsFirst ? -1 : 1
            return (a[c] < b[c] ? -1 : 1) * (o.ascending ? 1 : -1)
          }
          return 0
        })
        return Promise.resolve({ data: hit.slice(0, max).map(r => ({ ...r })), error: null }).then(ok)
      },
    }
    return q
  } }
  const text = `<pre>${'Be it enacted by the Senate and House. '.repeat(10)}</pre>`
  const formats = [{ type: 'PDF', url: 'https://www.congress.gov/x.pdf' }, { type: 'Formatted Text', url: 'https://www.congress.gov/x.htm' }]
  const special = { 9: [], 10: 503, 12: [{ type: 'Enrolled Bill', formats: formats.slice(0, 1) }], 13: [{ type: 'Enrolled Bill', formats: [{ type: 'Formatted Text', url: 'https://www.congress.gov/gone.htm' }] }] }
  let asked = [], downloads = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async url => {
    const n = url.match(/api\.congress\.gov\/v3\/bill\/119\/hr\/(\d+)\/text/)?.[1]
    if (!n) { downloads.push(url); return url.includes('gone') ? new Response('', { status: 404 }) : new Response(text) }
    asked.push(Number(n))
    const versions = special[n] ?? [{ type: 'Engrossed in House', formats }, { type: 'Introduced in House', formats }]
    return versions === 503 ? new Response('', { status: 503 }) : Response.json({ textVersions: versions })
  }
  const before = new Map(rows.map(r => [r.id, r.text_refreshed_at]))
  try {
    const r = await refreshHotBillTexts(db, 'test-key', { pauseMs: 0 })
    assert.deepEqual(asked, [7, 2, 3, 9, 10, 11, 12, 13, 1], 'pinned first, then never checked, then oldest check')
    assert.deepEqual(r, { checked: 7, refreshed: 4, stoppedForTime: false })
    assert.equal(downloads.length, 5)
    assert.deepEqual(rows.filter(b => b.full_text?.startsWith('Be it enacted')).map(b => b.id), [1, 3, 7, 11])
    assert.equal(rows[0].text_version, 'Engrossed in House')
    // 10 and 13 failed: same text, and still at the front of the line.
    assert.deepEqual(rows.filter(b => b.text_refreshed_at === before.get(b.id)).map(b => b.id), [4, 5, 6, 8, 10, 13])
    assert.deepEqual([rows[11].full_text, rows[11].text_version], ['old', 'Introduced in House'], 'PDF only: the old text stays')

    asked = []; downloads = []
    await refreshHotBillTexts(db, 'test-key', { pauseMs: 0 })
    assert.deepEqual(asked, [10, 13], 'nothing is checked twice in a night')

    for (const b of rows) b.text_refreshed_at = ago(1)
    rows[2].text_refreshed_at = ago(2)
    asked = []; downloads = []
    await refreshHotBillTexts(db, 'test-key', { pauseMs: 0, maxFederal: 1 })
    assert.deepEqual([asked, downloads], [[7, 3], []], 'a version we hold is not downloaded again')
    assert.deepEqual(await refreshHotBillTexts(db, 'test-key', { pauseMs: 0, maxMs: 0 }), { checked: 0, refreshed: 0, stoppedForTime: true })
  } finally {
    globalThis.fetch = realFetch
  }
}

console.log('✓ federal Congress turnover tests passed')
