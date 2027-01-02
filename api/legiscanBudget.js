// LegiScan monthly budget: the decisions (pure) and the month counter that
// survives restarts. legiscanClient.js owns the one live counter.

import { getStateSession } from '../src/lib/stateSessions.js'

export const DEFAULT_MONTHLY_BUDGET = 10000
// From here on, only readers and in-session states may spend.
export const BACKGROUND_CUTOFF = 0.85

export function parseMonthlyBudget(raw) {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MONTHLY_BUDGET
}

export const DEFAULT_VISITOR_DAILY_CAP = 250

export function parseVisitorDailyCap(raw) {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_VISITOR_DAILY_CAP
}

// Calendar month in UTC, 'YYYY-MM'.
export function monthKey(d) {
  return d.toISOString().slice(0, 7)
}

export function budgetState(count, budget) {
  return {
    backgroundAllowed: count < budget * BACKGROUND_CUTOFF,
    exhausted: count >= budget,
  }
}

const POST_SESSION_DAYS = 14 // governors sign bills after sine die
const WEEKLY_POLL_DAY = 0 // Sunday UTC

/**
 * Should the nightly catalog sync spend a LegiScan call on this state?
 * In session, or we can't tell: every night. Otherwise nightly for 14 days
 * after adjournment, then weekly; neither once the budget guard is on.
 */
export function shouldPollStateTonight(state, now = new Date(), { backgroundAllowed = true } = {}) {
  const session = getStateSession(state, now)
  if (!session || session.status === 'in_session' || session.status === 'unknown') return true
  if (!backgroundAllowed) return false
  // adjournedOn is the scheduled date once a dated session has run out.
  const today = Date.parse(now.toISOString().slice(0, 10))
  const daysSince = (today - Date.parse(session.adjournedOn)) / 86400000
  if (daysSince <= POST_SESSION_DAYS) return true // NaN (no date) falls through
  return now.getUTCDay() === WEEKLY_POLL_DAY
}

/**
 * Month-to-date counter, kept in memory and added to a shared store in
 * batches. `store.add(month, delta)` atomically adds and resolves to the new
 * total across all processes; add(month, 0) just reads it.
 *
 * Accuracy: calls not yet flushed (under `flushEvery`, or a minute's worth:
 * see startLegiscanUsage) are lost if the process is killed without SIGTERM. A
 * flush whose reply is lost is sent again, so it can only over-count. Another
 * process's calls show up here at the next flush.
 *
 * With no store, or while it fails, the count is this process's own. Nothing
 * here throws, and recording a call never waits on the store.
 */
export function createUsageCounter({ store = null, now = () => new Date(), flushEvery = 25, log = console.warn } = {}) {
  const pending = new Map() // month → calls the store doesn't have yet
  let stored = { month: null, total: 0 } // last total the store gave us
  let sinceFlush = 0
  let failing = false
  let chain = Promise.resolve()

  async function flushOnce() {
    if (!store) return
    const current = monthKey(now())
    // Last month's leftovers are added to last month, not this one.
    for (const month of new Set([...pending.keys(), current])) {
      const delta = pending.get(month) || 0
      try {
        const total = Number(await store.add(month, delta))
        if (!Number.isFinite(total)) throw new Error('store returned no total')
        const left = (pending.get(month) || 0) - delta
        if (left > 0) pending.set(month, left)
        else pending.delete(month)
        if (month === current) stored = { month, total }
        if (failing) log('[legiscan-budget] month count is being saved again')
        failing = false
      } catch (err) {
        if (!failing) {
          log(`[legiscan-budget] can't save the month count, using this process's own (has supabase/create_legiscan_usage.sql been run?): ${err?.message || err}`)
        }
        failing = true
        return
      }
    }
  }

  // One flush at a time, so a delta is never sent twice.
  const flush = () => (chain = chain.then(flushOnce))

  return {
    record() {
      const month = monthKey(now())
      pending.set(month, (pending.get(month) || 0) + 1)
      if (++sinceFlush < flushEvery) return
      sinceFlush = 0 // now, not when the flush runs: a slow store must not get one per call
      flush()
    },
    count() {
      const month = monthKey(now())
      return (stored.month === month ? stored.total : 0) + (pending.get(month) || 0)
    },
    // True when count() includes the store's total for this month.
    persisted: () => !failing && stored.month === monthKey(now()),
    hasPending: () => pending.size > 0,
    flush,
  }
}

/** The store, backed by supabase/create_legiscan_usage.sql. */
export function supabaseUsageStore(supabase) {
  return {
    async add(month, delta) {
      const { data, error } = await supabase
        .rpc('add_legiscan_usage', { p_month: month, p_delta: delta })
        .abortSignal(AbortSignal.timeout(5000))
      if (error) throw new Error(error.message)
      return data
    },
  }
}
