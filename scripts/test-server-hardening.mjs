#!/usr/bin/env node
// What a crafted or malformed request can do to other readers: whose rate
// limit it counts against, whether it can mix up two bills, how many LegiScan
// calls it can cause, and whether it gets an answer at all. Runs the real
// server against stand-ins for every outside service; nothing leaves the machine.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { __setJwksCacheForTest } from '../api/authVerify.js'
import { clientIp, edgeSecretConfigured } from '../api/clientIp.js'

const PORT = process.env.HARDENING_TEST_PORT || '3097'
const SECRET = 'a-long-enough-test-secret'
const VISITOR_CAP = 9

// ─── whose address counts ───────────────────────────────────────────────────
{
  const req = (headers = {}) => ({ ip: '10.0.0.1', headers })
  const real = { 'cf-connecting-ip': '203.0.113.9' }
  assert.equal(clientIp(req({ ...real, 'x-ck-edge': SECRET }), SECRET), '203.0.113.9')
  assert.equal(clientIp(req({ 'cf-connecting-ip': '2001:db8::1', 'x-ck-edge': SECRET }), SECRET), '2001:db8::1')
  assert.equal(clientIp(req(real), SECRET), '10.0.0.1', 'never without the secret')
  assert.equal(clientIp(req({ ...real, 'x-ck-edge': 'wrong' }), SECRET), '10.0.0.1')
  assert.equal(clientIp(req({ ...real, 'x-ck-edge': `${SECRET}x` }), SECRET), '10.0.0.1')
  assert.equal(clientIp(req({ 'x-ck-edge': SECRET }), SECRET), '10.0.0.1', 'no address sent')
  assert.equal(clientIp(req({ 'cf-connecting-ip': 'not an address', 'x-ck-edge': SECRET }), SECRET), '10.0.0.1')
  // Off when unset or too short, even if the header matches.
  for (const weak of ['', 'short', 'fifteen-letters']) {
    assert.equal(edgeSecretConfigured(weak), false)
    assert.equal(clientIp(req({ ...real, 'x-ck-edge': weak }), weak), '10.0.0.1')
  }
}

// ─── the real server ────────────────────────────────────────────────────────
Object.assign(process.env, {
  PORT, NODE_ENV: 'test', SUPABASE_URL: 'http://db.test', SUPABASE_SERVICE_KEY: 'x', GROQ_API_KEY: 'x', LEGISCAN_API_KEY: 'x',
  ADMIN_SECRET: 'admin', LEGISCAN_VISITOR_DAILY_CAP: String(VISITOR_CAP),
  ANTHROPIC_API_KEY: '', CONGRESS_API_KEY: '', OPENSTATES_API_KEY: '', RESEND_API_KEY: '', FCM_SERVICE_ACCOUNT: '', SENTRY_DSN: '',
})
delete process.env.EDGE_SHARED_SECRET

const today = new Date().toISOString().slice(0, 10)
const words = word => `Each school shall post its ${word} menu online. ${Array(80).fill(word).join(' ')}.`
const curated = (bill_type, bill_number, title, interest_category) => ({
  id: `${bill_type}${bill_number}-120`, congress: 120, bill_type, bill_number: String(bill_number), title, interest_category,
  latest_action: 'Introduced in House', latest_action_date: today,
})
const tables = {
  bills: [
    { id: 1, legiscan_bill_id: 777, jurisdiction: 'CT', bill_type: 'hb', bill_number: 5001, session: '2026', title: 'An Act Concerning Lunches', latest_action: 'Referred to committee' },
    { id: 2, legiscan_bill_id: 778, congress_bill_id: '119-hr-1', jurisdiction: 'US', bill_type: 'hr', bill_number: 1, title: 'Tax Bracket Act', latest_action: 'Referred to committee' },
    { id: 3, legiscan_bill_id: 779, congress_bill_id: '119-hr-3', jurisdiction: 'US', bill_type: 'hr', bill_number: 3, title: 'Library Act', latest_action: 'Referred to committee' },
  ],
  bill_text_cache: [{ cache_key: 'bt-119-hr-1', bill_text: words('taxword'), word_count: 89, version: 'Introduced' }],
  personalization_cache: [],
  curated_bills: [
    curated('HRES', 1, 'Electing Members to certain standing committees of the House of Representatives.', 'community'),
    curated('HRES', 1709, 'Commending the unwavering service of the South Carolina Air National Guard.', 'education'),
    curated('HRES', 5, 'Providing for consideration of a health measure.', 'healthcare'),
    curated('HR', 10, 'School Meals Act', 'education'),
    curated('S', 11, 'Campus Jobs Act', 'education'),
  ],
}
const prompts = []
const legiscan = []
const counted = []
const draft = {
  headline: 'Schools would post lunch menus', summary: 'Schools would post lunch menus online.',
  if_it_passes: 'Schools must post menus.', if_it_fails: 'Schools keep choosing whether to post menus.', relevance: 3, topic_tag: 'Education', civic_actions: [],
}
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url || input)
  const method = init.method || 'GET'
  if (url.hostname === '127.0.0.1') return realFetch(input, init)
  if (url.hostname === 'api.groq.com') {
    prompts.push(JSON.parse(init.body).messages[1].content)
    return json({ choices: [{ message: { content: JSON.stringify(draft) } }] })
  }
  if (url.hostname === 'api.legiscan.com') {
    const op = url.searchParams.get('op')
    const id = url.searchParams.get('id')
    legiscan.push(`${op} ${id || url.searchParams.get('query')}`)
    if (op === 'getBill') {
      return json({ status: 'OK', bill: {
        bill_id: Number(id), state: id === '556' ? 'CT' : 'US', bill_number: id === '556' ? 'SB89' : 'HB1', title: 'A bill', description: 'A bill',
        history: [], progress: [], sponsors: [], subjects: [], texts: [], session: { year_start: 2025, year_end: 2026 },
      } })
    }
    return json({ status: 'OK', searchresult: { summary: { count: 0 } } })
  }
  if (url.hostname !== 'db.test') return json({}, 503)
  if (url.pathname.startsWith('/auth/')) return json({ users: [] })
  const table = url.pathname.split('/').pop()
  if (method === 'HEAD') {
    counted.push(`${table} ${url.searchParams.get('select')}`)
    return new Response(null, { status: 200, headers: { 'Content-Range': '*/7' } })
  }
  if (method !== 'GET') {
    if (table === 'personalization_cache') tables[table].push(...[JSON.parse(init.body)].flat())
    return json([], 201)
  }
  let rows = tables[table] || []
  for (const [column, filter] of url.searchParams) {
    const [, op, value] = filter.match(/^(eq|in)\.(.*)$/) || []
    if (!op) continue
    const wanted = op === 'eq' ? [value] : value.replace(/^\(|\)$/g, '').split(',').map(v => v.replace(/^"|"$/g, ''))
    rows = rows.filter(r => wanted.includes(String(r[column])))
  }
  if (!new Headers(init.headers).get('accept')?.includes('pgrst.object')) return json(rows)
  return rows.length ? json(rows[0]) : json({ code: 'PGRST116', message: 'no rows' }, 406)
}
const log = console.log
console.log = console.warn = console.error = () => {}
await import('../api/server.js')
process.on('uncaughtException', () => process.exit(1)) // the server only logs it
const base = `http://127.0.0.1:${PORT}`
for (let i = 0; i < 50; i++) { try { await realFetch(`${base}/api/version`); break } catch { await new Promise(r => setTimeout(r, 100)) } }

const send = async (path, init = {}) => {
  const resp = await realFetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(15000) })
  const text = await resp.text()
  return { status: resp.status, remaining: Number(resp.headers.get('ratelimit-remaining')), body: text.startsWith('{') ? JSON.parse(text) : text }
}
const post = (path, body, headers = {}) => send(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body) })
const profile = { age: '16', state: 'CT', employment: 'part_time', interests: ['education'] }
const ok = r => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body }

try {
  // ─── one bill is never explained from another's text ──────────────────────
  const ask = async (bill) => {
    prompts.length = 0
    ok(await post('/api/personalize', { bill, profile }))
    return prompts.join('\n')
  }
  // Once from the stored text cache, then again with H.R. 1's text in memory.
  const mismatched = { type: 'hr', number: 1, congress: 119, legiscan_bill_id: 777 }
  assert.doesNotMatch(await ask(mismatched), /taxword/, "the school bill was explained from H.R. 1's text")
  assert.match(await ask({ type: 'hr', number: 1, congress: 119 }), /taxword/)
  assert.doesNotMatch(await ask({ ...mismatched, statusStage: 'passed_one' }), /taxword/)
  // When our row says both names are the same bill, the text is still used.
  const before = legiscan.length
  assert.match(await ask({ type: 'hr', number: 1, congress: 119, legiscan_bill_id: 778 }), /taxword/)
  assert.equal(legiscan.length, before)

  // ─── a wrong address can't relabel a bill page for the next reader ────────
  for (const path of ['119/s/9999', '119/hr/1']) {
    const { bill } = ok(await send(`/api/bill/${path}?legiscan_id=555`))
    assert.deepEqual([bill.type, bill.number, bill.originChamber], ['hr', 1, 'House'], path)
    assert.match(bill.textUrl, /119th-congress\/house-bill\/1\/text$/)
  }
  const { bill: state } = ok(await send('/api/bill/0/hb/1?legiscan_id=556'))
  assert.deepEqual([state.type, state.number, state.state], ['sb', 89, 'CT'])

  // ─── LegiScan is asked only about ids that can exist ──────────────────────
  legiscan.length = 0
  for (const id of ['abc', '-5', '0', '1.5', '123456789012', '1e3']) {
    assert.equal((await send(`/api/bill/0/hb/1?legiscan_id=${id}`)).status, 404, id)
  }
  const batch = bills => post('/api/personalize-batch', { bills, profile })
  ok(await batch(Array.from({ length: 20 }, (_, i) => ({ type: 'hr', number: 9000 + i, congress: 119, legiscan_bill_id: 90000 + i }))))
  ok(await batch(Array.from({ length: 20 }, (_, i) => ({ type: 'hr', number: 9100 + i, congress: 119 }))))
  ok(await batch([{ type: 'hr', number: 9999, congress: 119, legiscan_bill_id: '7.79e2' }]))
  assert.deepEqual(legiscan, [], 'twenty invented bills cost nothing')
  ok(await batch([{ type: 'hr', number: 3, congress: 119, legiscan_bill_id: 779 }]))
  assert.deepEqual(legiscan, ['getBill 779'], 'a stored bill may still be looked up')

  // ─── malformed requests are answered ──────────────────────────────────────
  assert.ok(ok(await send('/api/search?q[]=menus')).bills.length > 0)
  ok(await post('/api/legislation', { interests: '', career: 5 }))
  assert.equal((await post('/api/legislation', { interests: 'education' })).status, 400)
  ok(await batch([{ type: 5, number: 1, congress: 119 }]))
  // An error no handler foresaw: this id can't be turned into text.
  const unforeseen = await post('/api/personalize', { bill: { type: 'hr', number: 1, legiscan_bill_id: { toString: 1 } }, profile })
  assert.equal(unforeseen.status, 500)
  assert.ok(unforeseen.body.error)
  const garbled = await post('/api/search', '{"broken')
  assert.equal(garbled.status, 400)
  assert.ok(garbled.body.error)
  // Compressed bodies are refused before they're unpacked.
  assert.equal((await post('/api/feedback', gzipSync('{}'), { 'Content-Encoding': 'gzip' })).status, 415)

  // ─── the visitors' daily allowance ────────────────────────────────────────
  const quota = async () => ok(await send('/api/admin/quota', { headers: { 'x-admin-token': 'admin' } })).legiscan
  for (let i = 0; i < 20 && !(await quota()).visitors.exhausted; i++) await send(`/api/search?q=topic${i}`)
  assert.deepEqual((await quota()).visitors, { last24Hours: VISITOR_CAP, limit: VISITOR_CAP, exhausted: true })
  assert.equal((await quota()).monthToDate.exhausted, false)
  const sent = legiscan.length
  assert.ok(ok(await send('/api/search?q=something+new')).bills.length > 0, 'our own table answers')
  assert.equal(legiscan.length, sent)

  // ─── the home page shows bills, not ceremony ──────────────────────────────
  assert.deepEqual(ok(await send('/api/featured')).bills.map(b => `${b.bill_data.type}${b.bill_data.number}`), ['hr10', 's11', 'hres5'])

  // ─── Admin counts the caches ──────────────────────────────────────────────
  counted.length = 0
  const { cache } = ok(await send('/api/admin/stats', { headers: { 'x-admin-token': 'admin' } }))
  assert.deepEqual([cache.personalizations, cache.searches, cache.bills, cache.billTexts], [7, 7, 7, 7])
  for (const t of ['personalization_cache', 'search_cache', 'bill_cache', 'bill_text_cache']) assert.ok(counted.includes(`${t} cache_key`), t)

  // ─── rate limits ──────────────────────────────────────────────────────────
  const token = sub => `Bearer x.${Buffer.from(JSON.stringify({ sub })).toString('base64')}.x`
  const left = async (path, headers) => (await send(path, { headers })).remaining
  const reps = '/api/representatives?state=CT'
  const visitor = ip => ({ 'cf-connecting-ip': ip, 'x-ck-edge': SECRET })
  // Without the env var the headers mean nothing and a token's id is taken as is.
  const first = await left(reps, visitor('203.0.113.1'))
  assert.equal(await left(reps, visitor('203.0.113.2')), first - 1)
  assert.equal(await left(reps, { Authorization: token('one') }), 199)
  process.env.EDGE_SHARED_SECRET = SECRET
  for (const [path, full] of [[reps, 199], ['/api/featured', 149]]) {
    assert.equal(await left(path, visitor('203.0.113.1')), full)
    assert.equal(await left(path, visitor('203.0.113.1')), full - 1)
    assert.equal(await left(path, visitor('203.0.113.2')), full, 'a visitor of their own')
  }
  // Invented tokens no longer get a fresh allowance each.
  assert.equal(await left(reps, { ...visitor('203.0.113.3'), Authorization: token('two') }), 199)
  assert.equal(await left(reps, { ...visitor('203.0.113.3'), Authorization: token('three') }), 198)
  // One that verifies does, wherever its owner connects from.
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  __setJwksCacheForTest(new Map([['k1', { key: publicKey, alg: 'ES256' }]]))
  const part = o => Buffer.from(JSON.stringify(o)).toString('base64url')
  const unsigned = `${part({ alg: 'ES256', kid: 'k1' })}.${part({ sub: 'four', aud: 'authenticated', iss: 'http://db.test/auth/v1', exp: Math.floor(Date.now() / 1000) + 600 })}`
  const signature = crypto.sign('sha256', Buffer.from(unsigned), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  const signedIn = { Authorization: `Bearer ${unsigned}.${signature}` }
  assert.equal(await left(reps, { ...visitor('203.0.113.3'), ...signedIn }), 199)
  assert.equal(await left(reps, { ...visitor('203.0.113.4'), ...signedIn }), 198)
  log('server hardening: all checks passed')
  process.exit(0)
} catch (err) {
  log(err)
  process.exit(1)
}
