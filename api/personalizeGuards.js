// Checks on a generated personalization before it's shown or cached.
//
// The prompt says to use only the profile's facts (PERSONALIZE_SYSTEM_PROMPT
// rule 13), but a prompt is a request, not a guarantee. QA, CT HB 5323, guest
// profile "CT, 17, part-time job, lives with parents, Environment +
// Education": "Because you are a 17-year-old student in Connecticut, you will
// be directly asked to complete the screening... and you may be represented
// on the food-education working group." Nothing in the profile says student,
// and the bill text says what groups it covers, not that this reader will be
// picked. The feed path makes the first mistake likelier: it strips work and
// household from the profile, leaving an age and an interest in Education.
//
// Two checks, each pointing at a sentence:
//   status     the reader is called something the profile doesn't say
//              (student, parent, worker, retiree, renter, ...)
//   certainty  the reader "will/may be asked, selected, screened,
//              represented..." — a claim about this person the bill can't make
// The caller regenerates once with overreachCorrection(); if the same thing
// comes back, repairOverreach() takes the sentences out.

const FIELDS = ['headline', 'summary', 'if_it_passes', 'if_it_fails']

const SCHOOL_WORDS = /\b(?:student|school|college|university|class(?:es)?|classmates?|grade\s*\d|freshman|sophomore|junior|senior|homeschool)/i

// Each status the model tends to assume, and what in the profile backs it.
const STATUSES = [
  { key: 'student', re: /\b(?:high[- ]school(?:er)?|middle[- ]school(?:er)?|college|university|public[- ]school|grad(?:uate)?)?\s*students?\b/i, backed: p => SCHOOL_WORDS.test(`${p.career || ''} ${p.additionalContext || ''}`) },
  { key: 'parent', re: /\bparents?\s+of\b|\b(?:a|as\s+a)\s+(?:single\s+)?parent\b|\byour\s+(?:kids|children|child|son|daughter)\b/i, backed: p => (p.familySituation || []).includes('caregiver') || /\b(?:my|our)\s+(?:kids|children|child|son|daughter)\b|\bI\s+have\s+(?:kids|children|a\s+(?:son|daughter|child))\b/i.test(p.additionalContext || '') },
  { key: 'worker', re: /\b(?:as\s+an?|you(?:'re|\s+are)\s+an?)\s+(?:part[- ]time\s+|full[- ]time\s+)?(?:worker|employee)\b|\byour\s+(?:job|employer|paycheck|boss|workplace)\b/i, backed: p => ['part_time', 'full_time', 'self_employed'].includes(p.employment) },
  { key: 'retiree', re: /\b(?:as\s+a|you(?:'re|\s+are)\s+a)\s+retiree\b|\byour\s+retirement\s+(?:benefits|income|check)\b/i, backed: p => p.employment === 'retired' },
  { key: 'renter', re: /\b(?:as\s+a|you(?:'re|\s+are)\s+a)\s+renter\b|\byour\s+(?:rent|landlord|lease)\b/i, backed: p => /\b(?:rent|renter|renting|apartment|lease)\b/i.test(p.additionalContext || '') },
  { key: 'homeowner', re: /\b(?:as\s+a|you(?:'re|\s+are)\s+a)\s+homeowner\b|\byour\s+(?:mortgage|home\s+loan|property\s+tax)\b/i, backed: p => /\b(?:own|mortgage|homeowner)\b/i.test(p.additionalContext || '') },
  // "your school's health center", "the lessons you receive": a school (or
  // its facilities) the profile never mentions (QA, CT HB 5323).
  { key: 'school', re: /\byour\s+(?:school(?:'s|s)?|school-based|classes|classroom|teachers?|campus|school\s+district)\b|\b(?:lessons|classes|instruction)\s+you\s+(?:receive|get|take)\b/i, backed: p => SCHOOL_WORDS.test(`${p.career || ''} ${p.additionalContext || ''}`), skip: s => /\bif\s+(?:you\s+attend|your\s+school)\b/i.test(s) },
  { key: 'veteran', re: /\b(?:as\s+a|you(?:'re|\s+are)\s+a)\s+veteran\b/i, backed: p => /\bveteran\b/i.test(`${p.career || ''} ${p.additionalContext || ''}`) },
]

// "you will be asked", "you may be represented", "you'll be selected".
const CERTAINTY_RE = /\byou(?:'ll|\s+will|\s+would|\s+may|\s+might|\s+could|\s+are\s+going\s+to)\s+(?:also\s+|likely\s+|soon\s+)?(?:be\s+)?(?:directly\s+|personally\s+|automatically\s+)?(?:asked|required|selected|chosen|screened|tested|represented|enrolled|appointed|named|assigned|placed|picked|invited|surveyed|contacted)\b/i

// "could affect the health and environmental lessons you receive": a vague
// effect on the reader the bill doesn't describe.
const SPECULATION_RE = /\b(?:could|might|may)\s+(?:also\s+|eventually\s+|indirectly\s+)?(?:affect|impact|influence|shape)\b[^.!?]*\byou(?:r)?\b|\byou(?:r)?\b[^.!?]*\b(?:could|might|may)\s+(?:also\s+|eventually\s+|indirectly\s+)?(?:be\s+)?(?:affected|impacted|influenced|shaped)\b/i

// ─── Dates and obligations ───────────────────────────────────────────────────
// QA, CT HB 5323: "Starting July 1 2026, every school-based health center
// must use that tool", while the same card said the tool is only recommended
// by January 1, 2028. Dates must come from the bill, and a date the bill
// attaches to a recommendation can't carry a "must".
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const DATE_RE = /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi
const STRONG_OBLIGATION_RE = /\b(?:must|required|requires?|has\s+to|have\s+to|mandatory|mandates?|obligated)\b/i
const WEAK_OBLIGATION_RE = /\brecommend\w*|\bencourag\w*|\bvoluntar\w*|\boptional\b|\bguidance\b|\bbest\s+practices?\b/i

function dateKey(month, day, year) {
  const m = MONTHS.findIndex(name => name.startsWith(String(month).toLowerCase().slice(0, 3)))
  return m < 0 ? null : `${year}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}
function datesIn(text) {
  const out = []
  for (const m of String(text || '').matchAll(DATE_RE)) {
    const key = dateKey(m[1], m[2], m[3])
    if (key) out.push({ key, index: m.index, length: m[0].length })
  }
  return out
}
function sourceDateKeys(text) {
  const keys = new Set(datesIn(text).map(d => d.key))
  // Metadata dates ("Takes Effect On: 2026-07-01") count too.
  for (const m of String(text || '').matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) keys.add(`${m[1]}-${m[2]}-${m[3]}`)
  return keys
}
const CONTENT_STOP = new Set('about after before bill bills this that these those their there which would could should under every each other state states through starting begins beginning effective later than date year years month'.split(' ').concat(MONTHS))
function contentNouns(sentence) {
  return new Set(String(sentence).toLowerCase().replace(/[^a-z\s-]/g, ' ').split(/[\s-]+/).filter(w => w.length >= 4 && !CONTENT_STOP.has(w)).map(w => w.replace(/s$/, '')))
}

function dateFindings(parsed, sourceText) {
  const found = []
  const all = []
  for (const field of FIELDS) for (const sentence of sentences(parsed?.[field])) all.push({ field, sentence, dates: datesIn(sentence).map(d => d.key) })
  const hasSource = String(sourceText || '').length >= 200
  const known = hasSource ? sourceDateKeys(sourceText) : null
  const norm = String(sourceText || '').replace(/\s+/g, ' ')
  const sourceDates = hasSource ? datesIn(norm) : []
  for (const s of all) {
    if (!s.dates.length) continue
    const unknown = known && s.dates.find(d => !known.has(d))
    if (unknown) { found.push({ field: s.field, sentence: s.sentence, kind: 'date', reason: 'unsupported', match: unknown }); continue }
    const strong = STRONG_OBLIGATION_RE.test(s.sentence) && !WEAK_OBLIGATION_RE.test(s.sentence)
    if (!strong) continue
    // The bill ties this date only to a recommendation.
    if (hasSource) {
      const clauses = sourceDates.filter(d => s.dates.includes(d.key)).map(d => norm.slice(Math.max(0, d.index - 150), d.index + d.length + 300))
      if (clauses.length && clauses.every(c => WEAK_OBLIGATION_RE.test(c))) {
        found.push({ field: s.field, sentence: s.sentence, kind: 'date', reason: 'obligation', match: s.dates[0] })
        continue
      }
    }
    // Another sentence gives the same thing a different date as only a
    // recommendation: the card contradicts itself.
    const nouns = contentNouns(s.sentence)
    const conflict = all.find(o => o !== s && o.dates.length && !o.dates.some(d => s.dates.includes(d))
      && WEAK_OBLIGATION_RE.test(o.sentence) && [...contentNouns(o.sentence)].some(n => nouns.has(n)))
    if (conflict) found.push({ field: s.field, sentence: s.sentence, kind: 'date', reason: 'conflict', match: s.dates[0], other: conflict.sentence })
  }
  return found
}

// ─── A summary with no tie to the reader ─────────────────────────────────────
// QA: HR 10136 (Crossett forest transfer), CT HB 5518, HB 5442 and HB 5557
// read as plain summaries. When nothing ties a bill to the reader, the
// summary should say so honestly instead of saying nothing.
const READS_AS_PERSONAL_RE = /\byou(?:r|rs|'re|'ll|'d|'ve)?\b/i
const READER_STATE_NAMES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', DC: 'the District of Columbia' }
const TOPIC_PHRASES = { education: 'education policy', healthcare: 'health policy', economy: 'economic policy', environment: 'environmental policy', technology: 'technology policy', housing: 'housing policy', 'civil rights': 'civil rights', immigration: 'immigration policy', community: 'community issues' }

const escapeForRegExp = str => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// "Washington" that isn't the state: the capital ("Washington, D.C.", "the
// City of Washington" in an enrolled bill's enacting clause, "enacted at
// Washington"), and places and people named for George Washington. "in
// Washington" stays: "land in Washington" usually is the state.
const WASHINGTON_NOT_STATE_RE = /\bWashington\s*,?\s*(?:D\.?\s?C\b\.?|(?:the\s+)?District\s+of\s+Columbia\b)|\b(?:City\s+of|at)\s+Washington\b(?!\s+State\b)|\b(?:George|Booker\s+T\.?|Martha)\s+Washington\b|\bWashington\s+(?:Metropolitan|Monument|Dulles|National\s+(?:Airport|Cathedral)|Navy\s+Yard|Headquarters|Memorial|Post)\b/gi

/**
 * Whether bill text names the reader's state. A name only counts as itself:
 * "West Virginia" isn't Virginia (any longer state name built on this one is
 * excluded, by lookbehind and lookahead), and Washington, D.C. isn't
 * Washington state.
 */
export function namesState(text, code) {
  const key = String(code || '').toUpperCase()
  const full = READER_STATE_NAMES[key]
  if (!full) return false
  const name = full.replace(/^the /, '')
  let hay = String(text || '')
  if (key === 'DC' && /\bWashington\s*,?\s*D\.?\s?C\b/i.test(hay)) return true
  if (key === 'WA') hay = hay.replace(WASHINGTON_NOT_STATE_RE, ' ')
  const before = []
  const after = []
  for (const other of Object.values(READER_STATE_NAMES)) {
    const o = other.replace(/^the /, '')
    if (o === name) continue
    if (o.endsWith(` ${name}`)) before.push(escapeForRegExp(o.slice(0, -name.length).trim()))
    if (o.startsWith(`${name} `)) after.push(escapeForRegExp(o.slice(name.length).trim()))
  }
  const lookbehind = before.length ? `(?<!\\b(?:${before.join('|')})\\s+)` : ''
  const lookahead = after.length ? `(?!\\s+(?:${after.join('|')})\\b)` : ''
  return new RegExp(`${lookbehind}\\b${escapeForRegExp(name)}\\b${lookahead}`, 'i').test(hay)
}

/**
 * One honest sentence of relevance when the model gave none. Claims only
 * what the bill's jurisdiction (and, for federal bills, whether its text
 * names the reader's state) can back.
 */
export function relevanceLine({ bill = {}, profile = {}, topic = '', sourceText = '' } = {}) {
  const home = READER_STATE_NAMES[String(profile.state || '').toUpperCase()]
  if (!home) return ''
  const phrase = TOPIC_PHRASES[String(topic || '').toLowerCase()]
  const follow = phrase ? `; it matters most if you follow ${phrase}` : ''
  const billState = String(bill.state || '').toUpperCase()
  if (bill.isStateBill || (billState && billState !== 'US')) {
    if (billState === String(profile.state).toUpperCase()) return `It applies in ${home}, where you live${follow}.`
    const where = READER_STATE_NAMES[billState]
    return where ? `It's a ${where} bill, so it doesn't apply in ${home}, where you live.` : ''
  }
  if (namesState(sourceText, profile.state)) return `Some of its provisions name ${home}, where you live.`
  return `Nothing in it is specific to ${home}, where you live${follow}.`
}

function sentences(text) {
  const out = []
  const re = /[^.!?]+(?:[.!?]+|$)/g
  let m
  while ((m = re.exec(String(text || '')))) {
    const s = m[0].trim()
    if (s) out.push(s)
  }
  return out
}

// A "student" mention can be about the bill's subject ("requires schools to
// screen students"), not the reader. Only a mention tied to the reader counts.
function aboutTheReader(sentence, match) {
  const at = sentence.toLowerCase().indexOf(match.toLowerCase())
  const before = sentence.slice(Math.max(0, at - 40), at)
  return /\b(?:you(?:'re|\s+are)?|as\s+an?|being\s+an?|for\s+an?|year-old)\s*(?:an?\s+)?(?:\d{1,2}-year-old\s+)?$/i.test(before)
    || /\b\d{1,2}-year-old\s*$/i.test(before)
}

/**
 * The sentences that overreach, as [{ field, sentence, kind, status? }].
 * `profile` is the profile the model was shown (the stripped feed profile on
 * the feed path).
 */
export function findOverreach(parsed, profile = {}, { sourceText, bill } = {}) {
  const found = []
  for (const field of FIELDS) {
    for (const sentence of sentences(parsed?.[field])) {
      const certainty = sentence.match(CERTAINTY_RE)
      if (certainty) found.push({ field, sentence, kind: 'certainty', match: certainty[0] })
      const speculation = sentence.match(SPECULATION_RE)
      if (speculation && !certainty) found.push({ field, sentence, kind: 'speculation', match: speculation[0] })
      for (const s of STATUSES) {
        const m = sentence.match(s.re)
        if (!m) continue
        if (s.key === 'student' && !aboutTheReader(sentence, m[0].trim())) continue
        if (s.skip?.(sentence)) continue
        if (!s.backed(profile)) { found.push({ field, sentence, kind: 'status', status: s.key, match: m[0].trim() }); break }
      }
    }
  }
  // Date checks need the text the model saw; the relevance check needs the
  // bill. Both are skipped when the caller doesn't pass them.
  if (sourceText !== undefined) {
    for (const f of dateFindings(parsed, sourceText)) if (!found.some(x => x.sentence === f.sentence)) found.push(f)
  }
  if (bill && typeof parsed?.summary === 'string' && parsed.summary.trim() && !READS_AS_PERSONAL_RE.test(parsed.summary)) {
    found.push({ field: 'summary', kind: 'impersonal', sentence: null, line: relevanceLine({ bill, profile, topic: parsed.topic_tag, sourceText }) })
  }
  return found
}

// For logs: what each finding is about.
export function overreachLabel(f) {
  return f.status || (f.reason ? `${f.kind}:${f.reason}` : f.kind)
}

function correctionLine(f) {
  if (f.kind === 'status') return `- ${JSON.stringify(f.sentence)} calls the reader "${f.match}", which the READER PROFILE doesn't say.`
  if (f.kind === 'certainty') return `- ${JSON.stringify(f.sentence)} says what will happen to the reader personally ("${f.match}"), which the bill can't say.`
  if (f.kind === 'speculation') return `- ${JSON.stringify(f.sentence)} guesses at an effect on the reader ("${f.match}") that the bill doesn't describe. Leave it out.`
  if (f.kind === 'impersonal') return '- The summary never connects the bill to this reader. End it with one honest sentence: the specific tie to the reader\'s state, age or interests, or, if there is none, say so plainly (for example "This doesn\'t directly affect Connecticut residents; it matters if you follow federal land policy"). Don\'t invent a tie.'
  if (f.reason === 'unsupported') return `- ${JSON.stringify(f.sentence)} gives a date the BILL block doesn't contain. Use only dates written in the bill, exactly as written.`
  if (f.reason === 'obligation') return `- ${JSON.stringify(f.sentence)} turns something the bill only recommends into a requirement. Match the bill's wording: "must" only where the bill says "shall" or "must".`
  return `- ${JSON.stringify(f.sentence)} contradicts ${JSON.stringify(f.other)}: the same provision gets two different dates or a different obligation. Give each provision the one date and obligation the bill gives it.`
}
export function overreachCorrection(found) {
  const lines = found.slice(0, 4).map(correctionLine)
  return [
    'Your previous draft went beyond what you know about this reader or the bill:',
    ...lines,
    'Rewrite it using only facts in the READER PROFILE and the BILL block. Age alone doesn\'t tell you whether someone is in school or working. Describe what the bill requires and of whom (for example "the bill requires schools to screen students"), never that this reader will be asked, selected, screened, or represented, and never assume the reader\'s school has a facility or program the profile doesn\'t mention.',
  ].join('\n')
}

/**
 * Last resort after a regenerate: drop the overreaching sentences. A field
 * left empty gets a plain line instead of nothing.
 */
const EMPTY_FIELD = {
  headline: 'What this bill would change',
  summary: 'This bill\'s text describes who it applies to; see the details below.',
  if_it_passes: 'The changes described in the bill would take effect for the people and places it names.',
  if_it_fails: 'Current law on this stays as it is.',
}
export function repairOverreach(parsed, found) {
  for (const field of FIELDS) {
    const bad = found.filter(f => f.field === field && f.sentence).map(f => f.sentence)
    if (!bad.length || typeof parsed[field] !== 'string') continue
    const kept = sentences(parsed[field]).filter(s => !bad.includes(s))
    parsed[field] = kept.length ? kept.join(' ') : EMPTY_FIELD[field]
  }
  const impersonal = found.find(f => f.kind === 'impersonal')
  if (impersonal?.line && typeof parsed.summary === 'string' && !READS_AS_PERSONAL_RE.test(parsed.summary)) {
    parsed.summary = `${parsed.summary.trim()} ${impersonal.line}`
  }
  return parsed
}
