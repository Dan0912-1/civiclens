#!/usr/bin/env node
// Latency budget for "Ask about this bill" (api/askLatency.js): the deadline
// across LLM attempts, the state-bill text order (full_text, bill_text_cache,
// capped live fetch) and the timing output. No network.
import assert from 'node:assert/strict'
import {
  ASK_TOTAL_DEADLINE_MS,
  ASK_GROQ_TIMEOUT_MS,
  ASK_MIN_ATTEMPT_MS,
  ASK_MAX_ATTEMPTS,
  createDeadline,
  canStartAttempt,
  retryPauseMs,
  clipTimeoutMs,
  settleWithin,
  textCacheKeyForRow,
  resolveStateQuestionText,
  createAskTimings,
  formatServerTiming,
  formatAskTimingLog,
} from '../api/askLatency.js'
import { groqIsUsable, llmCallBlocked } from '../api/llmAvailability.js'

let unhandled = null
process.on('unhandledRejection', err => { unhandled = err })

// ── Provider availability ────────────────────────────────────────────────────
// A pause or spend cap on the backup (Claude) blocks nothing while Groq works.
{
  const now = 1000
  const up = { groqConfigured: true, groqDisabledUntil: 0, now }
  assert.equal(llmCallBlocked({ claudeBlocked: true, ...up }), false)
  assert.equal(llmCallBlocked({ claudeBlocked: true, ...up, groqDisabledUntil: 2000 }), true, 'Groq switched off too')
  assert.equal(llmCallBlocked({ claudeBlocked: true, ...up, groqDisabledUntil: 1000 }), false, 'Groq back on')
  assert.equal(llmCallBlocked({ claudeBlocked: true, groqConfigured: false, now }), true, 'Claude is the only provider')
  assert.equal(llmCallBlocked({ claudeBlocked: false, groqConfigured: false, now }), false)
  assert.equal(groqIsUsable({ groqConfigured: false, now }), false)
}

// ── A. Deadline across attempts ──────────────────────────────────────────────
// Groq must fail over well inside the total budget, leaving Haiku real time.
assert.ok(ASK_GROQ_TIMEOUT_MS + 4000 <= ASK_TOTAL_DEADLINE_MS)
assert.equal(ASK_MAX_ATTEMPTS, 3)

let clock = 1000
const now = () => clock
const budget = createDeadline(12000, now)
assert.equal(budget.deadline, 13000)
assert.equal(budget.remaining(), 12000)
clock = 20000
assert.equal(budget.remaining(), 0, 'remaining never goes negative')

// The first attempt always runs, even with nothing left.
assert.equal(canStartAttempt({ attempt: 0, remainingMs: 0 }), true)
assert.equal(canStartAttempt({ attempt: 1, remainingMs: ASK_MIN_ATTEMPT_MS }), true)
assert.equal(canStartAttempt({ attempt: 1, remainingMs: ASK_MIN_ATTEMPT_MS - 1 }), false)
assert.equal(canStartAttempt({ attempt: 2, remainingMs: 10000 }), true)
assert.equal(canStartAttempt({ attempt: 3, remainingMs: 10000 }), false, 'never more than 3 attempts')

// Old worst case: (25s Groq + 25s Haiku) x 3 plus backoff. Simulate every
// provider call running to its timeout: the loop stops once the budget is spent.
{
  let t = 0
  const b = createDeadline(ASK_TOTAL_DEADLINE_MS, () => t)
  let attempts = 0
  for (let attempt = 0; attempt < ASK_MAX_ATTEMPTS; attempt++) {
    if (!canStartAttempt({ attempt, remainingMs: b.remaining() })) break
    attempts++
    const groq = clipTimeoutMs(ASK_GROQ_TIMEOUT_MS, b.remaining())
    t += groq
    t += clipTimeoutMs(25000, b.remaining()) // Haiku gets what's left
    t += retryPauseMs(attempt, b.remaining())
  }
  assert.equal(attempts, 1)
  assert.ok(t <= ASK_TOTAL_DEADLINE_MS, `all-timeouts run took ${t}ms`)
}
// Fast failures (Groq 500 + Haiku 500 in ~200ms) still get their retries.
{
  let t = 0
  const b = createDeadline(ASK_TOTAL_DEADLINE_MS, () => t)
  let attempts = 0
  for (let attempt = 0; attempt < ASK_MAX_ATTEMPTS; attempt++) {
    if (!canStartAttempt({ attempt, remainingMs: b.remaining() })) break
    attempts++
    t += 200
    t += retryPauseMs(attempt, b.remaining())
  }
  assert.equal(attempts, 3)
}

// Backoff is shortened so the retry after it still has ASK_MIN_ATTEMPT_MS.
assert.equal(retryPauseMs(0, 10000), 600)
assert.equal(retryPauseMs(1, 10000, { jitterMs: 100 }), 1300)
assert.equal(retryPauseMs(2, ASK_MIN_ATTEMPT_MS + 500), 500)
assert.equal(retryPauseMs(0, 1000), 0)

assert.equal(clipTimeoutMs(7000, null), 7000, 'no deadline: timeout unchanged (personalize)')
assert.equal(clipTimeoutMs(7000, 3000), 3000)
assert.equal(clipTimeoutMs(7000, 0), 1)

// ── settleWithin ─────────────────────────────────────────────────────────────
const sleep = (ms, v) => new Promise(r => setTimeout(() => r(v), ms))
assert.deepEqual(await settleWithin(sleep(5, 'x'), 200), { timedOut: false, value: 'x', error: null })
{
  const started = Date.now()
  const r = await settleWithin(sleep(1000, 'late'), 30)
  assert.equal(r.timedOut, true)
  assert.ok(Date.now() - started < 500)
}
{
  const r = await settleWithin(Promise.reject(new Error('boom')), 100)
  assert.equal(r.timedOut, false)
  assert.equal(r.error.message, 'boom')
}
// A fetch that rejects after the cap must not surface as an unhandled rejection.
{
  const late = new Promise((_, reject) => setTimeout(() => reject(new Error('late failure')), 40))
  const r = await settleWithin(late, 10)
  assert.equal(r.timedOut, true)
  await sleep(80)
  assert.equal(unhandled, null)
}

// ── B. State bill text order ─────────────────────────────────────────────────
const TEXT = 'Section 1. '.repeat(40) + 'The commissioner shall establish a program.'
const calls = []
const deps = (over = {}) => ({
  readTextCache: async key => { calls.push(['cache', key]); return over.cacheRow ?? null },
  isStaleCache: row => (row.word_count || 0) < 50,
  liveFetch: () => { calls.push(['live']); return over.live ?? Promise.resolve(null) },
  liveTimeoutMs: over.liveTimeoutMs ?? 200,
})
const ctRow = { id: 7, openstates_id: 'ocd-bill/x', legiscan_bill_id: 1987654, full_text: null }

assert.equal(textCacheKeyForRow(ctRow), 'bt-ls-1987654', 'same key personalization writes')
assert.equal(textCacheKeyForRow({ openstates_id: 'x' }), null)

// full_text wins; nothing else is read.
calls.length = 0
{
  const r = await resolveStateQuestionText({ ...ctRow, full_text: TEXT }, deps())
  assert.equal(r.source, 'full_text')
  assert.equal(r.origin, 'local')
  assert.equal(r.text, TEXT)
  assert.deepEqual(calls, [])
}
// bill_text_cache is read before any live fetch, by bt-ls-<legiscan id>.
calls.length = 0
{
  const cacheRow = { bill_text: TEXT, word_count: 500, version: 'Introduced' }
  const r = await resolveStateQuestionText(ctRow, deps({ cacheRow }))
  assert.equal(r.source, 'text_cache')
  assert.equal(r.text, TEXT)
  assert.equal(r.version, 'Introduced')
  assert.equal(r.origin, undefined, 'vendor text is not credited to our database')
  assert.equal(r.cached, cacheRow, 'cache row handed back for the full_text backfill')
  assert.deepEqual(calls, [['cache', 'bt-ls-1987654']])
}
// A stale or too-short cache row falls through to the live fetch.
for (const cacheRow of [{ bill_text: TEXT, word_count: 3 }, { bill_text: 'short', word_count: 500 }]) {
  calls.length = 0
  const r = await resolveStateQuestionText(ctRow, deps({ cacheRow, live: Promise.resolve(TEXT) }))
  assert.equal(r.source, 'live')
  assert.equal(r.version, 'openstates_html')
  assert.deepEqual(calls, [['cache', 'bt-ls-1987654'], ['live']])
}
// A cache read that throws is a miss, not an error.
{
  const r = await resolveStateQuestionText(ctRow, { ...deps({ live: Promise.resolve(TEXT) }), readTextCache: async () => { throw new Error('db down') } })
  assert.equal(r.source, 'live')
}
// No legiscan id: no cache read.
calls.length = 0
{
  const r = await resolveStateQuestionText({ ...ctRow, legiscan_bill_id: null }, deps({ live: Promise.resolve(TEXT) }))
  assert.equal(r.source, 'live')
  assert.deepEqual(calls, [['live']])
}
// A slow live fetch (the 20s CT PDF) is cut off at the cap.
{
  const started = Date.now()
  const r = await resolveStateQuestionText(ctRow, deps({ live: sleep(2000, TEXT), liveTimeoutMs: 50 }))
  assert.equal(r.source, 'live_timeout')
  assert.equal(r.text, null)
  assert.ok(Date.now() - started < 1000, 'answered without waiting for the fetch')
}
{
  const r = await resolveStateQuestionText(ctRow, deps({ live: Promise.resolve(null) }))
  assert.equal(r.source, 'live_miss')
  const r2 = await resolveStateQuestionText(ctRow, deps({ live: Promise.reject(new Error('Open States 500')) }))
  assert.equal(r2.source, 'live_miss')
}
// No openstates_id: never fetched live on the Ask path.
calls.length = 0
{
  const r = await resolveStateQuestionText({ ...ctRow, openstates_id: null }, deps({ live: Promise.resolve(TEXT) }))
  assert.equal(r.source, 'none')
  assert.deepEqual(calls, [['cache', 'bt-ls-1987654']])
}
assert.equal((await resolveStateQuestionText(null, deps())).source, 'none')

// ── C. Timings ───────────────────────────────────────────────────────────────
{
  const t = createAskTimings()
  assert.equal(formatServerTiming(t, 3), 'answer;desc="llm", total;dur=3')
  Object.assign(t, { textSource: 'text_cache', textMs: 41.6, llmMs: 7412, provider: 'haiku', attempts: 2, failover: true, deadlineHit: true })
  assert.equal(
    formatServerTiming(t, 7480),
    'text;desc="text_cache";dur=42, llm;desc="haiku";dur=7412, attempts;desc="2", failover, deadline, answer;desc="llm", total;dur=7480',
  )
  const line = formatAskTimingLog('CT-2026-hb5323', t, 7480)
  assert.equal(line, '[ask-timing] CT-2026-hb5323 answer=llm text=text_cache text_ms=42 llm_ms=7412 provider=haiku attempts=2 failover=true deadline=hit total_ms=7480')
  // Header values can't break out of their quotes.
  t.textSource = 'a"b, c'
  assert.match(formatServerTiming(t, 1), /^text;desc="a_b__c"/)
}
{
  const t = { ...createAskTimings(), answer: 'cache', textSource: 'memo', textMs: 0 }
  assert.equal(formatServerTiming(t, 2), 'text;desc="memo";dur=0, answer;desc="cache", total;dur=2')
}

assert.equal(unhandled, null)
console.log('✓ ask latency tests passed')
