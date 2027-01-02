#!/usr/bin/env node
// The nightly state-text backfill (api/billSync.js) must not wait on the same
// unreachable legislature host, or ask a spent Open States quota, bill after
// bill. In-memory bills table and a stubbed fetch: no database, no network
// (one case talks to a server on 127.0.0.1).
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { backfillStateTexts, builtTextLinks, copyTextFromTwin, extractTextFromHtml, fetchBillText, hasBillWording, looksLikeErrorPage, parseSessionString, runDailySync, STATE_NAMES, URL_SYNTHESIZERS } from '../api/billSync.js'

process.env.OPENSTATES_API_KEY = 'test-key'
delete process.env.LEGISCAN_API_KEY
console.log = () => {}
console.error = () => {}

// States with no URL synthesizer go straight to Open States.
for (const s of ['ZA', 'ZB', 'ZC']) {
  assert.equal(URL_SYNTHESIZERS[s], undefined)
  STATE_NAMES[s] = s // the queue is read state by state
}

// Only the query-builder calls the backfill makes. db.twinQueries counts the
// lookups for a bill's other row.
function fakeDb(rows) {
  const db = { rows, twinQueries: 0 }
  db.from = table => {
    assert.equal(table, 'bills')
    const filters = [], orders = []
    let patch = null, range = null, max = null, cols = null
    const run = () => {
      let hit = rows.filter(r => filters.every(f => f(r)))
      if (patch && db.failTextWrites && patch.full_text) return { data: null, error: { message: 'write failed' } }
      if (patch) for (const r of hit) Object.assign(r, patch)
      hit = [...hit].sort((a, b) => {
        for (const [c, asc] of orders) if (a[c] !== b[c]) return (a[c] < b[c] ? -1 : 1) * (asc ? 1 : -1)
        return 0
      })
      if (range) hit = hit.slice(range[0], range[1] + 1)
      if (max != null) hit = hit.slice(0, max)
      return { data: hit.map(r => (cols ? Object.fromEntries(cols.map(c => [c, r[c]])) : { ...r })), error: null }
    }
    const q = {
      select(c) { cols = c.split(', '); return q },
      update(p) { patch = p; return q },
      eq(c, v) { filters.push(r => r[c] === v); return q },
      neq(c, v) { db.twinQueries++; filters.push(r => r[c] !== v); return q },
      in(c, v) { filters.push(r => v.includes(r[c])); return q },
      gte(c, v) { filters.push(r => r[c] != null && r[c] >= v); return q },
      lt(c, v) { filters.push(r => r[c] != null && r[c] < v); return q },
      like(c, v) { assert.match(v, /^[^%]+%$/); filters.push(r => !!r[c]?.startsWith(v.slice(0, -1))); return q },
      limit(n) { max = n; return q },
      is(c, v) { filters.push(r => (r[c] ?? null) === v); return q },
      not(c, op, v) { assert.deepEqual([op, v], ['is', null]); filters.push(r => r[c] != null); return q },
      order(c, { ascending }) { orders.push([c, ascending]); return q },
      range(a, b) { range = [a, b]; return q },
      async maybeSingle() { const { data, error } = run(); return { data: data[0] ?? null, error } },
      then(ok, fail) { return Promise.resolve().then(run).then(ok, fail) },
    }
    return q
  }
  return db
}

// Rows come back in the order they are made (updated_at descending).
let nextId = 1
const bill = (jurisdiction, over = {}) => {
  const id = nextId++
  return {
    id, openstates_id: `ocd-bill/${id}`, jurisdiction, bill_type: 'hb', bill_number: id, session: '2025',
    source: 'openstates', title: `Bill ${id}`, subjects: [], topics: ['education'], full_text: null,
    text_fetch_attempts: 0, text_fetch_last_at: null, updated_at: 1e6 - id, ...over,
  }
}
const bills = (jurisdiction, n) => Array.from({ length: n }, () => bill(jurisdiction))
const untouched = b => b.full_text === null && b.text_fetch_attempts === 0 && b.text_fetch_last_at === null

const BILL_TEXT = `<html><body><p>${'Be it enacted by the legislature. '.repeat(20)}</p></body></html>`
const page = () => new Response(BILL_TEXT, { headers: { 'content-type': 'text/html' } })
const connectTimeout = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }) }
const pdf = host => ({ url: `https://${host}/bill.pdf`, mediaType: 'application/pdf' })
const html = host => ({ url: `https://${host}/bill.htm`, mediaType: 'text/html' })

// links(bill) → one version's links; hosts: host → () => Response or throw.
// gql / rest override the two Open States answers.
function stubFetch({ rows, links = () => [], hosts = {}, gql, rest }) {
  const calls = { gql: 0, rest: 0, restIds: [], host: {} }
  const versions = id => [{ links: links(rows.find(r => r.openstates_id === id)) }]
  globalThis.fetch = async (url, opts) => {
    const u = new URL(url)
    if (u.host === 'openstates.org') {
      calls.gql++
      const id = opts.body.match(/ocd-bill\/\d+/)[0]
      return gql ? gql(id) : Response.json({ data: { bill: { versions: versions(id) } } })
    }
    if (u.host === 'v3.openstates.org') {
      calls.rest++
      const id = decodeURIComponent(u.pathname.split('/bills/')[1])
      calls.restIds.push(id)
      return rest ? rest(id) : Response.json({ versions: versions(id) })
    }
    calls.host[u.host] = (calls.host[u.host] || 0) + 1
    assert.ok(hosts[u.host], `unexpected fetch: ${url}`)
    return hosts[u.host](url)
  }
  return calls
}
const HOSTS = { 'dead.test': connectTimeout, 'ok.test': page }
const byState = b => [html(b.jurisdiction === 'ZA' ? 'dead.test' : 'ok.test')]
const backfill = (rows, options = {}) => backfillStateTexts(fakeDb(rows), 'test-key', { limit: 100, pauseMs: 0, ...options })

// Dead host: three failures in all, then the rest of the state costs nothing.
{
  const rows = [...bills('ZA', 10), ...bills('ZB', 3)]
  const calls = stubFetch({ rows, links: byState, hosts: HOSTS })
  const r = await backfill(rows)
  assert.equal(calls.host['dead.test'], 3)
  // Bill 1 tries the link twice (GraphQL, then REST); bill 2 trips the host.
  assert.equal(calls.gql, 2 + 3)
  assert.equal(calls.rest, 2)
  assert.deepEqual(rows.slice(0, 2).map(b => b.text_fetch_attempts), [1, 1])
  assert.match(rows[0].text_fetch_last_error, /UND_ERR_CONNECT_TIMEOUT dead\.test/)
  assert.match(rows[1].text_fetch_last_error, /skipped dead\.test \(unreachable this run\)/)
  assert.ok(rows.slice(2, 10).every(untouched))
  assert.ok(rows.slice(10).every(b => b.full_text?.includes('Be it enacted')))
  assert.deepEqual(r, { synced: 3, fromTwin: 0, calls: 5, rateLimited: false, skippedDeadHost: 8, skippedRestSpent: 0, stoppedForTime: false, unreachable: [{ state: 'ZA', host: 'dead.test', reason: 'UND_ERR_CONNECT_TIMEOUT', skipped: 8 }] })

  // Nothing is remembered between runs.
  const again = stubFetch({ rows, links: byState, hosts: HOSTS })
  await backfill(rows)
  assert.equal(again.host['dead.test'], 3)
}

// Two states on one dead host are both reported, most skipped first. No dead
// host, nothing reported.
{
  const rows = [...bills('ZA', 5), ...bills('ZC', 7)]
  stubFetch({ rows, links: () => [html('dead.test')], hosts: HOSTS })
  const r = await backfill(rows)
  assert.deepEqual(r.unreachable.map(u => [u.state, u.host, u.reason]), [
    ['ZC', 'dead.test', 'UND_ERR_CONNECT_TIMEOUT'],
    ['ZA', 'dead.test', 'UND_ERR_CONNECT_TIMEOUT'],
  ])
  assert.equal(r.unreachable.reduce((n, u) => n + u.skipped, 0), r.skippedDeadHost)
  assert.deepEqual(r.unreachable.map(u => u.skipped), [6, 3])

  const fine = bills('ZB', 3)
  stubFetch({ rows: fine, links: byState, hosts: HOSTS })
  assert.deepEqual((await backfill(fine)).unreachable, [])
}

// Skipped bills don't use up the limit; tried ones do.
{
  const rows = [...bills('ZA', 10), ...bills('ZB', 5)]
  stubFetch({ rows, links: byState, hosts: HOSTS })
  const r = await backfill(rows, { limit: 5 })
  assert.equal(r.calls, 5)
  assert.equal(r.synced, 3)
  assert.equal(r.skippedDeadHost, 1) // the states take turns: the limit came next
  assert.ok(rows.slice(13).every(untouched))
}

// An error page is still an answer: it resets the count and never trips a host.
{
  const rows = bills('ZA', 4)
  let n = 0
  const calls = stubFetch({
    rows, links: () => [html('flaky.test')],
    hosts: { 'flaky.test': () => (++n % 3 === 0 ? new Response('no', { status: 503 }) : connectTimeout()) },
  })
  const r = await backfill(rows)
  assert.equal(calls.host['flaky.test'], 8)
  assert.equal(r.skippedDeadHost, 0)
  assert.ok(rows.every(b => b.text_fetch_attempts === 1))
}

// Headers followed by a stalled body is not an answer.
{
  const rows = bills('ZA', 5)
  const stalled = () => new Response(new ReadableStream({ start(c) { c.error(new DOMException('timed out', 'TimeoutError')) } }))
  const calls = stubFetch({ rows, links: () => [html('stall.test')], hosts: { 'stall.test': stalled } })
  await backfill(rows)
  assert.equal(calls.host['stall.test'], 3)
}

// One dead link among good ones: the state keeps going, without the dead host.
{
  const rows = bills('ZA', 6)
  const calls = stubFetch({ rows, links: () => [pdf('dead.test'), html('ok.test')], hosts: HOSTS })
  const r = await backfill(rows)
  assert.equal(r.synced, 6)
  assert.equal(r.skippedDeadHost, 0)
  assert.equal(calls.host['dead.test'], 3)
}

// Loose-TLS retry: an HTTP error is an answer, a refused connection isn't.
{
  const certError = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } }) }
  const server = createServer((req, res) => { res.statusCode = 404; res.end() })
  await new Promise(ok => server.listen(0, '127.0.0.1', ok))
  const host = `127.0.0.1:${server.address().port}`
  const links = () => [{ url: `http://${host}/bill.htm`, mediaType: 'text/html' }]

  let rows = bills('ZA', 4)
  let calls = stubFetch({ rows, links, hosts: { [host]: certError } })
  await backfill(rows)
  assert.equal(calls.host[host], 8)

  server.closeAllConnections()
  await new Promise(ok => server.close(ok))
  rows = bills('ZA', 4)
  calls = stubFetch({ rows, links, hosts: { [host]: certError } })
  const r = await backfill(rows)
  assert.equal(calls.host[host], 3)
  assert.deepEqual(r.unreachable.map(u => [u.state, u.host]), [['ZA', host]])
  assert.match(r.unreachable[0].reason, /ECONNREFUSED/)
}

// REST 429: no second REST call, no strike, and states that need REST are skipped.
{
  const rows = [...bills('ZA', 4), ...bills('ZC', 3), ...bills('ZB', 3)]
  const calls = stubFetch({
    rows, hosts: HOSTS, links: b => (b.jurisdiction === 'ZB' ? [html('ok.test')] : []),
    rest: () => new Response('', { status: 429 }),
  })
  const r = await backfill(rows)
  assert.deepEqual(calls.restIds, [rows[0].openstates_id])
  assert.equal(calls.gql, 1 + 1 + 3)
  assert.equal(r.skippedRestSpent, 3 + 2)
  assert.equal(r.skippedDeadHost, 0)
  assert.equal(r.synced, 3)
  assert.equal(r.rateLimited, false)
  assert.ok(rows.slice(0, 7).every(untouched))
}

// GraphQL 429 on top of a spent REST quota still ends the run.
{
  const rows = [bill('ZA'), bill('ZB'), bill('ZC')]
  const calls = stubFetch({
    rows,
    gql: id => (id === rows[0].openstates_id ? Response.json({ data: { bill: { versions: [] } } }) : new Response('', { status: 429 })),
    rest: () => new Response('', { status: 429 }),
  })
  const r = await backfill(rows)
  assert.equal(r.rateLimited, true)
  assert.equal(calls.rest, 1)
  assert.equal(calls.gql, 2)
  assert.ok(rows.every(untouched))
}

// maxMs stops the loop between bills.
{
  const rows = bills('ZB', 20)
  const calls = stubFetch({
    rows, links: byState,
    hosts: { 'ok.test': async () => { await new Promise(ok => setTimeout(ok, 30)); return page() } },
  })
  const r = await backfill(rows, { maxMs: 50 })
  assert.equal(r.stoppedForTime, true)
  assert.ok(r.synced >= 1 && r.synced < 20, `synced ${r.synced}`)
  assert.equal(calls.gql, r.synced)
}

// Without a run context (a student opening a bill) nothing is remembered.
{
  const rows = bills('ZA', 5)
  const calls = stubFetch({ rows, links: byState, hosts: HOSTS })
  for (const b of rows) assert.equal(await fetchBillText(fakeDb(rows), b, { allowLegiscan: false }), null)
  assert.equal(calls.host['dead.test'], 10)
  assert.ok(rows.every(b => b.text_fetch_attempts === 1))

  const spent = stubFetch({ rows, rest: () => new Response('', { status: 429 }) })
  for (const b of rows) assert.equal(await fetchBillText(fakeDb(rows), b), null)
  assert.equal(spent.rest, 5)
  assert.ok(rows.every(b => b.text_fetch_attempts === 1))

  const [good] = bills('ZB', 1)
  stubFetch({ rows: [good], links: byState, hosts: HOSTS })
  assert.match(await fetchBillText(fakeDb([good]), good), /Be it enacted/)
  assert.match(good.full_text, /Be it enacted/)
}

// A bill whose other row already has the text gets a copy, with no request.
const TITLE = 'An Act relating to school lunch programs'
const STORED = 'Be it enacted that every school serve lunch. '.repeat(10)
const pair = (own = {}, other = {}, jurisdiction = 'ZB') => {
  const mine = bill(jurisdiction, { title: TITLE, ...own })
  const twin = bill(jurisdiction, {
    bill_number: mine.bill_number, source: 'legiscan', openstates_id: null, full_text: STORED,
    title: TITLE, text_version: 'Introduced', ...other,
  })
  return [mine, twin]
}
{
  // Punctuation and case don't matter in titles.
  const rows = pair({}, { title: 'AN ACT, relating to school-lunch programs.' })
  Object.assign(rows[0], { text_fetch_attempts: 2, text_fetch_last_error: 'HTTP 503', topics: [] })
  const calls = stubFetch({ rows })
  const r = await backfill(rows)
  assert.deepEqual([r.synced, r.fromTwin, r.calls], [1, 1, 0])
  assert.deepEqual([calls.gql, calls.rest, calls.host], [0, 0, {}])
  assert.equal(rows[0].full_text, STORED)
  assert.equal(rows[0].text_version, 'Introduced')
  assert.equal(rows[0].text_word_count, STORED.split(/\s+/).length)
  assert.deepEqual([rows[0].text_fetch_attempts, rows[0].text_fetch_last_error], [0, null])
  assert.ok(rows[0].topics.includes('education'))
}

// Anything that may be a different bill is fetched as before.
for (const [own, other] of [
  [{}, { title: 'An Act relating to highway maintenance' }],
  [{}, { source: 'openstates' }],
  [{ session: '2025-2026 Regular Session' }, { session: '2027' }],
  [{ title: 'School Lunch' }, { title: 'School Lunch' }],
  [{}, { full_text: 'too short' }],
]) {
  const rows = pair(own, other)
  const db = fakeDb(rows)
  const calls = stubFetch({ rows, links: byState, hosts: HOSTS })
  const r = await backfillStateTexts(db, 'test-key', { limit: 100, pauseMs: 0 })
  assert.deepEqual([r.synced, r.fromTwin, r.calls], [1, 0, 1], JSON.stringify(other))
  assert.equal(calls.host['ok.test'], 1)
  assert.match(rows[0].full_text, /by the legislature/)
  // Only a row that passes the title and session checks is looked up, and
  // fetchBillText doesn't look again.
  assert.ok(db.twinQueries <= 1)
}

// A session without a year can't rule the twin out.
{
  const rows = pair({ session: '136' }, { session: '2025-2026 Regular Session' })
  stubFetch({ rows })
  assert.equal((await backfill(rows)).fromTwin, 1)
}

// But when both can be read, last session's budget bill is not this session's.
{
  for (const [session, copied] of [['70', 0], ['69', 1]]) {
    const rows = pair({ session }, { session: '2025-2026 Regular Session' }, 'ND')
    stubFetch({ rows, links: () => [html('ok.test')], hosts: HOSTS })
    assert.equal((await backfill(rows)).fromTwin, copied, session)
    const again = { ...rows[0], full_text: null }
    assert.equal(await copyTextFromTwin(fakeDb(rows), again), copied ? STORED : null)
  }
}

// A bill shelved after repeated failures still gets the copy.
{
  const rows = pair({ text_fetch_attempts: 9, text_fetch_last_at: new Date().toISOString() })
  const calls = stubFetch({ rows })
  const r = await backfill(rows)
  assert.deepEqual([r.synced, r.fromTwin, r.calls], [1, 1, 0])
  assert.deepEqual([calls.gql, calls.rest], [0, 0])
  assert.equal(rows[0].full_text, STORED)
  assert.equal(rows[0].text_fetch_attempts, 0)
}

// A state whose host is down still gets the text its other rows hold.
{
  const dead = bills('ZA', 5)
  const rows = [...dead, ...pair({}, {}, 'ZA')]
  const calls = stubFetch({ rows, links: byState, hosts: HOSTS })
  const r = await backfill(rows)
  assert.equal(calls.host['dead.test'], 3)
  assert.deepEqual([r.synced, r.fromTwin, r.skippedDeadHost], [1, 1, 3])
  assert.equal(rows[5].full_text, STORED)
}

// A student opening a bill gets the copy too; without a title there's no lookup.
{
  const rows = pair()
  const calls = stubFetch({ rows })
  assert.equal(await fetchBillText(fakeDb(rows), rows[0], { allowLegiscan: false }), STORED)
  assert.equal(rows[0].full_text, STORED)
  assert.deepEqual([calls.gql, calls.rest], [0, 0])

  const untitled = pair({ title: undefined })
  const db = fakeDb(untitled)
  assert.equal(await copyTextFromTwin(db, untitled[0]), null)
  assert.equal(db.twinQueries, 0)
  assert.equal(untitled[0].full_text, null)

  // A database that fails the lookup or the write never breaks the caller.
  assert.equal(await copyTextFromTwin({ from() { throw new Error('db down') } }, pair()[0]), null)
}

// A bill that changed after its text was fetched ('outdated since <date>') keeps
// the old text until the new text is stored. LegiScan-only rows come from the
// legislature's own site: no Open States or LegiScan request.
const daysAgo = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const NC_HOST = 'www.ncleg.gov'
const ncBill = (over = {}) => bill('NC', { source: 'legiscan', openstates_id: null, legiscan_bill_id: 7, bill_type: 'h', session: '2027-2028 Session', ...over })
const outdated = (over = {}) => ({ full_text: STORED, text_fetch_last_error: `outdated since ${daysAgo(2)}`, ...over })
const notFound = () => new Response('no', { status: 404 })
{
  process.env.LEGISCAN_API_KEY = 'must-not-be-used' // any LegiScan request fails stubFetch
  const rows = [
    ncBill(outdated()), ncBill(), bill('ZB', outdated()),
    ncBill({ full_text: STORED }), ncBill({ jurisdiction: 'ZB' }), // current text; no synthesizer
  ]
  const calls = stubFetch({ rows, links: byState, hosts: { ...HOSTS, [NC_HOST]: page } })
  const r = await backfill(rows)
  assert.deepEqual([r.synced, r.calls, calls.gql, calls.rest, calls.host[NC_HOST]], [3, 1, 1, 0, 2])
  for (const b of rows.slice(0, 3)) {
    assert.match(b.full_text, /by the legislature/)
    assert.equal(b.text_fetch_last_error, null)
  }
  assert.equal(rows[3].full_text, STORED)
  assert.ok(untouched(rows[4]))
  delete process.env.LEGISCAN_API_KEY
}

// Failing: the old text stays for five tries, then goes. Same after 14 days
// without a try (the host or the quota was down).
{
  const rows = [ncBill(outdated())]
  const calls = stubFetch({ rows, hosts: { [NC_HOST]: notFound } })
  for (let night = 1; night <= 5; night++) {
    await backfill(rows)
    assert.equal(rows[0].full_text, STORED, `night ${night}`)
    assert.equal(rows[0].text_fetch_attempts, night)
    assert.match(rows[0].text_fetch_last_error, new RegExp(`^outdated since ${daysAgo(2)}; synth-miss no-os-id \\(HTTP 404`))
  }
  await backfill(rows)
  assert.equal(rows[0].full_text, null)
  assert.equal(calls.host[NC_HOST], 5, 'then it waits like any shelved bill')

  const late = [ncBill(outdated({ text_fetch_last_error: `outdated since ${daysAgo(15)}` })), ncBill(outdated({ text_fetch_last_error: `outdated since ${daysAgo(13)}; HTTP 503` }))]
  stubFetch({ rows: late, hosts: { [NC_HOST]: notFound } })
  await backfill(late)
  assert.deepEqual(late.map(b => b.full_text), [null, STORED])
}

// New text that can't be written leaves the mark for the next night.
{
  const rows = [ncBill(outdated()), bill('ZB', outdated())]
  stubFetch({ rows, links: byState, hosts: { ...HOSTS, [NC_HOST]: page } })
  const db = Object.assign(fakeDb(rows), { failTextWrites: true })
  await backfillStateTexts(db, 'test-key', { limit: 100, pauseMs: 0 })
  assert.ok(rows.every(b => b.full_text === STORED && b.text_fetch_last_error.startsWith('outdated since ')))
}

// Outdated text is not copied onto a bill's other row.
{
  const rows = pair({}, { text_fetch_last_error: `outdated since ${daysAgo(1)}` })
  stubFetch({ rows, links: byState, hosts: HOSTS })
  assert.equal((await backfill(rows)).fromTwin, 0)
  assert.match(rows[0].full_text, /by the legislature/)
  assert.equal(await copyTextFromTwin(fakeDb(rows), { ...rows[0], full_text: null }), null)
}

// A spent Open States quota doesn't stop the rows that don't use it.
{
  const spent = () => new Response('', { status: 429 })
  const rows = [...bills('ZB', 3), ncBill(), ncBill()]
  const calls = stubFetch({ rows, gql: spent, rest: spent, hosts: { [NC_HOST]: page } })
  const r = await backfill(rows)
  assert.deepEqual([r.rateLimited, r.synced, calls.gql, calls.rest], [true, 2, 1, 1])
  assert.ok(rows.slice(0, 3).every(untouched))
}

// Sharing a small limit, the two sources take turns.
{
  const rows = [...Array.from({ length: 5 }, () => ncBill()), ...bills('ZB', 5)]
  stubFetch({ rows, links: byState, hosts: { ...HOSTS, [NC_HOST]: page } })
  await backfill(rows, { limit: 4 })
  assert.deepEqual([rows.slice(0, 5), rows.slice(5)].map(g => g.filter(b => b.full_text).length), [2, 2])
}

// The nightly sync reports how long each phase took, even one that fails.
{
  globalThis.fetch = async () => new Response('', { status: 500 })
  const r = await runDailySync({ from() { throw new Error('db down') } }, { openStatesApiKey: 'test-key', states: [] })
  assert.deepEqual(Object.keys(r.phaseMs), ['openstates', 'stateTexts'])
  assert.ok(Object.values(r.phaseMs).every(Number.isFinite))
  assert.deepEqual(r.stateTexts, { error: 'db down' })
}

// Tennessee pads the number to four digits; Michigan's file name carries the
// year of introduction, which may be either year of the session.
{
  const tn = bill_number => URL_SYNTHESIZERS.TN({ bill_type: 'hb', bill_number, session: '115' })
  assert.deepEqual(tn(52), ['https://capitol.tn.gov/Bills/115/Bill/HB0052.pdf'])
  assert.deepEqual(tn(7001), ['https://capitol.tn.gov/Bills/115/Bill/HB7001.pdf'])

  const mi = bill_type => URL_SYNTHESIZERS.MI({ bill_type, bill_number: 5644, session: '2025-2026 Regular Session' })
  const base = 'https://www.legislature.mi.gov/documents/2025-2026'
  assert.deepEqual(mi('hb'), [
    `${base}/billintroduced/House/pdf/2025-HIB-5644.pdf`,
    `${base}/billintroduced/House/pdf/2026-HIB-5644.pdf`,
  ])
  assert.deepEqual(mi('hjr'), [
    `${base}/resolutionintroduced/House/pdf/2025-HJR-5644.pdf`,
    `${base}/resolutionintroduced/House/pdf/2026-HJR-5644.pdf`,
  ])
}

// A "this is not a bill" page that answers 200 is neither stored nor copied.
const TN_NOT_FOUND = "Page Not Found \r\n \r\n \r\n Sorry! We can't seem to find the page you were looking for. " +
  "Please do one of the following: Check the address for typing errors. Use the search box. " +
  "Click your browser's back button to return to your previous page and try again."
{
  assert.ok(looksLikeErrorPage(TN_NOT_FOUND))
  assert.ok(looksLikeErrorPage('For full functionality of this site it is necessary to enable JavaScript.\n Here are the instructions.'))
  for (const s of ['404 Not Found', 'The page you requested was not found', 'Access Denied']) assert.ok(looksLikeErrorPage(s), s)
  // Missouri's House site, as stored for 1,594 bills.
  assert.ok(looksLikeErrorPage('Missouri House of Representatives - Error Missouri House of Representatives You have reached this page as the result of either an incorrect link or an application error. If the problem persists, please send an email to the Webmaster.'))
  // New York's Assembly pages open with a script notice and then carry the bill.
  assert.equal(looksLikeErrorPage('Javascript must be enabled to properly view this page. Bill No.: Summary Actions Memo Text A00025 Summary: BILL NO A00025 SPONSOR Magnarelli Repeals provisions relating to imposition of a highway use tax.'), false)
  const short = 'AN ACT to amend Tennessee Code Annotated, Title 49, relative to education. ' +
    'BE IT ENACTED BY THE GENERAL ASSEMBLY OF THE STATE OF TENNESSEE: SECTION 1. Each local board of education ' +
    'shall offer tutoring. SECTION 2. A student who is not found eligible for the program, or whose access ' +
    'to it is denied, or whose record is not found, may appeal to the board. This act takes effect on July 1.'
  assert.equal(looksLikeErrorPage(short), false)
  assert.equal(looksLikeErrorPage(`${'Be it enacted. '.repeat(25)}Page not found.`), false)
  assert.equal(looksLikeErrorPage(`Page Not Found ${'Be it enacted. '.repeat(300)}`), false)

  const rows = bills('ZA', 1)
  const notABill = () => new Response(`<html><body><p>${TN_NOT_FOUND}</p></body></html>`, { headers: { 'content-type': 'text/html' } })
  stubFetch({ rows, links: () => [html('missing.test')], hosts: { 'missing.test': notABill } })
  const r = await backfill(rows)
  assert.equal(r.synced, 0)
  assert.equal(rows[0].full_text, null)
  assert.match(rows[0].text_fetch_last_error, /error page missing\.test/)

  const twins = pair({}, { full_text: TN_NOT_FOUND })
  assert.equal(await copyTextFromTwin(fakeDb(twins), twins[0]), null)
  assert.equal(twins[0].full_text, null)
}

// A page about a bill is not the bill. Openings as stored in production, where
// the six links that produced them are gone.
const LA_PAGE = 'HB1 HB1 2026 Regular Session Current Status: Signed by the Governor Provides for the ordinary operating expenses of state government Text Amendments Digests Votes History Authors: McFarland'
const UT_PAGE = 'Home 2027 General Session H.B. 100 Bill Status Bill Text Show Fiscal Actions Sponsor Floor Sponsor Drafting Attorney Fiscal Analyst Tracking Share Email'
const KY_PAGE = 'House Bill 1 Last Action signed by Governor Title AN ACT relating to appropriations. Bill Documents Current Introduced Bill Request Number 226 Sponsors Index Headings of Original Version Appropriations Effective Dates, Emergency'
const CO_PAGE = 'HB26-1001 Concerning housing developments Type Bill Session 2026 Regular Session Subjects Housing Sponsors Bill Summary The act requires a county to allow a development. Find My Legislator How a Bill Becomes a Law'
const ND_PAGE = '2025 SENATE STANDING COMMITTEE MINUTES State and Local Government Committee HCR 3001 Chairman opened the hearing. Members present. Discussion Topics: recall of elected officials. Testimony in favor was submitted by the following members of the public'
const MO_PAGE = 'HB 2000 -- EDUCATION SPONSOR: This bill allows for the creation of a grant program for public schools. The Department shall set rules for the program. This bill is similar to HB 500 (2025).'
{
  const NY_BILL = 'Javascript must be enabled to properly view this page. Bill No.: Summary Actions Committee&nbspVotes Floor&nbspVotes Memo Text LFIN ' +
    'A00025 Summary: BILL NO A00025 SPONSOR Magnarelli A00025 Text: STATE OF NEW YORK 25 2027-2028 Regular Sessions IN ASSEMBLY AN ACT to amend the tax law ' +
    'THE PEOPLE OF THE STATE OF NEW YORK, REPRESENTED IN SENATE AND ASSEMBLY, DO ENACT AS FOLLOWS: Section 1. Article 21 is REPEALED. Go to top'
  const cases = [
    ...[LA_PAGE, UT_PAGE, KY_PAGE, CO_PAGE, ND_PAGE, MO_PAGE].map(t => [t, false]),
    [NY_BILL, true],
    ['A RESOLUTION honoring the girls soccer team. WHEREAS, the team won; now, therefore, be it Resolved by the Senate that the team is honored.', true],
    ['A bill to amend 1949 PA 300, entitled "Michigan vehicle code," by amending section 16. The People of the State of Michigan enact: Sec. 16. "Driver" means a person.', true],
    ['B E IT FURTHER, HEREBY ENACTED by the Legislature of West Virginia: Article 5. School personnel may appeal a decision of the county board to the state.', true],
    ['The General Assembly of the Commonwealth of Pennsylvania hereby enacts as follows: The act of March 10, 1949, known as the Public School Code, is amended.', true],
    ['S ECTION 1. Chapter 71 of the General Laws is amended by inserting the following section after section 98, relating to school lunches for all students.', true],
  ]
  for (const [text, isBill] of cases) {
    assert.equal(hasBillWording(text), isBill, text.slice(0, 60))
    const rows = bills('ZA', 1)
    stubFetch({ rows, links: () => [html('page.test')], hosts: { 'page.test': () => new Response(`<html><body><p>${text}</p></body></html>`) } })
    await backfill(rows)
    assert.equal(rows[0].full_text !== null, isBill, text.slice(0, 60))
    if (!isBill) assert.match(rows[0].text_fetch_last_error, /not bill text page\.test/)
  }

  for (const s of ['LA', 'CO', 'KY', 'ND']) assert.equal(URL_SYNTHESIZERS[s], undefined, s)
  const at = (state, bill_type, bill_number, session) => URL_SYNTHESIZERS[state]({ bill_type, bill_number, session })
  assert.deepEqual(at('UT', 'hb', 100, '2027 General Session'), ['https://le.utah.gov/Session/2027/bills/introduced/HB0100.pdf'])
  assert.deepEqual(at('MO', 'hb', 2000, '2027 Regular Session'), [])
  assert.deepEqual(at('MO', 'sb', 1, '2027 Regular Session'), ['https://www.senate.mo.gov/27info/pdf-bill/intro/SB1.pdf'])
}

// Numbers restart in a special session: no link to the regular session's bill.
const links = (jurisdiction, session, bill_type = 'hb', bill_number = 1) => builtTextLinks({ jurisdiction, session, bill_type, bill_number })
{
  for (const [state, regular, special] of [
    ['FL', '2026', '2026F'], ['FL', '2026 Regular Session', '2026 4th Special Session'],
    ['CA', '20272028', '20272028 Special Session 1'], ['CA', '2027-2028 Regular Session', '2027-2028 1st Extraordinary Session'],
    ['TX', '2025 Regular Session', '2025 1st Special Session'], ['NC', '2027-2028 Session', '2027E1'],
    ['OR', '2027R1', '2027S1'], ['WY', '2026 Budget Session', '2026 Special Session'], ['AZ', '58th-1st-regular', '57th-3rd-special'],
    ['MD', '2027', '2027 Veto Session'], // unreadable, so not taken for the regular one
  ]) {
    assert.ok(links(state, regular).length, `${state} ${regular}`)
    assert.deepEqual(links(state, special), [], `${state} ${special}`)
  }
  assert.deepEqual(parseSessionString('2026F', 'FL'), { start: 2026, end: 2026, special: true, specialNumber: null })
  assert.equal(parseSessionString('2026F', 'GA'), null)

  assert.match(links('TX', '892')[0], /tlodocs\/892\/billtext/)
  assert.match(links('TX', '89R')[0], /tlodocs\/89R\/billtext/)
  for (const [state, session] of [['TN', '115'], ['MA', '195th'], ['IL', '105th'], ['NE', '110'], ['AK', '35'], ['AR', '2026S1'], ['AL', '2026s1'], ['US', '120']]) {
    assert.ok(links(state, session).length, state)
  }

  const row = bill('FL', { session: '2026F', bill_number: 1 })
  const calls = stubFetch({ rows: [row], links: () => [html('ok.test')], hosts: HOSTS })
  assert.ok(await fetchBillText(fakeDb([row]), row, { allowLegiscan: false }))
  assert.deepEqual(calls.host, { 'ok.test': 1 })
}

// Open States being down is no strike against a bill; an unknown bill id is.
{
  const answer = status => () => new Response('', { status })
  for (const [gql, rest, attempts] of [
    [answer(503), answer(503), 4], [answer(429), answer(503), 4], [connectTimeout, connectTimeout, 4], [connectTimeout, answer(502), 4],
    [answer(503), answer(404), 5],
    [() => Response.json({ data: { bill: { versions: [] } } }), answer(503), 5],
  ]) {
    const row = bill('ZB', { text_fetch_attempts: 4 })
    stubFetch({ rows: [row], gql, rest })
    assert.equal(await fetchBillText(fakeDb([row]), row, { allowLegiscan: false }), null)
    assert.equal(row.text_fetch_attempts, attempts)
  }
}

// The stored reason tells three unusable PDFs apart.
// A small valid PDF with `pages` pages, each showing `line`.
function makePdf(pages, line) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, () => '4 0 R').join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>']
  const content = line ? `BT /F1 8 Tf 10 700 Td (${line}) Tj ET` : ''
  objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  let out = '%PDF-1.4\n'
  const at = objects.map((o, i) => { const start = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return start })
  const xref = out.length
  out += `xref\n0 ${at.length + 1}\n0000000000 65535 f \n${at.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`
  return `${out}trailer\n<< /Size ${at.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
}
for (const [body, reason] of [
  [makePdf(12, ''), 'PDF has no text layer'],
  ['%PDF-1.4 damaged', 'PDF failed to parse'],
  ['%PDF-1.4' + ' '.repeat(15 * 1024 * 1024), 'PDF too large'],
  [makePdf(1, 'The state treasurer shall pay each school district by the first day of October in every year, and shall publish the amounts paid.'), null],
]) {
  const row = ncBill()
  stubFetch({ rows: [row], hosts: { [NC_HOST]: () => new Response(body) } })
  const text = await fetchBillText(fakeDb([row]), row, { allowLegiscan: false })
  assert.equal(text === null, !!reason, reason || 'a readable PDF')
  if (reason) assert.equal(row.text_fetch_last_error, `synth-miss no-os-id (${reason} ${NC_HOST})`)
}

// States whose sites refuse us, with thousands of bills each, don't keep the
// others waiting; nor do a state's own bills that have no link to try.
{
  const dead = { NJ: 'pub.njleg.gov', MA: 'malegislature.gov', MI: 'www.legislature.mi.gov', IL: 'www.ilga.gov' }
  const alive = { TX: 'capitol.texas.gov', SC: 'www.scstatehouse.gov', FL: 'www.flsenate.gov', MD: 'mgaleg.maryland.gov', AZ: 'www.azleg.gov', NC: NC_HOST }
  const sessions = { MA: '194th', IL: '104th', TX: '89R', AZ: '57th-2nd-regular', FL: '2026', MD: '2026' }
  const types = { NJ: 'a', MA: 'h' }
  const lsBill = (state, over) => bill(state, { source: 'legiscan', openstates_id: null, session: sessions[state] || '2025-2026 Regular Session', bill_type: types[state] || 'hb', ...over })
  const many = (state, n, over) => Array.from({ length: n }, () => lsBill(state, over))
  const rows = [
    ...Object.keys(dead).flatMap(s => many(s, 2000)),
    ...many('MT', 1500, { bill_type: 'lc', session: '2027' }), ...many('LA', 50), // no link to try
    ...Object.keys(alive).flatMap(s => many(s, 40)), ...many('MT', 2, { session: '2027' }),
  ]
  const hosts = Object.fromEntries([...Object.values(dead).map(h => [h, connectTimeout]), ...Object.values(alive).map(h => [h, page]), ['bearbeta.legmt.gov', page]])
  const calls = stubFetch({ rows, hosts })
  const r = await backfill(rows, { limit: 300 })
  for (const s of [...Object.keys(alive), 'MT']) {
    assert.ok(rows.filter(b => b.jurisdiction === s && b.bill_type !== 'lc').every(b => b.full_text), `${s} tried on night one`)
  }
  for (const h of Object.values(dead)) assert.equal(calls.host[h], 3, h)
  assert.ok(rows.filter(b => b.bill_type === 'lc' || b.jurisdiction === 'LA').every(untouched))
  assert.equal(r.synced, 6 * 40 + 2)

  // Same for Open States rows, whatever order they were updated in.
  const os = [...bills('ZA', 1200), ...bills('ZC', 1200), ...bills('ZB', 3)]
  stubFetch({ rows: os, links: b => [html(b.jurisdiction === 'ZB' ? 'ok.test' : 'dead.test')], hosts: HOSTS })
  assert.equal((await backfill(os, { limit: 50 })).synced, 3)

  // A page boundary inside one updated_at neither repeats nor misses a bill,
  // and bills in cooldown don't use up a state's places.
  const now = new Date().toISOString()
  const same = [...many('NC', 1400, { updated_at: 1, text_fetch_attempts: 6, text_fetch_last_at: now }), ...many('NC', 5, { updated_at: 1, text_fetch_attempts: 6, text_fetch_last_at: '2020-01-01' })]
  const once = stubFetch({ rows: same, hosts })
  assert.equal((await backfill(same, { limit: 10 })).synced, 5)
  assert.equal(once.host[NC_HOST], 5)
}

// Links for the types whose files are named or filed differently.
{
  const tx = type => links('TX', '89R', type, 5)[0].split('/').pop()
  assert.deepEqual(['hjr', 'sjr', 'hcr', 'scr', 'hb', 'hr'].map(tx), ['HJ00005I.pdf', 'SJ00005I.pdf', 'HC00005I.pdf', 'SC00005I.pdf', 'HB00005I.pdf', 'HR00005I.pdf'])

  const vt = 'https://legislature.vermont.gov/Documents/2028/Docs'
  assert.deepEqual(links('VT', '2027-2028 Regular Session', 'h'), [`${vt}/BILLS/H-0001/H-0001%20As%20Introduced.pdf`])
  assert.deepEqual(links('VT', '2027-2028 Regular Session', 's'), [`${vt}/BILLS/S-0001/S-0001%20As%20Introduced.pdf`])
  assert.deepEqual(links('VT', '2027-2028 Regular Session', 'jrh'), [`${vt}/RESOLUTN/JRH0001/JRH0001%20As%20Introduced.pdf`])
  assert.deepEqual(links('VT', '2027-2028 Regular Session', 'pr'), [])

  const wa = 'https://lawfilesext.leg.wa.gov/biennium/2027-28'
  assert.deepEqual(links('WA', '2027-2028 Regular Session', 'hb', 1001), [`${wa}/Pdf/Bills/House%20Bills/1001.pdf`])
  assert.deepEqual(links('WA', '2027-2028 Regular Session', 'scr', 8405), [`${wa}/Htm/Bills/Senate%20Concurrent%20Resolutions/8405.htm`])
  for (const type of ['hjm', 'sjm', 'sga']) assert.deepEqual(links('WA', '2027-2028 Regular Session', type, 4001), [], type)

  // New Hampshire's links are fetched as given; the old mirror is gone.
  const row = bill('NH', { session: '2027' })
  const calls = stubFetch({ rows: [row], links: () => [{ url: 'https://gc.nh.gov/bill_Status/pdf.aspx?id=1', mediaType: 'application/pdf' }], hosts: { 'gc.nh.gov': page } })
  assert.ok(await fetchBillText(fakeDb([row]), row, { allowLegiscan: false }))
  assert.deepEqual(calls.host, { 'gc.nh.gov': 1 })
}

// Both sources' session wording leads to the same link.
{
  const LS = '2027 Regular Session', PAIR = '2027-2028 Regular Session'
  const same = (state, sessions, type, part) => {
    for (const s of sessions) assert.ok(links(state, s, type)[0]?.includes(part), `${state} ${s}: ${links(state, s, type)[0]}`)
  }
  same('NV', ['84', '2027', LS, PAIR], 'ab', '/Session/84th2027/Bills/AB/AB1.pdf')
  same('NJ', ['222', '2026-2027', '2026-2027 Regular Session'], 'a', '/bills/2026/A0500/1_I1.PDF')
  same('NJ', [LS, PAIR], 'a', '/bills/2027/') // the year as given; New Jersey's terms begin in even years
  same('AK', ['35', '2027', LS, PAIR], 'hb', '/PDF/35/Bills/HB0001A.PDF')
  same('AZ', ['58th-1st-regular', '2027', LS], 'hb', '/legtext/58leg/1R/bills/HB1P.pdf')
  same('AZ', ['57th-2nd-regular', '2026 Regular Session'], 'hb', '/legtext/57leg/2R/')
  same('AL', ['2027rs', '2027', LS], 'hb', '/SearchableInstruments/2027RS/HB1-int.pdf')
  same('AR', ['2027R', '2027', LS, PAIR], 'hb', 'path=%2FBills%2F2027R%2FPublic%2FHB1.pdf')
  same('AR', ['2028F', '2028 Fiscal Session'], 'hb', 'path=%2FBills%2F2028F%2F')
  same('TX', ['90R', LS, '90th Legislature Regular Session'], 'hb', '/tlodocs/90R/')
  // Numbers restart every year there, so both years together name no session.
  for (const s of ['AZ', 'AL']) assert.deepEqual(links(s, PAIR), [], s)
  for (const s of ['AK', 'AL', 'AR']) for (const session of ['nonsense', '']) assert.deepEqual(links(s, session), [])
  for (const s of ['AL', 'AR']) assert.deepEqual(links(s, '2027 1st Special Session'), [], s)
  assert.deepEqual(links('AR', '2026 Regular Session'), [])
}

// Struck law is marked as such, and symbols survive.
{
  const flat = markup => extractTextFromHtml(markup).replace(/\s+/g, ' ')
  assert.equal(flat('<p>The minimum wage is <strike>$7.25</strike> <u>$15</u> an hour.</p>'), 'The minimum wage is [deleted: $7.25] $15 an hour.')
  assert.equal(flat('<p><del class="x">Repealed <b>text</b>.</del> <S>old</S> new <strong>bold</strong> <section>one</section> <s>&nbsp;</s>end</p>'),
    '[deleted: Repealed text .] [deleted: old] new bold one end')
  assert.equal(flat('<p>A fee of &#36;50 or &#x24;60 under Section&#160;5, &sect; 6, &#8220;quote&#8221; &#147;old&#148; &ldquo;x&rdquo; Floor&nbspVotes</p>'),
    'A fee of $50 or $60 under Section 5, § 6, “quote” “old” “x” Floor Votes')
  assert.equal(flat('<p>R&amp;D &amp;lt; &amp;#36; &lt;b&gt; it&#39;s &#x27;so&#x27; a&#0;b&#55296;c&#99999999;d &unknown;</p>'), "R&D &lt; &#36; <b> it's 'so' abcd &unknown;")
}

// A broken page can't stall the server, and a huge one isn't read at all.
{
  const n = 160000
  for (const [name, markup] of Object.entries({
    'unclosed script': '<script>'.repeat(n), 'unclosed comment': '<!--'.repeat(n), 'bare <': '<'.repeat(n),
    'unclosed struck text': '<s>'.repeat(n), 'bare < in struck text': `<s>${'<'.repeat(n)}</s>`, 'unclosed article': '<article>'.repeat(n),
    'closed once, then not': `<script></script>${'<script>'.repeat(n)}`,
    'nested divs': `<div id="bill_all">${'<div>a</div>'.repeat(n)}</div>`,
  })) {
    const start = performance.now()
    extractTextFromHtml(markup)
    const ms = performance.now() - start
    assert.ok(ms < 900, `${name}: ${Math.round(ms)} ms`)
  }
  assert.equal(extractTextFromHtml('<script>a</script><p>x<!-- b --></p><SCRIPT>c</SCRIPT><style>d</style>').trim(), 'x')

  const row = bill('ZB')
  stubFetch({ rows: [row], links: () => [html('big.test')], hosts: { 'big.test': () => new Response(`<p>${'Be it enacted. '.repeat(220000)}</p>`) } })
  assert.equal(await fetchBillText(fakeDb([row]), row, { allowLegiscan: false }), null)
  assert.match(row.text_fetch_last_error, /web page too large big\.test/)
}

// Georgia's JSON list of pages is stored as the bill's text, without the
// brackets, quotes and escapes; a list of blank pages isn't stored.
{
  const fetchGa = async body => {
    const row = bill('GA')
    stubFetch({ rows: [row], links: () => [html('ga.test')], hosts: { 'ga.test': () => new Response(body) } })
    const text = await fetchBillText(fakeDb([row]), row, { allowLegiscan: false })
    return { text, error: row.text_fetch_last_error }
  }
  const pages = ['\r \t\r A BILL TO BE ENTITLED AN ACT to amend the "Quality Basic Education Act". BE IT ENACTED', '\tSECTION 1. Every public school shall offer a course in civics.\r\n\t SECTION 2. This Act is effective on July 1.']
  const { text } = await fetchGa(JSON.stringify(pages))
  assert.match(text, /^A BILL TO BE ENTITLED AN ACT to amend the "Quality Basic Education Act"\. BE IT ENACTED\s+SECTION 1\./)
  assert.doesNotMatch(text, /[[\]\\\r\t]/)
  const blank = await fetchGa('[" "," "]')
  assert.equal(blank.text, null)
  assert.match(blank.error, /0 chars/)
}

// An amended bill gets Open States' newest version, not its first draft again.
{
  const SPENT = () => new Response('', { status: 429 })
  const nc = over => bill('NC', { bill_type: 'hb', session: '2027-2028 Session', ...over })
  const night = async (rows, answers = {}) => {
    const calls = stubFetch({ rows, links: b => [html(b.newest || 'ok.test')], hosts: { ...HOSTS, 'gone.test': notFound, [NC_HOST]: page, 'assembly.state.ny.us': page }, ...answers })
    const r = await backfill(rows)
    return { r, calls }
  }
  let rows = [nc(outdated()), nc()]
  let { calls } = await night(rows)
  assert.deepEqual([calls.gql, calls.rest, calls.host], [1, 0, { 'ok.test': 1, [NC_HOST]: 1 }], 'only the amended bill costs a request')
  assert.ok(rows.every(b => b.full_text !== STORED && b.text_fetch_last_error === null))

  // Open States has nothing usable: the built link is still there.
  rows = [nc(outdated({ newest: 'gone.test' }))]
  ;({ calls } = await night(rows))
  assert.equal(calls.host[NC_HOST], 1)
  assert.match(rows[0].full_text, /by the legislature/)

  // Open States is down or spent: the old text and its mark wait for the next
  // night, while bills with a link we can build carry on.
  for (const answers of [{ gql: SPENT, rest: SPENT }, { gql: notFound, rest: () => new Response('', { status: 503 }) }]) {
    rows = [nc(outdated()), nc(outdated()), nc(), nc()]
    ;({ calls } = await night(rows, answers))
    assert.ok(rows.slice(0, 2).every(b => b.full_text === STORED && b.text_fetch_attempts === 0 && b.text_fetch_last_error.startsWith('outdated since ')))
    assert.ok(rows.slice(2).every(b => b.full_text))
    assert.equal(calls.gql, answers.gql === SPENT ? 1 : 2)
  }

  // New York's own page is always the latest version.
  rows = [bill('NY', outdated({ bill_type: 'a', session: '2027-2028' }))]
  ;({ calls } = await night(rows))
  assert.deepEqual([calls.gql, calls.host], [0, { 'assembly.state.ny.us': 1 }])
}

process.stdout.write('text backfill: all checks passed\n')
