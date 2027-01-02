// Shared LegiScan HTTP gate: one serial queue + one usage counter for every
// LegiScan call this process makes (server.js runtime/prewarm and billSync's
// daily catalog alike).
//
// Why: from 2026-10-01 the LegiScan Public API allows 10,000 queries/month and
// a sliding-window rate of ~2 requests/second, and keys that break the terms
// (CC BY 4.0 attribution, one key per user) are permanently banned from
// 2026-11-01. Before this module, the weekday prewarm fired six searches in
// parallel and the catalog sync paced itself separately, so bursts could
// exceed 2 req/s.
//
// ONE KEY ONLY. Every call goes out under LEGISCAN_API_KEY. Do not register or
// configure a second key for prewarm, backfills or scripts: LegiScan's one-key
// rule treats that as quota evasion and bans every key involved.

import { AsyncLocalStorage } from 'node:async_hooks'
import { monthKey, parseMonthlyBudget, parseVisitorDailyCap, budgetState, createUsageCounter } from './legiscanBudget.js'
import { createRefreshLimiter } from './billCacheFreshness.js'

// Minimum gap between the START of two consecutive LegiScan requests. 600ms
// keeps us at ≤1.67 req/s, under the ~2 req/s window with headroom.
export const LEGISCAN_MIN_INTERVAL_MS = 600

// Monthly allowance from 2026-10-01. Background work stops at 85% of it, all
// calls at 100% (see legiscanBudget.js). Override: LEGISCAN_MONTHLY_BUDGET.
export const LEGISCAN_MONTHLY_LIMIT = parseMonthlyBudget(process.env.LEGISCAN_MONTHLY_BUDGET)

// Most calls that visitors' requests may cause in any 24 hours, so one visitor
// can't spend the month and stop the nightly sync. Scheduled jobs and scripts
// don't count toward it. Override: LEGISCAN_VISITOR_DAILY_CAP.
export const LEGISCAN_VISITOR_DAILY_LIMIT = parseVisitorDailyCap(process.env.LEGISCAN_VISITOR_DAILY_CAP)

// Longest a request may wait for its start slot. Past this it is refused at
// once, unsent and uncounted, so nobody waits forever at the back of a queue.
// 30s is about 50 requests ahead: a whole class searching at once gets through.
// A caller's timeoutMs starts after the wait, so its overall cap is the sum.
export const LEGISCAN_MAX_QUEUE_MS = 30000

let _chain = Promise.resolve()
let _lastStart = 0
let _waiting = 0
let _lifetime = 0

// The month count the budget is enforced on. In memory until
// startLegiscanUsage() gives it a store that survives restarts.
let _counter = createUsageCounter()

// Per-op detail is in-memory and per process: it resets on restart/redeploy.
// `countingSince` says how much of the month they cover, so nobody mistakes a
// post-restart count for the whole month.
const PROCESS_STARTED_AT = new Date()
const _usage = {
  month: monthKey(PROCESS_STARTED_AT),
  countingSince: PROCESS_STARTED_AT.toISOString(),
  total: 0,
  byOp: {},
  errors: 0,
  http429: 0,
}

function rollMonth(now) {
  const key = monthKey(now)
  if (key === _usage.month) return
  _usage.month = key
  _usage.countingSince = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
  _usage.total = 0
  _usage.byOp = {}
  _usage.errors = 0
  _usage.http429 = 0
}

function opFromUrl(url) {
  try { return new URL(url).searchParams.get('op') || 'unknown' } catch { return 'unknown' }
}

// Reserve the next start slot. Slots are handed out strictly in call order,
// LEGISCAN_MIN_INTERVAL_MS apart. Only the START is serialized: a slow
// response (getMasterList for a big state can take 10s+) must not make a
// student's bill-detail request wait behind it, and the rate limit is on
// request starts. Callers that must be strictly one-at-a-time (prewarm)
// additionally await each call before issuing the next.
function reserveSlot(maxQueueMs) {
  const expectedWait = Math.max(0, _lastStart + LEGISCAN_MIN_INTERVAL_MS - Date.now())
    + _waiting * LEGISCAN_MIN_INTERVAL_MS
  if (expectedWait > maxQueueMs) {
    return Promise.reject(new Error(`LegiScan queue is full (${_waiting} requests waiting)`))
  }
  _waiting++
  const slot = _chain.then(async () => {
    const wait = _lastStart + LEGISCAN_MIN_INTERVAL_MS - Date.now()
    if (wait > 0) await new Promise(r => setTimeout(r, wait))
    _lastStart = Date.now()
  }).finally(() => { _waiting-- })
  _chain = slot.catch(() => {})
  return slot
}

function assertBudgetLeft() {
  const count = _counter.count()
  if (budgetState(count, LEGISCAN_MONTHLY_LIMIT).exhausted) {
    throw new Error(`LegiScan monthly budget spent (${count} of ${LEGISCAN_MONTHLY_LIMIT})`)
  }
}

// Set while a visitor's request is being handled, including work it leaves
// running after the answer. Callers many functions down need not say who
// they work for.
const _visitorRequest = new AsyncLocalStorage()
const _allowVisitorCall = createRefreshLimiter({ max: LEGISCAN_VISITOR_DAILY_LIMIT })

/** Run `fn`, counting every LegiScan call it leads to as caused by a visitor. */
export function runForVisitor(fn) {
  return _visitorRequest.run(true, fn)
}

function visitorCapError() {
  return new Error(`LegiScan daily allowance for visitors spent (${LEGISCAN_VISITOR_DAILY_LIMIT})`)
}

/** Calls caused by visitors in the last 24 hours, by this process since it started. */
export function legiscanVisitorUsage() {
  const count = _allowVisitorCall.count()
  return { last24Hours: count, limit: LEGISCAN_VISITOR_DAILY_LIMIT, exhausted: count >= LEGISCAN_VISITOR_DAILY_LIMIT }
}

/**
 * Keep the month count in `store` (see createUsageCounter): load it now, then
 * save new calls every minute. An idle minute costs no write.
 */
export function startLegiscanUsage(store) {
  _counter = createUsageCounter({ store })
  setInterval(() => {
    if (_counter.hasPending() || !_counter.persisted()) _counter.flush()
  }, 60000).unref()
  return _counter.flush()
}

/** Save unsaved calls and refresh the month total. Never rejects. */
export function flushLegiscanUsage() {
  return _counter.flush()
}

/**
 * May non-reader work (prewarm, polling adjourned states) spend LegiScan
 * calls? Refreshes the month total first. Readers are never asked this.
 */
export async function legiscanBackgroundAllowed() {
  await _counter.flush()
  return budgetState(_counter.count(), LEGISCAN_MONTHLY_LIMIT).backgroundAllowed
}

/**
 * fetch() for api.legiscan.com, gated by the process-wide start queue
 * (≥ LEGISCAN_MIN_INTERVAL_MS between request starts) and counted toward the
 * monthly usage. Same signature and return value as fetch, plus two options;
 * callers keep their own error handling.
 *
 * timeoutMs   aborts the request this long after it is SENT. Use it instead
 *             of AbortSignal.timeout(), whose clock runs during the queue wait.
 * maxQueueMs  see LEGISCAN_MAX_QUEUE_MS.
 *
 * Throws without sending anything once the month's budget is spent, or, in a
 * visitor's request (runForVisitor), the day's allowance for visitors.
 */
export async function legiscanFetch(url, { timeoutMs, maxQueueMs = LEGISCAN_MAX_QUEUE_MS, ...options } = {}) {
  const forVisitor = _visitorRequest.getStore() === true
  assertBudgetLeft()
  if (forVisitor && legiscanVisitorUsage().exhausted) throw visitorCapError()
  await reserveSlot(maxQueueMs)
  assertBudgetLeft() // the calls ahead of us may have spent the rest
  if (forVisitor && !_allowVisitorCall('call')) throw visitorCapError()
  if (timeoutMs) options.signal = AbortSignal.timeout(timeoutMs)
  rollMonth(new Date())
  _counter.record()
  const op = opFromUrl(url)
  _lifetime++
  _usage.total++
  _usage.byOp[op] = (_usage.byOp[op] || 0) + 1
  try {
    const resp = await fetch(url, options)
    if (resp.status === 429) _usage.http429++
    if (!resp.ok) _usage.errors++
    return resp
  } catch (err) {
    _usage.errors++
    throw err
  }
}

/**
 * Total LegiScan requests issued by this process since it started (monotonic,
 * unaffected by month rollover). Jobs diff this before/after a run.
 */
export function legiscanCallCount() {
  return _lifetime
}

/**
 * Month-to-date usage. `count` is what the budget is enforced on. With
 * `persisted` true it covers every restart and process since the
 * legiscan_usage table was created; with it false, only this process, and then
 * it is a lower bound unless `complete` (up since the start of the month).
 * processCount, byOp, errors and http429 are always this process alone.
 */
export function legiscanMonthlyUsage() {
  rollMonth(new Date())
  const monthStart = Date.UTC(
    Number(_usage.month.slice(0, 4)), Number(_usage.month.slice(5, 7)) - 1, 1
  )
  const complete = PROCESS_STARTED_AT.getTime() <= monthStart
  const count = _counter.count()
  const fraction = count / LEGISCAN_MONTHLY_LIMIT
  const { backgroundAllowed, exhausted } = budgetState(count, LEGISCAN_MONTHLY_LIMIT)
  return {
    month: _usage.month,
    countingSince: _usage.countingSince,
    complete,
    persisted: _counter.persisted(),
    count,
    processCount: _usage.total,
    byOp: { ..._usage.byOp },
    errors: _usage.errors,
    http429: _usage.http429,
    limit: LEGISCAN_MONTHLY_LIMIT,
    fractionOfLimit: Number(fraction.toFixed(4)),
    alert60: fraction >= 0.6,
    alert85: !backgroundAllowed,
    exhausted,
  }
}
