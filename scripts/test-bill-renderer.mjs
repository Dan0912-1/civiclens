#!/usr/bin/env node
// What crawlers get for bill pages: 200 for a bill that exists, 404 only for
// one confirmed missing, and 503 whenever we couldn't tell. No network and no
// database: both are stubbed.
import assert from 'node:assert/strict'
import express from 'express'
import { registerBillRenderRoutes, createFederalBillCheck } from '../api/billRenderer.js'
import { registerTopicRoutes } from '../api/topics.js'
import { buildBillView } from '../api/billBrowse.js'
import { registerBillOgImageRoutes } from '../api/billOgImage.js'

let passed = 0
const realError = console.error
console.error = () => {} // the failure cases log on purpose

function db(answer) {
  const q = {}
  for (const m of ['select', 'eq', 'limit', 'in', 'order', 'range', 'overlaps', 'or', 'not', 'gte', 'contains']) q[m] = () => q
  q.maybeSingle = async () => answer
  q.then = (ok, no) => Promise.resolve(answer).then(ok, no)
  return { from: () => q }
}

async function get(path, { supabase, congress, description, ...deps } = {}) {
  const cache = new Map()
  const shared = { supabase, getCache: (k) => cache.get(k) ?? null, setCache: (k, v) => cache.set(k, v) }
  const app = express()
  let calls = 0
  registerBillRenderRoutes(app, {
    ...shared,
    confirmFederalBill: createFederalBillCheck({
      apiKey: 'test', ...shared,
      fetchImpl: async () => { calls++; return congress() },
    }),
    cachedStateDescription: async () => description || '',
    ...deps,
  })
  registerTopicRoutes(app, shared)
  const server = app.listen(0)
  try {
    const ask = () => fetch(`http://127.0.0.1:${server.address().port}${path}`)
    const res = await ask()
    const html = await res.text()
    const again = await ask()
    await again.text()
    return { status: res.status, html, again: again.status, cache: res.headers.get('cache-control'), retry: res.headers.get('retry-after'), calls }
  } finally { server.close() }
}
async function test(name, fn) {
  try { await fn(); passed++ } catch (err) { realError(`✗ ${name}\n  ${err.message}`); process.exitCode = 1 }
}
const json = (status, body) => new Response(JSON.stringify(body), { status })
const none = db({ data: null, error: null })
const broken = db({ data: null, error: { message: 'connection reset' } })
const row = { bill_type: 'hr', title: 'Test Act', description: 'It does a thing.', status_stage: 'introduced' }
const missing = () => json(404, { error: 'No Bill matches the given query.' })

await test('federal: stored bill is 200', async () => {
  const r = await get('/render/bill/119/hr/1', { supabase: db({ data: row, error: null }), congress: missing })
  assert.equal(r.status, 200); assert.match(r.html, /Test Act/); assert.equal(r.calls, 0)
})
await test('federal: missing here and on Congress.gov is 404, noindex, asked once', async () => {
  const r = await get('/render/bill/119/hr/99999999', { supabase: none, congress: missing })
  assert.deepEqual([r.status, r.again, r.calls], [404, 404, 1])
  assert.match(r.html, /noindex/); assert.doesNotMatch(r.html, /canonical/)
})
await test('federal: new bill we have not stored yet is 200 with its title', async () => {
  const r = await get('/render/bill/119/hr/9999', { supabase: none, congress: () => json(200, { bill: { title: 'Brand New Act' } }) })
  assert.equal(r.status, 200); assert.match(r.html, /Brand New Act/)
})
await test('federal: a law outside our table is not called dead, and is noindex', async () => {
  const law = () => json(200, { bill: { title: 'Postal Service Reform Act', latestAction: { text: 'Became Public Law No: 117-108.', actionDate: '2022-04-06' } } })
  const r = await get('/render/bill/117/hr/3076', { supabase: none, congress: law })
  assert.match(r.html, /Status: Signed into law/); assert.match(r.html, /Became Public Law/)
  assert.match(r.html, /noindex/); assert.doesNotMatch(r.html, /Did not pass/)
})
await test('federal: no latest action means no status line', async () => {
  const r = await get('/render/bill/117/hr/3076', { supabase: none, congress: () => json(200, { bill: { title: 'Old Act' } }) })
  assert.equal(r.status, 200); assert.match(r.html, /noindex/)
  assert.doesNotMatch(r.html, /Status:|Did not pass/)
})
await test('federal: a stored bill stays indexable', async () => {
  const r = await get('/render/bill/119/hr/1', { supabase: db({ data: row, error: null }), congress: missing })
  assert.doesNotMatch(r.html, /noindex/); assert.match(r.html, /Status: /)
})
await test('entities in summaries are decoded on crawler pages and topic cards', async () => {
  const description = '<p>Lets agencies&nbsp;use funds.</p>'
  const fed = await get('/render/bill/119/hr/1', { supabase: db({ data: { ...row, description }, error: null }), congress: missing })
  const st = await get('/render/states/ct/2026/hb/5477', { supabase: db({ data: [{ jurisdiction: 'CT', bill_type: 'hb', bill_number: 5477, session: '2026', title: 'T', description }], error: null }) })
  for (const { html } of [fed, st]) { assert.match(html, /Lets agencies use funds\./); assert.doesNotMatch(html, /nbsp/) }
  const card = buildBillView({ ...row, jurisdiction: 'US', congress_bill_id: '119-hr-1', description })
  assert.equal(card.summary, 'Lets agencies use funds.')
})
for (const [what, congress] of [
  ['a 500', () => json(500, {})],
  ['rate limiting', () => json(429, { error: { code: 'OVER_RATE_LIMIT' } })],
  ['a bad key', () => json(403, { error: { code: 'API_KEY_INVALID' } })],
  ['someone else’s 404', () => new Response('<html>not here</html>', { status: 404 })],
  ['a timeout', () => { throw new Error('timed out') }],
]) {
  await test(`federal: Congress.gov answering with ${what} is 503, never 404`, async () => {
    const r = await get('/render/bill/119/hr/5', { supabase: none, congress })
    assert.equal(r.status, 503); assert.equal(r.cache, 'no-store'); assert.ok(r.retry); assert.equal(r.calls, 2)
  })
}
await test('federal: no Congress.gov key is 503', async () => {
  const r = await get('/render/bill/119/hr/5', { supabase: none, confirmFederalBill: undefined })
  assert.equal(r.status, 503)
})
await test('federal: database trouble is 503, never 404', async () => {
  for (const supabase of [broken, null]) {
    assert.equal((await get('/render/bill/119/hr/1', { supabase, congress: missing })).status, 503)
  }
})
await test('federal: impossible bill types are 404 without asking anyone', async () => {
  const r = await get('/render/bill/119/zz/1', { supabase: broken, congress: missing })
  assert.equal(r.status, 404); assert.equal(r.calls, 0)
})
await test('federal: a LegiScan id in the link does not hide a missing bill', async () => {
  assert.equal((await get('/render/bill/119/hr/99999999?legiscan_id=1', { supabase: none, congress: missing })).status, 404)
})
await test('LegiScan-only links are never 404', async () => {
  for (const p of ['/render/bill/0/sb/89', '/render/bill/0/sb/89?legiscan_id=1', '/render/bill/119/hb/9?legiscan_id=1']) {
    assert.equal((await get(p, { supabase: none, congress: missing })).status, 200, p)
  }
})

await test('LegiScan-only page: noindex, no canonical, standard image, held title', async () => {
  const deps = { supabase: none, congress: missing, cachedStateTitle: async (id) => (id === '42' ? 'An Act About Parks' : '') }
  const r = await get('/render/bill/0/hb/123?legiscan_id=42', deps)
  assert.equal(r.status, 200)
  assert.match(r.html, /HB 123: An Act About Parks/); assert.match(r.html, /noindex/)
  assert.doesNotMatch(r.html, /canonical|\/og\/bill|United States/)
  assert.match(r.html, /og:image" content="https:\/\/capitolkey\.org\/og-image\.png"/)
  assert.match(r.html, /og:url" content="[^"]*\/bill\/0\/hb\/123\?legiscan_id=42"/)
  const bare = await get('/render/bill/0/hb/123', deps)
  assert.match(bare.html, /noindex/); assert.doesNotMatch(bare.html, /canonical|Status:/)
})

const stateRow = { jurisdiction: 'CT', bill_type: 'hb', bill_number: 5477, session: '2026', title: 'An Act Concerning Tests', legiscan_bill_id: 7 }
await test('state: description from the cached detail when our row has none', async () => {
  const r = await get('/render/states/ct/2026/hb/5477', { supabase: db({ data: [stateRow], error: null }), description: 'To require more tests.' })
  assert.equal(r.status, 200)
  assert.match(r.html, /<h2>What it does<\/h2>\s*<p>To require more tests\.<\/p>/)
  assert.match(r.html, /<meta name="description" content="To require more tests\."/)
})
await test('state: our own description wins; none at all still renders', async () => {
  const mine = await get('/render/states/ct/2026/hb/5477', { supabase: db({ data: [{ ...stateRow, description: 'Ours.' }], error: null }), description: 'Theirs.' })
  assert.match(mine.html, /Ours\./); assert.doesNotMatch(mine.html, /Theirs/)
  const bare = await get('/render/states/ct/2026/hb/5477', { supabase: db({ data: [stateRow], error: null }) })
  assert.equal(bare.status, 200); assert.doesNotMatch(bare.html, /What it does/)
})
await test('state: no such bill is 404; database trouble is 503', async () => {
  assert.equal((await get('/render/states/ct/2026/hb/99999', { supabase: db({ data: [], error: null }) })).status, 404)
  for (const supabase of [broken, null]) assert.equal((await get('/render/states/ct/2026/hb/5477', { supabase })).status, 503)
})
await test('topics: unknown is 404, trouble is 503', async () => {
  assert.equal((await get('/render/topic/nope', { supabase: none })).status, 404)
  assert.equal((await get('/render/topic/education', { supabase: broken })).status, 503)
})

async function og(paths, deps, agent = 'facebookexternalhit/1.1') {
  const app = express()
  registerBillOgImageRoutes(app, deps)
  const server = app.listen(0)
  try {
    const out = []
    for (const p of paths) {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${p}`, { redirect: 'manual', headers: { 'user-agent': agent } })
      await res.arrayBuffer()
      out.push({ status: res.status, type: res.headers.get('content-type'), cache: res.headers.get('cache-control'), to: res.headers.get('location') })
    }
    return out
  } finally { server.close() }
}
const counted = (answer) => {
  const store = db(answer)
  const counter = { reads: 0, from: () => { counter.reads++; return store.from() } }
  return counter
}
await test('share image: a bill we hold is drawn for crawlers', async () => {
  for (const agent of ['facebookexternalhit/1.1', 'Googlebot/2.1']) {
    const [r] = await og(['/og/bill/119/hr/1'], { supabase: db({ data: row, error: null }) }, agent)
    assert.equal(r.status, 200); assert.equal(r.type, 'image/png')
  }
})
await test('share image: a bill we do not hold goes to the static image', async () => {
  for (const r of await og(['/og/bill/119/hr/99999999', '/og/bill/0/hb/123', '/og/bill/x/hr/1'], { supabase: none })) {
    assert.equal(r.status, 302); assert.equal(r.to, 'https://capitolkey.org/og-image.png')
  }
})
await test('share image: a database error is a 10 minute generic card, not kept', async () => {
  const supabase = counted({ data: null, error: { message: 'connection reset' } })
  const out = await og(['/og/bill/119/hr/1', '/og/bill/119/hr/1'], { supabase })
  for (const r of out) { assert.equal(r.status, 200); assert.equal(r.cache, 'public, max-age=600') }
  assert.equal(supabase.reads, 2)
})
await test('share image: the limiter runs, and the oldest image is dropped first', async () => {
  const supabase = counted({ data: row, error: null })
  let limited = 0
  const limiter = (req, res, next) => { limited++; next() }
  await og(['1', '2', '1', '3', '1', '2'].map((n) => `/og/bill/119/hr/${n}`), { supabase, limiter, cacheMax: 2 })
  assert.equal(limited, 6); assert.equal(supabase.reads, 4)
})

console.log(`[test-bill-renderer] ${passed} passed${process.exitCode ? ', some FAILED' : ''}`)
process.exit(process.exitCode || 0)
