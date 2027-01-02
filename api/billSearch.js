// Helpers for exact bill-number searches. Keyword search is intentionally
// fuzzy; a query that names a bill identity is not. Keeping the type and
// number together prevents `S 5225` from silently returning `HB 5225`.

import { UNICAMERAL_LEVELS } from '../src/lib/chamber.js'
import { deriveStage } from './billStatus.js'
import { slugifySession } from './stateBills.js'

const FEDERAL_TYPES = {
  HR: 'hr', HB: 'hr',
  S: 's', SB: 's',
  HRES: 'hres', SRES: 'sres',
  HJRES: 'hjres', HJR: 'hjres',
  SJRES: 'sjres', SJR: 'sjres',
  HCONRES: 'hconres', HCR: 'hconres',
  SCONRES: 'sconres', SCR: 'sconres',
}

const STATE_TYPES = {
  HR: 'hb', HB: 'hb',
  S: 'sb', SB: 'sb',
  HRES: 'hr', SRES: 'sr',
  HJRES: 'hjr', HJR: 'hjr',
  SJRES: 'sjr', SJR: 'sjr',
  HCONRES: 'hcr', HCR: 'hcr',
  SCONRES: 'scr', SCR: 'scr',
  // Prefixes only states use (AB 5, A 1234, H 12, HF 3, LB 7, LD 9), spelled
  // as both sync sources store them: the number's own prefix, lower-cased.
  H: 'hb',
  A: 'a', AB: 'ab',
  SR: 'sr',
  ACA: 'aca', SCA: 'sca',
  AJR: 'ajr', ACR: 'acr',
  HF: 'hf', SF: 'sf',
  LB: 'lb', LD: 'ld',
}

const CHAMBER_TERMS = {
  HR: 'house bill', HB: 'house bill',
  S: 'senate bill', SB: 'senate bill',
  HRES: 'house resolution', SRES: 'senate resolution',
  HJR: 'house joint resolution', HJRES: 'house joint resolution',
  SJR: 'senate joint resolution', SJRES: 'senate joint resolution',
  HCR: 'house concurrent resolution', HCONRES: 'house concurrent resolution',
  SCR: 'senate concurrent resolution', SCONRES: 'senate concurrent resolution',
}

function normalizeType(type) {
  return String(type || '').toLowerCase().replace(/[.\s-]/g, '')
}

export function parseBillNumberQuery(query, jurisdiction = 'US') {
  const normalized = String(query || '')
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
  const match = normalized.match(/^([A-Z]+)\s*(\d+)$/)
  if (!match) return null

  const prefix = match[1]
  const number = Number.parseInt(match[2], 10)
  const table = jurisdiction === 'US' ? FEDERAL_TYPES : STATE_TYPES
  const type = Object.hasOwn(table, prefix) ? table[prefix] : null
  if (!type || !Number.isFinite(number)) return null

  // A state "HR 5" is often typed for House Bill 5 (the federal habit), and in
  // many states is House Resolution 5: answer with whichever exist.
  const types = storedBillTypes(type, jurisdiction)
  return {
    prefix,
    type,
    types: prefix === 'HR' && jurisdiction !== 'US' ? ['hr', ...types] : types,
    number,
    searchQuery: `${CHAMBER_TERMS[prefix] || prefix.toLowerCase()} ${number}`,
  }
}

export function exactBillMatches(bills, query) {
  if (!query) return bills
  return (bills || []).filter(bill =>
    Number(bill?.number) === query.number
    && (query.types || [query.type]).includes(normalizeType(bill?.type))
  )
}

/**
 * Give state search hits the session our bills table stored for them, so a
 * result links straight to its canonical /states/<st>/<session>/<type>/<n>
 * page (src/lib/billUrl.js billHref) instead of the legacy
 * /bill/0/<type>/<n>?legiscan_id= URL that only redirects there (QA,
 * CT HB 5323). LegiScan's search hits carry no session. A row only counts
 * when its LegiScan id, state, type and number all match the hit; a hit we
 * don't store keeps the legacy URL, the only one that resolves for it.
 */
export function attachStateSessions(bills, rows) {
  const byId = new Map()
  for (const r of rows || []) if (r?.legiscan_bill_id != null && r.session) byId.set(String(r.legiscan_bill_id), r)
  return (bills || []).map(b => {
    if (!b?.isStateBill || b.session || b.legiscan_bill_id == null) return b
    const row = byId.get(String(b.legiscan_bill_id))
    if (!row) return b
    const same = String(row.jurisdiction || '').toUpperCase() === String(b.state || '').toUpperCase()
      && String(row.bill_type || '').toLowerCase() === String(b.type || '').toLowerCase()
      && String(row.bill_number) === String(b.number)
    return same ? { ...b, session: row.session } : b
  })
}

/**
 * The bills a page of LegiScan hits comes down to. A bill-number query keeps
 * only that exact bill and is never companion-deduped: dedupe keeps whichever
 * near-identical title comes first, so it could drop the very bill the student
 * typed. `dedupe` is the server's companion dedupe.
 */
export function narrowSearchHits(bills, billNumberQuery, dedupe) {
  return billNumberQuery ? exactBillMatches(bills, billNumberQuery) : dedupe(bills)
}

const LEGISCAN_SEARCH_PAGE_SIZE = 50
export const MAX_SEARCH_PAGE = 20 // /api/search clamps ?page= to this

/** Is there another LegiScan results page worth spending a query on? */
export function searchHasMore(page, totalResults) {
  return page < MAX_SEARCH_PAGE && page * LEGISCAN_SEARCH_PAGE_SIZE < Number(totalResults || 0)
}

/**
 * bill_type values a parsed bill number may be stored under. Some legislatures
 * (NY, NJ, MA, NC) number bills "S 12" / "H 12", stored as 's' / 'h', while
 * parseBillNumberQuery answers 'sb' / 'hb' for those. Assembly bills are 'a'
 * in NY and NJ and 'ab' in CA, NV and WI, and students type either.
 */
export function storedBillTypes(type, jurisdiction) {
  if (jurisdiction === 'US') return [type]
  return {
    hb: ['hb', 'h'], sb: ['sb', 's'],
    a: ['a', 'ab'], ab: ['ab', 'a'],
  }[type] || [type]
}

// Legislatures with one chamber: a House/Senate filter can't apply to them.
export { UNICAMERAL_LEVELS }

/**
 * "House" / "Senate" as a bill-type prefix implies it, or null when it doesn't
 * (ME's LD, NH's CACR, governor's messages). s… is the Senate; h… and a… the
 * House or Assembly; Vermont's JRH / JRS name the chamber at the end.
 */
export function chamberFromBillType(type, jurisdiction) {
  if (UNICAMERAL_LEVELS.has(jurisdiction)) return null
  const t = normalizeType(type)
  if (t.startsWith('s') || t === 'jrs') return 'Senate'
  if (t.startsWith('h') || t.startsWith('a') || t === 'jrh') return 'House'
  return null
}

// ─── Keyword matching ───────────────────────────────────────────────────────

// Keep only characters that are safe inside a PostgREST or=() filter value and
// meaningful for a bill search. Commas, parentheses, quotes and wildcards would
// otherwise change the filter's structure.
export function sanitizeKeyword(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s'\-.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
}

// Words that say nothing about which bill is meant.
const SEARCH_STOPWORDS = new Set(['the', 'of', 'and', 'a', 'an', 'for', 'to', 'in', 'on', 'act', 'bill'])
// End in "s" but are not plurals of the shorter word.
const NOT_PLURALS = new Set(['news', 'aids'])
// Stems this short sit inside unrelated words ("ai" in "maintain", "age" in
// "language"). Up to two letters must be a whole word; three letters must start
// one, which still finds "taxpayer" for "tax" but not "award" for "war".
// Longer stems stay substrings, so "care" still finds "healthcare".
const WHOLE_WORD_MAX = 2
const WORD_START_MAX = 3
// Compound words a word-start match misses: "gun" also means "handgun".
const COMPOUND_PREFIXES = { gun: '(hand|shot|machine)?' }

// "guns" → "gun", "taxes" → "tax", "women's" → "women". Longer stems match as
// substrings, so trimming an ending only ever widens them.
function singular(word) {
  const w = word.replace(/'s$/, '')
  if (NOT_PLURALS.has(w) || w.length <= 3) return w
  if (/(ss|x|ch|sh)es$/.test(w)) return w.slice(0, -2)
  if (/[^sui]s$/.test(w)) return w.slice(0, -1)
  return w
}

/**
 * The words of a keyword query to match on: { stem, pattern }. `pattern` is
 * null for a plain substring match, else a regular expression body that matches
 * the stem as a whole word (optionally plural) or at the start of a word (or of
 * a listed compound). It
 * uses Postgres's \y word boundary; every metacharacter from the query is
 * escaped.
 */
export function keywordTerms(query) {
  const words = sanitizeKeyword(query)
    .split(' ')
    .map((w) => w.replace(/^['\-.]+|['\-.]+$/g, ''))
    .filter((w) => w.length >= 2)
  const meaningful = words.filter((w) => !SEARCH_STOPWORDS.has(w))
  // A query of only stopwords ("act") still filters on them.
  return (meaningful.length ? meaningful : words).slice(0, 6).map((word) => {
    const stem = singular(word)
    if (stem.length > WORD_START_MAX) return { stem, pattern: null }
    const escaped = stem.replace(/[\\^$.*+?()[\]{}|-]/g, '\\$&')
    if (stem.length > WHOLE_WORD_MAX) return { stem, pattern: `\\y${COMPOUND_PREFIXES[stem] || ''}${escaped}` }
    return { stem, pattern: `\\y${escaped}s?\\y` }
  })
}

/** PostgREST or=() body: this term appears in the title or the description. */
export function termFilter({ stem, pattern }) {
  // Double quotes keep spaces, dots and parentheses out of the filter syntax.
  // Inside them PostgREST reads a backslash as an escape, so each is doubled.
  const [op, value] = pattern ? ['imatch', pattern] : ['ilike', `%${stem}%`]
  const quoted = `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  return `title.${op}.${quoted},description.${op}.${quoted}`
}

/**
 * Order keyword results: every query word in the title first, then LegiScan's
 * relevance score (0-100; absent on our own rows), then the latest action.
 */
export function compareKeywordHits(query) {
  const tests = keywordTerms(query).map(({ stem, pattern }) => {
    if (!pattern) return (title) => title.includes(stem)
    const re = new RegExp(pattern.replaceAll('\\y', '\\b'), 'i')
    return (title) => re.test(title)
  })
  const inTitle = (bill) => {
    const title = String(bill?.title || '').toLowerCase()
    return tests.length && tests.every((t) => t(title)) ? 1 : 0
  }
  const date = (bill) => Date.parse(bill?.updateDate) || 0
  return (a, b) =>
    inTitle(b) - inTitle(a)
    || (Number(b?.searchRelevance) || 0) - (Number(a?.searchRelevance) || 0)
    || date(b) - date(a)
}

/**
 * Shape a `bills` row like a LegiScan search hit (server.js
 * transformLegiScanBill / transformLegiScanStateBill), so a card links, labels
 * and bookmarks the same way whichever source found it. Null when the row
 * can't produce a working link.
 */
export function billRowToSearchCard(row, searchTerm = '') {
  if (!row) return null
  const isState = row.jurisdiction !== 'US'
  const type = String(row.bill_type || '').toLowerCase()
  // A federal row's own Congress ("119-hr-1" / session "119"), never today's:
  // H.R. 1 is a different bill in every Congress.
  const congress = isState
    ? 0
    : parseInt(row.congress_bill_id, 10) || parseInt(row.session, 10) || 0
  const linkable = isState ? (slugifySession(row.session) || row.legiscan_bill_id) : congress
  if (!type || row.bill_number == null || !linkable) return null

  // LegiScan-sourced rows have no origin_chamber; the type prefix gives it, or
  // '' when it names no chamber.
  const originChamber = row.origin_chamber || chamberFromBillType(type, row.jurisdiction) || ''
  return {
    congress,
    type,
    number: Number(row.bill_number),
    title: row.title || '',
    originChamber,
    latestAction: row.latest_action || 'No recent action',
    latestActionDate: row.latest_action_date || '',
    url: row.url || '',
    updateDate: row.latest_action_date || '',
    searchTerm,
    legiscan_bill_id: row.legiscan_bill_id || null,
    state: row.jurisdiction,
    session: row.session || null,
    ...(isState ? { isStateBill: true } : {}),
    statusStage: deriveStage({ storedStage: row.status_stage, lastAction: row.latest_action, originChamber, state: row.jurisdiction }),
    textVersion: row.text_version || null,
  }
}
