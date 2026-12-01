// The official summary of a bill, cut down to a short plain-language excerpt.
//
// A signed-out visitor (no profile) used to see no "what this bill does" text
// at all: the only summary on the bill page came from personalization, which
// needs a profile. The detail API already returns the official summary
// (federal) or description (state) as `bill.description`; this turns that
// into a few whole sentences the page can show to everyone. No text is
// written here: the excerpt is the API's own words, trimmed.
//
// Shared with the API (api/server.js caps the field it sends with
// capSummaryAtSentence), so it stays plain JS with no browser globals.

// Whole sentences are added until the excerpt reaches about this length.
const EXCERPT_TARGET = 450
// A first sentence longer than this is cut at a word instead.
const FIRST_SENTENCE_MAX = 600
// Never more than this, ellipsis included.
const EXCERPT_MAX = 700
const MAX_SENTENCES = 4
// Anything shorter says too little to be worth a block of its own.
const EXCERPT_MIN = 40

const NAMED_ENTITIES = {
  nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  amp: '&', quot: '"', apos: "'", lt: '<', gt: '>',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  ndash: '–', mdash: '—', hellip: '…', middot: '·',
  bull: '•', sect: '§', para: '¶', copy: '©', reg: '®', trade: '™',
}

// Tags only: "<" followed by a letter, "/" or "!". Leaves "income < $50,000".
const TAG_RE = /<\/?[a-z!][^<>]*>/gi

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      // Control characters and impossible code points become a space.
      if (!Number.isFinite(code) || code < 32 || code > 0x10FFFF || (code >= 0x7F && code < 0xA0)) return ' '
      return code === 0xA0 ? ' ' : String.fromCodePoint(code)
    }
    const named = NAMED_ENTITIES[body.toLowerCase()]
    return named === undefined ? m : named
  })
}

/** HTML entities decoded, tags stripped, whitespace collapsed. */
export function cleanSummaryText(raw) {
  let s = String(raw ?? '')
  if (!s) return ''
  s = s.replace(TAG_RE, ' ')
  s = decodeEntities(s)
  // Once more: a double-encoded "&lt;p&gt;" is a tag after decoding.
  s = s.replace(TAG_RE, ' ')
  return s.replace(/[\s​]+/g, ' ').trim()
}

// Case, whitespace and trailing punctuation don't make two texts different.
function normalizeForCompare(s) {
  return cleanSummaryText(s).toLowerCase().replace(/[\s.:;,–—-]+$/, '')
}

const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Federal summaries often open with the bill's short title ("Bipartisan
// American Affordability and Jobs Act of 2026 This bill modifies..."), which
// the page already shows as its heading.
function stripLeadingTitle(text, title) {
  const t = cleanSummaryText(title).replace(/[\s.:;,–—-]+$/, '')
  if (!t) return text
  const words = t.split(' ').map(escapeRegExp).join('\\s+')
  const re = new RegExp(`^${words}(?=$|[^\\p{L}\\p{N}])[\\s.:;,\\u2013\\u2014-]*`, 'iu')
  return text.replace(re, '').trim()
}

// Words that end in a period without ending the sentence. Single letters
// ("H. Con. Res.", "U.S.", "e.g.", "i.e.") are handled by shape.
const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'sr', 'jr', 'st', 'no', 'nos', 'sec', 'secs',
  'con', 'res', 'rept', 'pub', 'stat', 'inc', 'co', 'corp', 'ltd', 'dept',
  'gov', 'rep', 'reps', 'sen', 'sens', 'jan', 'feb', 'mar', 'apr', 'jun',
  'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'vs', 'approx', 'art',
  'ch', 'div', 'subch', 'subsec', 'cl', 'par', 'para', 'vol', 'fig', 'al',
])

function isAbbreviation(word) {
  const w = word.replace(/^[("'“‘[]+/, '')
  if (!w) return false
  // A single letter, or one at the end of a dotted run: "H", "U.S", "e.g".
  if (/(^|\.)\p{L}$/u.test(w)) return true
  return ABBREVIATIONS.has(w.toLowerCase())
}

/**
 * The index just past each sentence's closing punctuation (and any closing
 * quote or bracket after it). A boundary needs whitespace and then a capital,
 * a digit, an opening quote or bracket, or the end of the text.
 */
export function sentenceEnds(text) {
  const ends = []
  const re = /[.!?]+["'”’)\]]*(?=\s|$)/g
  let m
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length
    const after = text.slice(end).match(/^\s*(\S?)/)[1]
    if (after && !/[\p{Lu}\p{N}"'“‘([]/u.test(after)) continue
    // A lone period may belong to an abbreviation; "?", "!" and "..." don't.
    if (/^\.["'”’)\]]*$/.test(m[0])) {
      const word = text.slice(0, m.index).match(/(\S+)$/)?.[1] || ''
      if (isAbbreviation(word)) continue
    }
    ends.push(end)
  }
  return ends
}

function splitSentences(text) {
  const out = []
  let start = 0
  for (const end of sentenceEnds(text)) {
    const s = text.slice(start, end).trim()
    if (s) out.push(s)
    start = end
  }
  const rest = text.slice(start).trim()
  if (rest) out.push(rest)
  return out
}

// Up to `max` characters, ending at a whole word, without trailing commas.
function truncateAtWord(s, max) {
  if (s.length <= max) return s
  let cut = s.slice(0, max)
  const space = cut.lastIndexOf(' ')
  if (space > max * 0.5) cut = cut.slice(0, space)
  return cut.replace(/[\s,;:–—-]+$/, '')
}

/**
 * A short excerpt of a bill's official summary for the "What this bill does"
 * block: whole sentences, about 450 characters, never more than 700.
 *
 * @param {string} description  bill.description from the detail API
 * @param {{ title?: string }} [opts]  the bill's title, dropped from the start
 * @returns {{ excerpt: string, hasMore: boolean } | null}  null when there's
 *   nothing worth showing (empty, too short, or just the title again)
 */
export function officialSummaryExcerpt(description, { title } = {}) {
  let text = cleanSummaryText(description)
  if (!text) return null
  const normTitle = title ? normalizeForCompare(title) : ''
  if (normTitle && normalizeForCompare(text) === normTitle) return null
  if (title) text = stripLeadingTitle(text, title)
  if (text.length < EXCERPT_MIN) return null
  if (normTitle && normalizeForCompare(text) === normTitle) return null

  const sentences = splitSentences(text)
  const first = sentences[0]
  if (first.length > FIRST_SENTENCE_MAX) {
    return { excerpt: `${truncateAtWord(first, EXCERPT_TARGET)}…`, hasMore: true }
  }

  const parts = [first]
  let length = first.length
  for (let i = 1; i < sentences.length; i++) {
    if (parts.length >= MAX_SENTENCES || length >= EXCERPT_TARGET) break
    const next = length + 1 + sentences[i].length
    if (next > EXCERPT_MAX) break
    parts.push(sentences[i])
    length = next
  }
  let excerpt = parts.join(' ')
  let hasMore = parts.length < sentences.length
  // Belt and braces: the rules above keep it under the cap already.
  if (excerpt.length > EXCERPT_MAX) {
    excerpt = `${truncateAtWord(excerpt, EXCERPT_MAX - 1)}…`
    hasMore = true
  }
  return { excerpt, hasMore }
}

/**
 * The API side: a very long summary (HR 1's runs to 169,000 characters) cut
 * at the last sentence boundary within `max`, so the detail payload stays
 * small. The page only ever shows the first few sentences, and links to the
 * official page for the rest. Text within the limit comes back unchanged.
 */
export function capSummaryAtSentence(raw, max = 6000) {
  if (typeof raw !== 'string' || raw.length <= max) return raw
  const head = raw.slice(0, max + 1)
  const ends = sentenceEnds(head).filter(e => e <= max)
  let end = ends.length ? ends[ends.length - 1] : 0
  if (end < max * 0.5) {
    end = head.lastIndexOf(' ', max)
    if (end <= 0) end = max
  }
  let out = raw.slice(0, end)
  // Never end inside a tag or an entity.
  const lt = out.lastIndexOf('<')
  if (lt > out.lastIndexOf('>')) out = out.slice(0, lt)
  out = out.replace(/&[#a-z0-9]*$/i, '')
  return out.trimEnd()
}
