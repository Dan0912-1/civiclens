#!/usr/bin/env node
// LegiScan allows about 10,000 queries a month on one key; past that, every
// student search fails until the month rolls over. Checks the budget
// decisions, the saved month count, and the request queue. No network.

import assert from 'node:assert/strict'
import {
  monthKey, parseMonthlyBudget, parseVisitorDailyCap, budgetState, shouldPollStateTonight, createUsageCounter, supabaseUsageStore,
} from '../api/legiscanBudget.js'

delete process.env.LEGISCAN_MONTHLY_BUDGET
process.env.LEGISCAN_VISITOR_DAILY_CAP = '2'
const client = await import('../api/legiscanClient.js')

let passed = 0
async function check(name, fn) {
  await fn()
  passed++
  console.log(`  ok  ${name}`)
}

// An atomic shared table, as add_legiscan_usage() is.
function fakeStore(rows = {}) {
  const store = {
    rows, calls: 0, down: false,
    async add(month, delta) {
      store.calls++
      if (store.down) throw new Error('relation "legiscan_usage" does not exist')
      rows[month] = (rows[month] || 0) + delta
      return rows[month]
    },
  }
  return store
}
const record = (counter, n) => { for (let i = 0; i < n; i++) counter.record() }

await check('the month is the UTC calendar month', () => {
  assert.equal(monthKey(new Date('2027-01-31T23:59:59Z')), '2027-01')
  assert.equal(monthKey(new Date('2027-02-01T00:00:00Z')), '2027-02')
  assert.equal(monthKey(new Date('2027-01-31T20:00:00-05:00')), '2027-02')
})

await check('the budget comes from the env var, or 10000', () => {
  assert.equal(parseMonthlyBudget('30000'), 30000)
  for (const bad of [undefined, '', '0', '-5', 'lots', '1.5']) assert.equal(parseMonthlyBudget(bad), 10000)
})

await check('the visitors\' daily allowance comes from the env var, or 250', () => {
  assert.equal(parseVisitorDailyCap('400'), 400)
  for (const bad of [undefined, '', '0', '-5', 'lots', '1.5']) assert.equal(parseVisitorDailyCap(bad), 250)
})

await check('background work stops at 85%, everything at 100%', () => {
  const at = n => budgetState(n, 10000)
  assert.deepEqual(at(0), { backgroundAllowed: true, exhausted: false })
  assert.deepEqual(at(8499), { backgroundAllowed: true, exhausted: false })
  assert.deepEqual(at(8500), { backgroundAllowed: false, exhausted: false })
  assert.deepEqual(at(9999), { backgroundAllowed: false, exhausted: false })
  assert.deepEqual(at(10000), { backgroundAllowed: false, exhausted: true })
})

await check('a state is polled nightly in session, 14 days after, then weekly', () => {
  const poll = (state, day, opts) => shouldPollStateTonight(state, new Date(`${day}T05:00:00Z`), opts)
  const nights = (state, from, n, opts) => Array.from({ length: n }, (_, i) =>
    poll(state, new Date(Date.parse(from) + i * 86400000).toISOString().slice(0, 10), opts)).filter(Boolean).length

  // January: Alabama convenes Feb 2. 2027-01-03 is a Sunday.
  assert.equal(poll('AL', '2027-01-01'), false)
  assert.equal(poll('AL', '2027-01-03'), true)
  assert.equal(nights('AL', '2027-01-04', 7), 1)
  // Off-year rows have no adjournment date.
  assert.equal(poll('TX', '2027-01-04'), false)
  assert.equal(poll('TX', '2027-01-10'), true)
  // Mid-session.
  assert.equal(nights('AL', '2027-03-01', 7), 7)
  // Scheduled adjournment May 13 (Thursday): nightly through May 27.
  assert.equal(nights('AL', '2027-05-13', 15), 15)
  assert.equal(poll('AL', '2027-05-28'), false)
  assert.equal(poll('AL', '2027-05-30'), true)
  // Months after.
  assert.equal(nights('AL', '2027-09-06', 7), 1)
  // The table runs out with the year: we no longer know, so poll.
  assert.equal(nights('AL', '2028-01-03', 7), 7)
  // Year-round, not in the table, and federal.
  for (const s of ['NY', 'DC', 'ZZ', 'US']) assert.equal(nights(s, '2027-08-02', 7), 7, s)

  // Budget guard: only states in session or unknown.
  const guard = { backgroundAllowed: false }
  assert.equal(nights('AL', '2027-09-06', 7, guard), 0)
  assert.equal(poll('AL', '2027-05-14', guard), false)
  for (const s of ['AL', 'NY', 'DC']) assert.equal(nights(s, '2027-03-01', 7, guard), 7, s)
})

await check('the count survives a restart and adds up across processes', async () => {
  const now = () => new Date('2027-01-10T00:00:00Z')
  const store = fakeStore({ '2027-01': 100 })
  const a = createUsageCounter({ store, now })
  const b = createUsageCounter({ store, now })
  record(a, 3)
  assert.equal(a.count(), 3)
  assert.equal(a.persisted(), false)
  await a.flush()
  assert.equal(a.count(), 103)
  assert.equal(a.persisted(), true)
  record(b, 2)
  await b.flush()
  assert.equal(b.count(), 105)
  await a.flush()
  assert.equal(a.count(), 105)
})

await check('writes are batched, and nothing is lost or sent twice', async () => {
  const store = fakeStore()
  const c = createUsageCounter({ store, flushEvery: 25, now: () => new Date('2027-01-10T00:00:00Z') })
  record(c, 24)
  await null
  assert.equal(store.calls, 0)
  record(c, 76)
  await Promise.all([c.flush(), c.flush()])
  record(c, 1)
  assert.equal(c.count(), 101)
  await c.flush()
  assert.equal(store.rows['2027-01'], 101)
  assert.ok(store.calls <= 8, `${store.calls} writes for 101 calls`)
})

await check('a new month starts at zero; leftovers go to the old one', async () => {
  let day = '2027-01-31T23:59:00Z'
  const store = fakeStore({ '2027-01': 9000 })
  const c = createUsageCounter({ store, now: () => new Date(day) })
  await c.flush()
  record(c, 5)
  assert.equal(c.count(), 9005)
  day = '2027-02-01T00:01:00Z'
  assert.equal(c.count(), 0)
  record(c, 2)
  await c.flush()
  assert.deepEqual(store.rows, { '2027-01': 9005, '2027-02': 2 })
  assert.equal(c.count(), 2)
})

await check('without the table it counts in memory, logs once, and recovers', async () => {
  const logs = []
  const store = fakeStore()
  store.down = true
  const c = createUsageCounter({ store, log: m => logs.push(m), now: () => new Date('2027-01-10T00:00:00Z') })
  record(c, 60)
  for (let i = 0; i < 5; i++) await c.flush()
  assert.equal(c.count(), 60)
  assert.equal(c.persisted(), false)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /create_legiscan_usage\.sql/)
  store.down = false
  await c.flush()
  assert.equal(c.count(), 60)
  assert.equal(store.rows['2027-01'], 60)
  assert.equal(c.persisted(), true)

  const noStore = createUsageCounter()
  record(noStore, 30)
  await noStore.flush()
  assert.equal(noStore.count(), 30)
})

await check('the Supabase store calls the function, and turns its error into a throw', async () => {
  const seen = []
  const reply = r => ({ rpc: (...args) => { seen.push(args); return { abortSignal: async () => r } } })
  assert.equal(await supabaseUsageStore(reply({ data: 7, error: null })).add('2027-01', 2), 7)
  assert.deepEqual(seen, [['add_legiscan_usage', { p_month: '2027-01', p_delta: 2 }]])
  await assert.rejects(supabaseUsageStore(reply({ data: null, error: { message: 'missing' } })).add('2027-01', 2), /missing/)
})

const realFetch = globalThis.fetch
const sent = []
globalThis.fetch = async (url, options) => {
  sent.push({ url, aborted: options.signal?.aborted ?? null })
  return { ok: true, status: 200 }
}
const URL_ = 'https://api.legiscan.com/?op=search'
try {
  await check('the timeout clock starts when the request is sent', async () => {
    // The third waits about 1200ms for its slot, far past its 300ms timeout.
    await Promise.all([1, 2, 3].map(() => client.legiscanFetch(URL_, { timeoutMs: 300 })))
    assert.deepEqual(sent.map(s => s.aborted), [false, false, false])
  })

  await check('a request that would queue too long is refused at once, unsent', async () => {
    sent.length = 0
    const before = client.legiscanCallCount()
    await new Promise(r => setTimeout(r, client.LEGISCAN_MIN_INTERVAL_MS)) // empty queue
    // Expected waits: 0, 600, 1200, 1800ms.
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => client.legiscanFetch(URL_, { maxQueueMs: 900 })))
    assert.deepEqual(results.map(r => r.status), ['fulfilled', 'fulfilled', 'rejected', 'rejected'])
    assert.match(results[3].reason.message, /queue is full/)
    assert.equal(sent.length, 2)
    assert.equal(client.legiscanCallCount() - before, 2)
    await client.legiscanFetch(URL_) // refused requests leave no one waiting
  })

  await check('visitors\' calls stop at their daily allowance; scheduled jobs go on', async () => {
    sent.length = 0
    assert.deepEqual(client.legiscanVisitorUsage(), { last24Hours: 0, limit: 2, exhausted: false })
    // Two allowed: the third is stopped after its wait, not sent. The call is
    // the visitor's however many steps later it is made.
    const visit = () => client.runForVisitor(async () => {
      await new Promise(r => setTimeout(r, 5))
      return client.legiscanFetch(URL_)
    })
    const results = await Promise.allSettled([visit(), visit(), visit()])
    assert.deepEqual(results.map(r => r.status), ['fulfilled', 'fulfilled', 'rejected'])
    const t = Date.now()
    await assert.rejects(visit(), /allowance for visitors spent \(2\)/)
    assert.ok(Date.now() - t < 100)
    assert.equal(sent.length, 2)
    await client.legiscanFetch(URL_)
    assert.equal(sent.length, 3)
    assert.deepEqual(client.legiscanVisitorUsage(), { last24Hours: 2, limit: 2, exhausted: true })
  })

  await check('at 100% a request fails at once; between 85% and 100% it is sent', async () => {
    const month = monthKey(new Date())
    sent.length = 0
    await client.startLegiscanUsage(fakeStore({ [month]: 9998 }))
    assert.equal(await client.legiscanBackgroundAllowed(), false)
    // Two left: the third is stopped after its wait, not sent.
    const results = await Promise.allSettled([1, 2, 3].map(() => client.legiscanFetch(URL_)))
    assert.deepEqual(results.map(r => r.status), ['fulfilled', 'fulfilled', 'rejected'])
    const t = Date.now()
    await assert.rejects(client.legiscanFetch(URL_), /monthly budget spent \(10000 of 10000\)/)
    assert.ok(Date.now() - t < 100)
    assert.equal(sent.length, 2)
    const usage = client.legiscanMonthlyUsage()
    assert.deepEqual([usage.count, usage.limit, usage.persisted, usage.alert85, usage.exhausted], [10000, 10000, true, true, true])
  })
} finally {
  globalThis.fetch = realFetch
}

console.log(`\n${passed} checks passed`)
