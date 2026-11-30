// Keeping a federal bill's CRS summary in step with its text.
//
// HR 2347 (119th): the Senate passed a substitute on 2026-11-19 that turned a
// tax exclusion for damages awards (the "Survivor Justice Tax Prevention
// Act") into the 71,000-word "Bipartisan American Affordability and Jobs Act
// of 2026". We store the new text and title, but bills.crs_summary was written
// once by the Congress sync (Phase 3 only filled NULLs) and still described
// the old bill. reconcileCrsWithText (server.js) already kept that summary out
// of Ask and personalize, but the bill page's `description` and the bot
// prerender's "What it does" served it as is.
//
// This module is the one place that decides what summary to show:
//   • resolveSummary()  pure: the stored CRS, unless it describes the text the
//                       current version replaced (crsSummaryIsStale)
//   • createCrsResolver() the read path: on a stale summary, asks Congress.gov
//                       for its latest summary, writes it back best-effort,
//                       and otherwise leaves the blurb out
//   • latestCongressSummary() picks the newest of Congress.gov's summaries,
//                       shared with the sync's Phase 3
//
// No migration: it only reads and updates existing columns.

import { crsSummaryIsStale } from './billExcerpt.js'

const CONGRESS_SUMMARIES_BASE = 'https://api.congress.gov/v3'
const SUBSTITUTE_TYPES = new Set(['hr', 's', 'hjres', 'sjres'])

export function cleanSummaryText(html) {
  return String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()
}

/**
 * The newest summary in a Congress.gov /summaries response. They come oldest
 * first, but sort anyway: by the action the summary describes, then by when
 * CRS last updated it.
 */
export function latestCongressSummary(summaries) {
  const list = (Array.isArray(summaries) ? summaries : []).filter(s => s && s.text)
  if (!list.length) return null
  const key = s => `${s.actionDate || ''}|${s.updateDate || ''}`
  const latest = list.reduce((best, s) => (key(s) >= key(best) ? s : best))
  return {
    text: cleanSummaryText(latest.text),
    actionDesc: latest.actionDesc || '',
    actionDate: latest.actionDate || '',
    versionCode: latest.versionCode || '',
  }
}

/**
 * True when a stored row could hold a summary of replaced text: a federal
 * bill (not a resolution) with a CRS summary whose stored text is past its
 * introduced version. An introduced text has nothing before it to replace, so
 * most bills never need their full text loaded for the check.
 */
export function mayHaveReplacedText(row, billType) {
  if (!row?.crs_summary) return false
  if (!SUBSTITUTE_TYPES.has(String(billType || row.bill_type || '').toLowerCase())) return false
  const version = String(row.text_version || '').trim()
  return !!version && !/^introduced\b/i.test(version)
}

/**
 * The summary to show for a stored federal row, and whether the stored CRS
 * was stale. `text` is the bill's current full text (only needed when
 * mayHaveReplacedText). A stale CRS is never shown: with no fresh summary the
 * caller shows nothing rather than the wrong bill. `description` is used only
 * when it isn't the same stale summary.
 */
export function resolveSummary({ crsSummary, description, text, billType }) {
  const crs = String(crsSummary || '').trim()
  const desc = String(description || '').trim()
  if (!crs) return { summary: desc, stale: false }
  if (!crsSummaryIsStale({ crsSummary: crs, text, billType })) return { summary: crs, stale: false }
  const descUsable = desc && desc !== crs && !crsSummaryIsStale({ crsSummary: desc, text, billType })
  return { summary: descUsable ? desc : '', stale: true }
}

/**
 * Congress.gov's latest summary for a bill, or null. Never throws.
 */
export async function fetchLatestCongressSummary({ congress, type, number, apiKey, timeoutMs = 4000, fetchImpl = fetch }) {
  if (!apiKey) return null
  try {
    const url = `${CONGRESS_SUMMARIES_BASE}/bill/${encodeURIComponent(congress)}/${encodeURIComponent(String(type).toLowerCase())}/${encodeURIComponent(number)}/summaries?format=json`
    const resp = await fetchImpl(url, { headers: { 'X-Api-Key': apiKey }, signal: AbortSignal.timeout(timeoutMs) })
    if (!resp.ok) return null
    const data = await resp.json()
    return latestCongressSummary(data?.summaries)
  } catch {
    return null
  }
}

/**
 * The read path used by the bill page (GET /api/bill/...) and the bot
 * prerender. `resolve(row, { congress, type, number })` returns
 * { summary, stale, refreshed }:
 *   - not stale: the stored CRS (or description), no network
 *   - stale: Congress.gov's latest summary when it now matches the text
 *     (written back to bills.crs_summary best-effort, never awaited), else ''
 *
 * A Congress.gov miss is remembered for six hours per bill so a popular page
 * doesn't ask on every cache miss. `onRefreshed(congressBillId)` lets the
 * server drop cached detail / prerender / bill-text entries after a write.
 */
export function createCrsResolver({ supabase, apiKey, getCache, setCache, onRefreshed = () => {}, fetchImpl = fetch, log = console } = {}) {
  async function loadText(congressBillId) {
    if (!supabase) return null
    try {
      const { data } = await supabase.from('bills').select('full_text').eq('congress_bill_id', congressBillId).maybeSingle()
      return data?.full_text || null
    } catch {
      return null
    }
  }

  return async function resolve(row, { congress, type, number }) {
    const billType = String(type || row?.bill_type || '').toLowerCase()
    const base = { summary: String(row?.crs_summary || row?.description || '').trim(), stale: false, refreshed: false }
    if (!row || !mayHaveReplacedText(row, billType)) return base
    const congressBillId = `${congress}-${billType}-${number}`
    const text = row.full_text || await loadText(congressBillId)
    const resolved = resolveSummary({ crsSummary: row.crs_summary, description: row.description, text, billType })
    if (!resolved.stale) return { ...resolved, refreshed: false }

    const missKey = `crs-refresh-miss-${congressBillId}`
    if (getCache?.(missKey)) return { ...resolved, refreshed: false }
    const latest = await fetchLatestCongressSummary({ congress, type: billType, number, apiKey, fetchImpl })
    const usable = latest?.text
      && latest.text !== cleanSummaryText(row.crs_summary)
      && !crsSummaryIsStale({ crsSummary: latest.text, text, billType })
    if (!usable) {
      setCache?.(missKey, true, 1000 * 60 * 60 * 6)
      log.log?.(`[crs] ${congressBillId}: stored CRS describes replaced text and Congress.gov has no newer summary; leaving it out`)
      return { ...resolved, refreshed: false }
    }

    log.log?.(`[crs] ${congressBillId}: replacing stale CRS with Congress.gov's ${latest.actionDesc || 'latest'} summary (${latest.actionDate || 'undated'})`)
    if (supabase) {
      // Best-effort and not awaited: the response never waits on the write.
      Promise.resolve()
        .then(() => supabase.from('bills').update({ crs_summary: latest.text }).eq('congress_bill_id', congressBillId))
        .then((r) => {
          if (r?.error) log.error?.(`[crs] ${congressBillId}: write-back failed:`, r.error.message)
          else onRefreshed(congressBillId)
        })
        .catch(err => log.error?.(`[crs] ${congressBillId}: write-back failed:`, err?.message))
    }
    return { summary: latest.text, stale: true, refreshed: true }
  }
}
