// Browse bills straight from our own `bills` table: filter by level (Congress
// or one state), topic, stage, chamber and keyword, sort, and page with
// "Load more". Powers the topic pages (/topics/:slug) and, later, browsing on
// /search without a keyword.
//
// Everything here reads Supabase only. It never calls an upstream search
// service, so browsing costs no third-party quota.
//
// Only feed_eligible rows are listed (the curated pool of substantive bills
// with text), the same pool the personalized feed draws from, so a browse list
// never fills up with post-office namings. A state with too few of those also
// lists bills we hold no text for (see withoutText).

import {
  parseBillNumberQuery, billRowToSearchCard, sanitizeKeyword,
  keywordTerms, termFilter, compareKeywordHits, UNICAMERAL_LEVELS,
} from './billSearch.js'
import { US_STATE_NAMES, stateBillPath, sessionPhrase } from './stateBills.js'
import { deriveStage } from './billStatus.js'
import { dropTwinRows } from './billSync.js'
import { CEREMONIAL_TITLE_PATTERNS } from './billRanker.js'
import { ordinal } from '../src/lib/ordinal.js'
import { cleanSummaryText } from '../src/lib/billSummary.js'
import { stageDisplayLabel, endedCongressStatus } from '../src/lib/billStage.js'

export const BROWSE_PAGE_SIZE = 24
const MAX_OFFSET = 2400 // 100 pages of 24; deeper than anyone scrolls

export const BROWSE_SORTS = ['important', 'recent']

// Student-facing stage groups -> stored status_stage values.
export const BROWSE_STAGES = {
  introduced: ['introduced'],
  committee: ['in_committee'],
  passed: ['passed_one', 'passed_both'],
  law: ['enacted'],
  stopped: ['failed', 'vetoed'],
}

export const BROWSE_CHAMBERS = ['House', 'Senate']

const BROWSE_STAGE_LABELS = {
  introduced: 'Introduced',
  in_committee: 'In committee',
  passed_one: 'Passed one chamber',
  passed_both: 'Passed both chambers',
  enacted: 'Signed into law',
  vetoed: 'Vetoed',
  failed: 'Did not pass',
}

const FEDERAL_TYPE_LABELS = {
  hr: 'H.R.', s: 'S.',
  hjres: 'H.J.Res.', sjres: 'S.J.Res.',
  hconres: 'H.Con.Res.', sconres: 'S.Con.Res.',
  hres: 'H.Res.', sres: 'S.Res.',
}

const SELECT_COLS = 'congress_bill_id, jurisdiction, session, bill_type, bill_number, title, description, crs_summary, status_stage, latest_action, latest_action_date, origin_chamber, topics, feed_priority_score, text_version, source, legiscan_bill_id'

export const FEDERAL_LEVEL_LABEL = 'U.S. Congress'

// 'US' / 'us' / '' -> 'US'; a known state code -> upper-cased code; else null.
export function normalizeLevel(raw) {
  const s = String(raw ?? '').trim().toUpperCase()
  if (!s || s === 'US') return 'US'
  return US_STATE_NAMES[s] ? s : null
}

export function levelLabel(level) {
  return level === 'US' ? FEDERAL_LEVEL_LABEL : (US_STATE_NAMES[level] || level)
}

export { sanitizeKeyword }

function ilikeTerm(term) {
  // Double quotes let the value contain spaces and dots without being parsed
  // as filter syntax. sanitizeKeyword already removed any quote characters.
  return `"%${term.replace(/"/g, '')}%"`
}

// Every word must appear in the title or description (AND across words).
function filterByWords(query, terms) {
  for (const term of terms) query = query.or(termFilter(term))
  return query
}

// Rows the LegiScan catalog sync stored have no origin_chamber; the bill type
// implies it (billSearch.js chamberFromBillType, as a filter).
const CHAMBER_TYPE_FILTERS = {
  House: 'bill_type.like.h*,bill_type.like.a*,bill_type.eq.jrh',
  Senate: 'bill_type.like.s*,bill_type.eq.jrs',
}
// A type that matches neither list above (ME's LD, NH's CACR) names no chamber,
// so those rows show under both rather than neither.
const NO_CHAMBER_TYPE_FILTER = 'bill_type.not.like.h*,bill_type.not.like.a*,bill_type.not.like.s*,bill_type.neq.jrh,bill_type.neq.jrs'

function clampText(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  if (t.length <= n) return t
  return t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…'
}

function congressOrdinalLabel(congress) {
  const n = parseInt(congress, 10)
  return Number.isInteger(n) && n > 0 ? `${ordinal(n)} Congress` : ''
}

// Shape one bills row (+ optional published explainer) into the card view the
// topic page, the bot renderer and search all consume. Null when the row can't
// produce a working link, so we never emit a URL that 404s.
export function buildBillView(row, explainer) {
  if (!row) return null
  const isFederal = row.jurisdiction === 'US'
  let path, billLabel, sessionLabel
  if (isFederal) {
    const m = /^(\d+)-([a-z]+)-(\d+)$/i.exec(String(row.congress_bill_id || '').trim())
    if (!m) return null
    const [, congress, type, number] = m
    const lcType = type.toLowerCase()
    path = `/bill/${congress}/${lcType}/${number}`
    billLabel = `${FEDERAL_TYPE_LABELS[lcType] || lcType.toUpperCase()} ${number}`
    sessionLabel = congressOrdinalLabel(congress)
  } else {
    path = stateBillPath(row)
    if (!path) return null
    billLabel = `${String(row.bill_type || '').toUpperCase()} ${row.bill_number}`
    // Some sources store "2025-2026" as "20252026"; put the hyphen back for
    // display only (the URL keeps the stored slug).
    const session = String(row.session || '').replace(/^(\d{4})(\d{4})$/, '$1-$2')
    sessionLabel = sessionPhrase(session)
  }

  const title = (row.title || '').trim() || billLabel
  const stage = row.status_stage || row.latest_action
    ? deriveStage({ storedStage: row.status_stage, lastAction: row.latest_action, originChamber: row.origin_chamber || row.bill_type, state: row.jurisdiction })
    : ''
  // A bill whose Congress ended without it becoming law.
  const ended = isFederal
    ? endedCongressStatus({ congress: parseInt(row.congress_bill_id, 10), type: row.bill_type, stage, textVersion: row.text_version, latestAction: row.latest_action })
    : null
  // Official summaries carry HTML entities ("to&nbsp;use"), and cards print text as is.
  const summarySrc = cleanSummaryText(explainer?.summary || row.crs_summary || row.description)
  // State rows often repeat the title as the description; don't show it twice.
  const summary = summarySrc && summarySrc.toLowerCase() !== title.toLowerCase()
    ? clampText(summarySrc, 240)
    : ''

  return {
    id: isFederal ? row.congress_bill_id : path,
    path,
    jurisdiction: row.jurisdiction,
    jurisdictionLabel: levelLabel(row.jurisdiction),
    billLabel,
    // Kept under its old name for the topic bot renderer; also used for states.
    congressLabel: sessionLabel,
    title,
    summary,
    // Same stage as the app shows everywhere else (api/billStatus.js).
    statusStage: stage,
    // "Senate amendment pending in the House" for a bill passed in different
    // versions (src/lib/billStage.js), else the usual stage label.
    statusLabel: ended?.label || (stage && stageDisplayLabel(stage, { textVersion: row.text_version, latestAction: row.latest_action }, BROWSE_STAGE_LABELS)) || '',
    chamber: row.origin_chamber || '',
    latestActionDate: row.latest_action_date ? String(row.latest_action_date).slice(0, 10) : '',
    topics: Array.isArray(row.topics) ? row.topics : [],
    hasExplainer: !!explainer,
  }
}

// Best-effort: published explainers keyed by congress_bill_id (federal only).
// The table was applied by hand, so any error degrades to "no explainers".
export async function fetchPublishedExplainers(supabase, billIds) {
  const ids = billIds.filter(Boolean)
  if (!supabase || !ids.length) return new Map()
  try {
    const { data, error } = await supabase
      .from('bill_explainers')
      .select('bill_id, summary')
      .eq('status', 'published')
      .in('bill_id', ids)
    if (error) return new Map()
    return new Map((data || []).map((r) => [r.bill_id, r]))
  } catch {
    return new Map()
  }
}

// Validate and normalize raw query params. Returns { params } or { error }.
export function parseBrowseParams(query = {}) {
  const level = normalizeLevel(query.level)
  if (!level) return { error: 'Invalid level' }

  const sort = BROWSE_SORTS.includes(query.sort) ? query.sort : 'important'

  const stage = query.stage && query.stage !== 'all' ? String(query.stage) : ''
  if (stage && !BROWSE_STAGES[stage]) return { error: 'Invalid stage' }

  const chamberRaw = query.chamber ? String(query.chamber) : ''
  const chamber = BROWSE_CHAMBERS.find((c) => c.toLowerCase() === chamberRaw.toLowerCase()) || ''
  if (chamberRaw && chamberRaw.toLowerCase() !== 'all' && !chamber) return { error: 'Invalid chamber' }

  const q = sanitizeKeyword(query.q)

  let offset = parseInt(query.offset, 10)
  if (!Number.isInteger(offset) || offset < 0) offset = 0
  if (offset > MAX_OFFSET) return { error: 'Offset too large' }

  return { params: { level, sort, stage, chamber, q, offset } }
}

// Some legislatures' sites refuse our server, so we hold titles, statuses and
// official links for thousands of their bills but no text, and the ranker only
// picks bills with text. These are the filters that keep a list of such bills
// worth reading: about a topic we know, not ceremonial, and not dated in the
// future, because "Effective Date" 2028 would otherwise sort as the newest
// action. `orEligible` lets ranked rows through whatever their date.
const CEREMONIAL_RE = CEREMONIAL_TITLE_PATTERNS.map((p) => p.source).join('|')

function withoutText(query, { orEligible = false } = {}) {
  const today = new Date().toISOString().slice(0, 10)
  return query
    .neq('topics', '{}')
    .not('title', 'imatch', CEREMONIAL_RE)
    .or(`${orEligible ? 'feed_eligible.eq.true,' : ''}latest_action_date.is.null,latest_action_date.lte.${today}`)
}

// Whether a state has less than a page of ranked bills. Asked without the
// reader's filters, so the answer is the same for every page and filter.
async function isThinState(supabase, level) {
  if (level === 'US') return false
  const { count, error } = await supabase
    .from('bills')
    .select('id', { count: 'exact', head: true })
    .eq('jurisdiction', level)
    .eq('feed_eligible', true)
    .not('session', 'is', null)
  if (error) throw new Error(`browse count failed: ${error.message || 'no detail'}`)
  return (count ?? 0) < BROWSE_PAGE_SIZE
}

const MIN_STATE_FEED = 3

/**
 * Top up a feed's ranked state bills when there are fewer than 3: first any
 * bill with text, then bills without it, newest action first. Rows added by
 * the second step carry `textMissing: true`.
 *
 * @param rows     the ranked rows already found
 * @param columns  the select list `rows` was read with
 */
export async function topUpStateFeed(supabase, rows, { state, interests, columns }) {
  const out = [...rows]
  const add = async (narrow, extra) => {
    if (out.length >= MIN_STATE_FEED) return
    const { data } = await narrow(supabase
      .from('bills')
      .select(columns)
      .eq('jurisdiction', state)
      .overlaps('topics', interests))
      .order('latest_action_date', { ascending: false, nullsFirst: false })
      .limit(20)
    const seen = new Set(out.map((b) => b.id))
    for (const b of data || []) if (!seen.has(b.id)) out.push({ ...b, ...extra })
  }
  await add((q) => q.not('full_text', 'is', null).gte('text_word_count', 150))
  await add((q) => withoutText(q.is('full_text', null)), { textMissing: true })
  return out
}

/**
 * Run one browse page.
 *
 * @param supabase  service client
 * @param params    output of parseBrowseParams
 * @param topic     optional topic object ({ tags, keywords }) from topics.js
 * @returns { bills, total, hasMore, nextOffset }
 *   total is only computed on the first page (offset 0); later pages return
 *   null and the client keeps the number it already has.
 */
export async function browseBills(supabase, params, topic = null) {
  const { level, sort, stage, chamber, q, offset } = params
  if (!supabase) return { bills: [], total: 0, hasMore: false, nextOffset: offset }

  const thin = await isThinState(supabase, level)
  const wantCount = offset === 0
  let query = supabase
    .from('bills')
    .select(SELECT_COLS, wantCount ? { count: 'exact' } : undefined)
    .eq('jurisdiction', level)
  query = thin ? withoutText(query, { orEligible: true }) : query.eq('feed_eligible', true)

  if (level === 'US') query = query.not('congress_bill_id', 'is', null)
  else query = query.not('session', 'is', null)

  if (topic?.tags?.length) query = query.overlaps('topics', topic.tags)

  // Alias topics ("Student Loans") only list bills that actually mention the
  // subject; the broad tag alone would pad the list with unrelated bills.
  if (topic?.keywords?.length) {
    const ors = topic.keywords.flatMap((kw) => {
      const t = ilikeTerm(sanitizeKeyword(kw))
      return [`title.ilike.${t}`, `description.ilike.${t}`]
    })
    query = query.or(ors.join(','))
  }

  if (stage) query = query.in('status_stage', BROWSE_STAGES[stage])
  if (chamber && !UNICAMERAL_LEVELS.has(level)) {
    query = query.or([
      `origin_chamber.eq.${chamber}`,
      `and(origin_chamber.is.null,or(${CHAMBER_TYPE_FILTERS[chamber]}))`,
      `and(origin_chamber.is.null,${NO_CHAMBER_TYPE_FILTER})`,
    ].join(','))
  }

  if (q) {
    const billNum = parseBillNumberQuery(q, level)
    if (billNum) {
      query = query.in('bill_type', billNum.types).eq('bill_number', billNum.number)
    } else {
      query = filterByWords(query, keywordTerms(q))
    }
  }

  if (sort === 'recent') {
    query = query
      .order('latest_action_date', { ascending: false, nullsFirst: false })
      .order('feed_priority_score', { ascending: false, nullsFirst: false })
  } else {
    if (thin) query = query.order('feed_eligible', { ascending: false, nullsFirst: false })
    query = query
      .order('feed_priority_score', { ascending: false, nullsFirst: false })
      .order('latest_action_date', { ascending: false, nullsFirst: false })
  }
  // Stable tiebreak so pages never overlap or skip rows.
  query = query.order('id', { ascending: true })

  // Fetch one extra row to learn whether another page exists.
  const { data, error, count } = await query.range(offset, offset + BROWSE_PAGE_SIZE)
  if (error) throw new Error(`browse query failed: ${error.message}`)

  const rows = data || []
  const hasMore = rows.length > BROWSE_PAGE_SIZE
  const pageRows = rows.slice(0, BROWSE_PAGE_SIZE)
  const explainers = level === 'US'
    ? await fetchPublishedExplainers(supabase, pageRows.map((r) => r.congress_bill_id))
    : new Map()
  // Paging counts the rows read, so a page that drops a copy is one card short.
  const shown = new Set(dropTwinRows(rows))
  const bills = pageRows
    .filter((r) => shown.has(r))
    .map((r) => buildBillView(r, explainers.get(r.congress_bill_id)))
    .filter(Boolean)

  return {
    bills,
    total: wantCount ? (count ?? null) : null,
    hasMore,
    nextOffset: offset + pageRows.length,
  }
}

const LOCAL_SEARCH_COLS = 'legiscan_bill_id, congress_bill_id, jurisdiction, session, bill_type, bill_number, title, status_stage, latest_action, latest_action_date, origin_chamber, url, text_version, source'
const LOCAL_SEARCH_LIMIT = 50

/**
 * Answer /api/search from our own table: one bill number (`billNumber`, from
 * parseBillNumberQuery; every session that has it) or a keyword. Newest action
 * first, and for a keyword, title matches ahead of the rest. Unlike browseBills this is not limited to feed_eligible rows, because
 * a student looking for a specific bill should find it even if the feed
 * wouldn't show it. Throws when the table can't be read.
 *
 * @returns cards shaped like LegiScan search hits (billRowToSearchCard)
 */
export async function searchLocalBills(supabase, { level, q, billNumber = null }) {
  if (!supabase) throw new Error('local bill search: no database')

  let query = supabase.from('bills').select(LOCAL_SEARCH_COLS).eq('jurisdiction', level)
  if (billNumber) {
    query = query
      .in('bill_type', billNumber.types)
      .eq('bill_number', billNumber.number)
  } else {
    const terms = keywordTerms(q)
    if (!terms.length) return [] // no filter left: would list every bill
    query = filterByWords(query, terms)
  }

  const { data, error } = await query
    .order('latest_action_date', { ascending: false, nullsFirst: false })
    .order('id', { ascending: true })
    .limit(LOCAL_SEARCH_LIMIT)
  if (error) throw new Error(`local bill search failed: ${error.message}`)
  const cards = dropTwinRows(data || []).map((row) => billRowToSearchCard(row, q)).filter(Boolean)
  return billNumber ? cards : cards.sort(compareKeywordHits(q))
}
