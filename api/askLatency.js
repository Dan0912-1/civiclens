// Latency budget and instrumentation for "Ask about this bill"
// (POST /api/bill-question). Pure helpers, no network or Supabase, so
// scripts/test-ask-latency.mjs can test them directly.
//
// Ask usually answers in 1-1.5s. Two paths could stretch one question to 20s+:
//   A. The LLM call. Groq had a 25s timeout with the Haiku fallback inside the
//      same call, and generate() allowed 3 attempts, so the worst case was
//      (25s + Haiku) x 3. Ask now gives Groq ASK_GROQ_TIMEOUT_MS before it
//      fails over, and the whole generate loop shares one ASK_TOTAL_DEADLINE_MS.
//   B. Loading a state bill's text. Only bills.full_text was read, so a bill
//      whose text sat in bill_text_cache blocked on a live fetch (a CT PDF
//      with a 20s timeout). The cache is now read first, and a live fetch is
//      capped at ASK_LIVE_TEXT_TIMEOUT_MS.

export const ASK_TOTAL_DEADLINE_MS = 12000
export const ASK_GROQ_TIMEOUT_MS = 7000
// Don't start a regenerate with less than this left: it would only time out.
export const ASK_MIN_ATTEMPT_MS = 2500
export const ASK_MAX_ATTEMPTS = 3
export const ASK_LIVE_TEXT_TIMEOUT_MS = 5000
// Same floor /api/bill/:congress/:type/:number/text uses: shorter cached text
// is a failed extraction, not a bill.
const MIN_CACHED_TEXT_CHARS = 200

export function createDeadline(totalMs, now = Date.now) {
  const deadline = now() + totalMs
  return { deadline, remaining: () => Math.max(0, deadline - now()) }
}

// Whether attempt number `attempt` (0-based) may start. The first attempt
// always runs; later ones need ASK_MIN_ATTEMPT_MS left.
export function canStartAttempt({ attempt, remainingMs, maxAttempts = ASK_MAX_ATTEMPTS, minAttemptMs = ASK_MIN_ATTEMPT_MS }) {
  if (attempt >= maxAttempts) return false
  return attempt === 0 || remainingMs >= minAttemptMs
}

// Backoff before a retry, shortened so the retry still has a full
// ASK_MIN_ATTEMPT_MS after it.
export function retryPauseMs(attempt, remainingMs, { jitterMs = 0, minAttemptMs = ASK_MIN_ATTEMPT_MS } = {}) {
  const pause = 600 * 2 ** attempt + jitterMs
  return Math.max(0, Math.min(pause, remainingMs - minAttemptMs))
}

// A provider timeout clipped to what's left of a deadline (null = no deadline).
export function clipTimeoutMs(ms, remainingMs) {
  return Math.max(1, Math.min(ms, remainingMs ?? Infinity))
}

// Wait up to `ms` for a promise. A late rejection is swallowed, so the work
// can keep running in the background (a live text fetch saves its result to
// bills.full_text for the next question) without an unhandled rejection.
export function settleWithin(promise, ms) {
  let timer
  const settled = Promise.resolve(promise).then(
    value => ({ timedOut: false, value, error: null }),
    error => ({ timedOut: false, value: null, error }),
  )
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve({ timedOut: true, value: null, error: null }), ms)
  })
  return Promise.race([settled, timeout]).finally(() => clearTimeout(timer))
}

export function textCacheKeyForRow(row) {
  return row?.legiscan_bill_id ? `bt-ls-${row.legiscan_bill_id}` : null
}

/**
 * Text for a state bill row, cheapest source first:
 *   1. row.full_text                          → source 'full_text'
 *   2. bill_text_cache (bt-ls-<legiscan id>)  → source 'text_cache'
 *   3. live fetch (openstates_id rows only), capped at liveTimeoutMs
 *                                             → 'live', 'live_timeout' or 'live_miss'
 * Nothing usable → 'none'. Returns { text, source, version, origin, cached }.
 * `cached` is the bill_text_cache row on a cache hit, for a backfill.
 *
 * deps:
 *   readTextCache(key) → row | null  (getBillTextFromSupabase)
 *   isStaleCache(row)  → boolean     (isStaleBillTextCache)
 *   liveFetch()        → Promise<string | null>
 */
export async function resolveStateQuestionText(row, { readTextCache, isStaleCache = () => false, liveFetch, liveTimeoutMs = ASK_LIVE_TEXT_TIMEOUT_MS } = {}) {
  const miss = source => ({ text: null, source, version: '', origin: undefined, cached: null })
  if (!row) return miss('none')
  if (row.full_text) {
    return { text: row.full_text, source: 'full_text', version: 'local', origin: 'local', cached: null }
  }
  const cacheKey = textCacheKeyForRow(row)
  if (cacheKey && readTextCache) {
    let cached = null
    try { cached = await readTextCache(cacheKey) } catch { cached = null }
    if (cached?.bill_text && cached.bill_text.length > MIN_CACHED_TEXT_CHARS && !isStaleCache(cached)) {
      // Vendor text: no origin, so the reader-facing source line doesn't
      // credit our own database for it.
      return { text: cached.bill_text, source: 'text_cache', version: cached.version || '', origin: undefined, cached }
    }
  }
  if (row.openstates_id && liveFetch) {
    const r = await settleWithin(liveFetch(), liveTimeoutMs)
    if (r.timedOut) return miss('live_timeout')
    if (r.error || !r.value) return miss('live_miss')
    return { text: r.value, source: 'live', version: 'openstates_html', origin: undefined, cached: null }
  }
  return miss('none')
}

// ── Instrumentation ─────────────────────────────────────────────────────────
// Only timings and labels: no question text, profile or bill text.

export function createAskTimings() {
  return {
    answer: 'llm', // llm | cache | joined | fixed
    textSource: null, // memo | full_text | text_cache | live | live_timeout | live_miss | none
    textMs: 0,
    llmMs: 0,
    provider: null,
    attempts: 0,
    failover: false,
    deadlineHit: false,
  }
}

const TOKEN_SAFE = /[^A-Za-z0-9_.-]/g
const desc = v => String(v).replace(TOKEN_SAFE, '_')

export function formatServerTiming(t, totalMs) {
  const parts = []
  if (t.textSource) parts.push(`text;desc="${desc(t.textSource)}";dur=${Math.round(t.textMs)}`)
  if (t.attempts) {
    parts.push(`llm;desc="${desc(t.provider || 'none')}";dur=${Math.round(t.llmMs)}`)
    parts.push(`attempts;desc="${t.attempts}"`)
    if (t.failover) parts.push('failover')
    if (t.deadlineHit) parts.push('deadline')
  }
  parts.push(`answer;desc="${desc(t.answer)}"`)
  if (totalMs != null) parts.push(`total;dur=${Math.round(totalMs)}`)
  return parts.join(', ')
}

export function formatAskTimingLog(label, t, totalMs) {
  return `[ask-timing] ${label} answer=${t.answer} text=${t.textSource || '-'} text_ms=${Math.round(t.textMs)}` +
    ` llm_ms=${Math.round(t.llmMs)} provider=${t.provider || '-'} attempts=${t.attempts}` +
    ` failover=${t.failover}${t.deadlineHit ? ' deadline=hit' : ''} total_ms=${Math.round(totalMs)}`
}
