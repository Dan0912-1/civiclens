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

// ─── Facts about the reader the profile never gave ──────────────────────────
// QA, CT HB 5557: "you are... not currently receiving services for an
// intellectual disability"; CT HB 5518: "As a Connecticut resident who drinks
// bottled water". The profile said neither. Habits, health, disability and
// services the reader uses can only be written as a conditional ("if you
// drink bottled water...").
const ASSUMED_FACT_RES = [
  // "As a Connecticut resident who drinks bottled water", "as someone who works"
  /\bas\s+(?:someone|somebody|an?\s+(?:[\w-]+\s+){0,4}?(?:resident|reader|person|teen(?:ager)?|adult|individual|consumer|customer|patient|\d{1,2}-year-old))\s+who\s+(?!(?:lives?|follows?|cares?|is\s+interested|are\s+interested)\b)\w+/i,
  // "you are ... not currently receiving services", "you're enrolled in Medicaid"
  /\byou(?:'re|\s+are)\b[^.!?;]{0,60}?\b(?:(?:not\s+)?(?:currently\s+)?(?:receiving|getting\s+(?:services|benefits|treatment|care)|enrolled\s+in|covered\s+by|on\s+medication|taking\s+medication|diagnosed|disabled|pregnant|insured|uninsured)|(?:a|an)\s+(?:patient|client|recipient|beneficiary|smoker|vaper|driver|consumer)\b)/i,
  // "you drink bottled water", "you don't currently receive services"
  /\byou\s+(?:do\s+not\s+|don't\s+)?(?:currently\s+|regularly\s+|often\s+|usually\s+|already\s+|probably\s+|likely\s+)?(?:drink|smoke|vape|eat|drive|commute|receive\s+(?:services|benefits|treatment|care|medication)|take\s+(?:medication|prescriptions?)|use\s+(?:services|a\s+wheelchair|tobacco|e-cigarettes))\b/i,
  // "your disability", "your diagnosis", "your IEP", "your well". Not "your
  // drinking water" or "your water supply": a water bill describes that as
  // what gets tested ("your drinking water supply would be tested"), which
  // asserts nothing about the reader. The habit ("you drink bottled water")
  // is the pattern above.
  /\byour\s+(?:disability|diagnosis|condition|medications?|prescriptions?|treatment|therapy|therapist|caseworker|IEP|504\s+plan|health\s+(?:plan|insurance|condition)|insurance\s+plan|benefits|well(?![-\w]))/i,
]
// "If you drink bottled water", "whether you receive services": conditional, fine.
const CONDITIONAL_BEFORE_RE = /\b(?:if|unless|whether|when|once|in\s+case)\s+(?:you|your)\b[^.!?]*$/i
// Work and retirement the profile's own fields can back ("as someone who
// works part-time" when the profile says they work).
const WORKING = new Set(['part_time', 'full_time', 'self_employed'])
const WORK_CLAIM_RE = /\bwho\s+(?:works?|has\s+(?:a|an)\s+(?:[\w-]+\s+)?job|is\s+employed|holds\s+(?:a|an)\s+(?:[\w-]+\s+)?job|is\s+self-employed)\b/i
const RETIRED_CLAIM_RE = /\bwho\s+(?:is\s+|has\s+)?retired\b/i
function backedByProfileFields(match, profile) {
  if (WORK_CLAIM_RE.test(match)) return WORKING.has(profile.employment)
  if (RETIRED_CLAIM_RE.test(match)) return profile.employment === 'retired'
  return false
}
const ASSUMED_FILLER = new Set(['currently', 'receiving', 'person', 'resident', 'reader', 'usually', 'already', 'regularly', 'probably', 'likely'])
function assumedFact(sentence, profile) {
  for (const re of ASSUMED_FACT_RES) {
    const m = sentence.match(re)
    if (!m) continue
    const youAt = m.index + Math.max(0, m[0].toLowerCase().indexOf('you'))
    if (CONDITIONAL_BEFORE_RE.test(sentence.slice(0, youAt + 4))) continue
    // The match ends at the verb after "who"; check the phrase it opens.
    if (backedByProfileFields(sentence.slice(m.index, m.index + m[0].length + 40), profile)) continue
    // Backed when the reader's own words name the same thing ("I use a
    // wheelchair", "I drink well water").
    const own = `${profile.additionalContext || ''} ${profile.career || ''}`.toLowerCase()
    const words = (m[0].toLowerCase().match(/[a-z]{5,}/g) || []).filter(w => !ASSUMED_FILLER.has(w))
    if (own.trim() && words.some(w => own.includes(w.replace(/(?:ing|s)$/, '')))) continue
    return m[0]
  }
  return null
}

// ─── An exact age on a shared feed card ──────────────────────────────────────
// Feed cards are shared by everyone in an age range (feedExplanations.js), so
// "as a 17-year-old" is wrong for the 16-year-old who reads it too. Only an
// age pinned on the reader counts: "18-year-olds could register" and "once
// you're 18" are about the law.
const EXACT_AGE_RE = /\b(?:(?:as|being|for)\s+an?\s+\d{1,2}(?:-|\s+)years?(?:-|\s+)old\b|as\s+(?:someone|somebody)\s+(?:who(?:'s|\s+is)|aged?)\s+\d{1,2}\b(?!\s*(?:[-–]|to\b|or\b))|you(?:'re|\s+are)\s+(?:(?:now|only|currently|already|just)\s+)?(?:an?\s+)?\d{1,2}\b(?=(?:-|\s+)years?(?:-|\s+)old|\s*(?:[.,;:!?)]|$|and\b|so\b|now\b|in\b))|your\s+age\s*(?:\(|of\s+|is\s+)\d{1,2}\b(?!\s*(?:[-–]|to\b|or\b)))/i
function exactAge(sentence) {
  const m = sentence.match(EXACT_AGE_RE)
  if (!m) return null
  const youAt = m.index + Math.max(0, m[0].toLowerCase().indexOf('you'))
  return CONDITIONAL_BEFORE_RE.test(sentence.slice(0, youAt + 4)) ? null : m[0]
}

// ─── Tense for bills already law ─────────────────────────────────────────────
// QA, CT HB 5323 (signed 2026-06-04): "NOW THAT IT'S LAW: If the bill becomes
// law, any school-based health center..." and "WHAT IT REPLACED: If the bill
// does not pass...". HB 5557: "The changes take effect on July 1, 2026" after
// that date. HB 5518: "will be in effect beginning October 1 2026".
const ENACTED_CONDITIONAL_RE = /\b(?:if|once|when|unless)\s+(?:the|this|that)\s+(?:bill|measure|legislation|proposal)\s+(?:becomes?\s+(?:a\s+)?law|is\s+signed(?:\s+into\s+law)?|is\s+enacted|is\s+passed|passes|is\s+approved|does\s*n[o']t\s+(?:pass|become\s+law)|does\s+not\s+(?:pass|become\s+law)|fails|is\s+rejected|is\s+vetoed)\b/i
// Future wording on a date that's already passed.
const FUTURE_WORDING_RE = /\b(?:will|would|shall|is\s+set\s+to|are\s+set\s+to|is\s+going\s+to|are\s+going\s+to|takes?\s+effect|goes\s+into\s+effect|go\s+into\s+effect|starting|beginning|begins?)\b|'ll\b/i
const PAST_WORDING_RE = /\b(?:took\s+effect|went\s+into\s+effect|has\s+been|have\s+been|had\s+been|since|began|started|became|already)\b/i

function tenseFindings(parsed, today) {
  const found = []
  for (const field of FIELDS) {
    for (const sentence of explanationSentences(parsed?.[field])) {
      const cond = sentence.match(ENACTED_CONDITIONAL_RE)
      if (cond) { found.push({ field, sentence, kind: 'tense', reason: 'conditional', match: cond[0] }); continue }
      if (!today) continue
      const past = datesIn(sentence).find(d => d.key <= today)
      if (past && FUTURE_WORDING_RE.test(sentence) && !PAST_WORDING_RE.test(sentence)) {
        found.push({ field, sentence, kind: 'tense', reason: 'past_date', match: sentence.slice(past.index, past.index + past.length) })
      }
    }
  }
  return found
}

// Rewrites a sentence with a tense finding when the fix is mechanical;
// null when the sentence has to go.
const DATE_SRC = '((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4})'
function fixTense(sentence, f, today) {
  let s = sentence
  if (f.reason === 'conditional') {
    // "If the bill does not pass, ..." means nothing for a law: drop it.
    if (/\b(?:does\s*n[o']t|does\s+not|fails|rejected|vetoed)\b/i.test(f.match)) return null
    s = s.replace(new RegExp(`${escapeForRegExp(f.match)}(?:\\s+into\\s+law)?\\s*,?\\s*`, 'i'), '')
    s = s.replace(/\bwould\b/g, 'will')
  }
  const reached = d => { const k = datesIn(d)[0]?.key; return !!(k && today && k <= today) }
  s = s
    .replace(new RegExp(`\\b(?:will|would)\\s+(?:be\\s+in\\s+effect|apply|be\\s+required)\\s+(?:beginning|starting|from|on|as\\s+of)\\s+${DATE_SRC}`, 'gi'), (all, d) => reached(d) ? `took effect on ${d}` : all)
    .replace(new RegExp(`\\b(?:will|would|shall)\\s+take\\s+effect\\s+(on\\s+)?${DATE_SRC}`, 'gi'), (all, on, d) => reached(d) ? `took effect ${on || ''}${d}` : all)
    .replace(new RegExp(`\\btakes?\\s+effect\\s+(on\\s+)?${DATE_SRC}`, 'gi'), (all, on, d) => reached(d) ? `took effect ${on || ''}${d}` : all)
    .replace(new RegExp(`\\b(?:starting|beginning)\\s+(?:on\\s+)?${DATE_SRC}`, 'gi'), (all, d) => reached(d) ? `since ${d}` : all)
    .trim()
  if (!s) return null
  s = s[0].toUpperCase() + s.slice(1)
  return tenseFindings({ summary: s }, today).length ? null : s
}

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
  for (const field of FIELDS) for (const sentence of explanationSentences(parsed?.[field])) all.push({ field, sentence, dates: datesIn(sentence).map(d => d.key) })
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

// A period after one of these never ends a sentence: a name or number follows.
const TITLE_ABBREV_RE = /(?:^|[\s("“‘'[])(?:Secs?|Nos?|Mr|Mrs|Ms|Dr|St|Gov|Sen|Rep|Reps|Sens|Arts?|Ch|Cl|Para|Subsec|Pub|Stat|vs|e\.g|i\.e|approx|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.$/i
// "the answer is no." and "modern art." are words unless a number follows.
const LOWERCASE_WORDS_RE = /(?:^|\s)(?:no|nos|arts?|mar)\.$/
// These can end a sentence or not ("in the U.S. Schools there", "the U.S.
// Department of Labor"), and only the next word tells.
const MAYBE_ABBREV_RE = /(?:(?:^|[^A-Za-z])(?:[A-Za-z]\.)+|\b(?:Inc|Co|Corp|Dept|Jr|Sr|Ltd|etc|Ave|Blvd)\.)$/
const SENTENCE_OPENER_RE = /^["“‘'([]*(?:The|This|That|These|Those|It|Its|If|You|Your|They|Their|There|He|She|We|A|An|In|On|At|By|For|From|To|Under|With|Without|And|But|Or|So|As|When|While|Because|Since|Starting|Beginning|After|Before|Until|Once|Although|However|Current|Currently|Today|No|Not|Nothing|Any|Every|Each|All|Some|Most|Many|Only|Schools|Students|Employers|Workers|Businesses|States|People|Families|Instead|Right)\b/

/**
 * The sentences of a generated field. Joined back with a space they give the
 * same text, so a "." inside "$17.50" or "U.S. Department" isn't an end.
 */
export function explanationSentences(text) {
  const str = String(text || '')
  const out = []
  let start = 0
  const push = end => {
    const s = str.slice(start, end).trim()
    if (s) out.push(s)
    start = end
  }
  for (const m of str.matchAll(/([.!?]+)["”’')\]]*(?=\s+["“‘'([]*[A-Z0-9$])/g)) {
    if (m[1] === '.') {
      const before = str.slice(start, m.index + 1)
      const after = str.slice(m.index + m[0].length).trimStart()
      if (TITLE_ABBREV_RE.test(before) && !(LOWERCASE_WORDS_RE.test(before) && !/^\d/.test(after))) continue
      if (MAYBE_ABBREV_RE.test(before) && !SENTENCE_OPENER_RE.test(after)) continue
    }
    push(m.index + m[0].length)
  }
  push(str.length)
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
 * the feed path). `exactAgeUnknown`: the model was given an age range, so no
 * sentence may give the reader an exact age.
 */
export function findOverreach(parsed, profile = {}, { sourceText, bill, stage, today, exactAgeUnknown = false } = {}) {
  const found = []
  for (const field of FIELDS) {
    for (const sentence of explanationSentences(parsed?.[field])) {
      const certainty = sentence.match(CERTAINTY_RE)
      if (certainty) found.push({ field, sentence, kind: 'certainty', match: certainty[0] })
      const speculation = sentence.match(SPECULATION_RE)
      if (speculation && !certainty) found.push({ field, sentence, kind: 'speculation', match: speculation[0] })
      const assumed = !certainty && assumedFact(sentence, profile)
      if (assumed) found.push({ field, sentence, kind: 'assumed', match: assumed })
      const age = exactAgeUnknown && exactAge(sentence)
      if (age) found.push({ field, sentence, kind: 'exact_age', match: age })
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
  // A bill already law is written as law: no "if the bill becomes law", and
  // no future tense on a date that has passed. `stage` is the outcome bucket
  // ('enacted', ...); `today` is YYYY-MM-DD.
  if (stage === 'enacted') {
    for (const f of tenseFindings(parsed, today)) if (!found.some(x => x.sentence === f.sentence)) found.push({ ...f, today })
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
  if (f.kind === 'assumed') return `- ${JSON.stringify(f.sentence)} states a fact about the reader ("${f.match}") that the READER PROFILE doesn't give (a habit, health condition, disability, or service they use). Write it as a conditional instead ("if you drink bottled water...", "if you receive services..."), or leave it out.`
  if (f.kind === 'exact_age') return `- ${JSON.stringify(f.sentence)} gives the reader an exact age ("${f.match}"). You only know a range: leave the number out, and say nothing that is true for only part of the range.`
  if (f.kind === 'tense' && f.reason === 'conditional') return `- ${JSON.stringify(f.sentence)} says "${f.match}", but this bill is already law. Describe what the law does now, in present tense ("school-based health centers must..."); in if_it_fails, describe the rule it replaced, in past tense.`
  if (f.kind === 'tense') return `- ${JSON.stringify(f.sentence)} uses future tense for ${f.match}, which has already passed (today is ${f.today || 'later'}). Write "took effect on ${f.match}" or "has been in effect since ${f.match}".`
  if (f.kind === 'impersonal') return '- The summary never connects the bill to this reader. End it with one honest sentence: the specific tie to the reader\'s state, age or interests, or, if there is none, say so plainly (for example "This doesn\'t directly affect Connecticut residents; it matters if you follow federal land policy"). Don\'t invent a tie.'
  if (f.reason === 'unsupported') return `- ${JSON.stringify(f.sentence)} gives a date the BILL block doesn't contain. Use only dates written in the bill, exactly as written.`
  if (f.reason === 'obligation') return `- ${JSON.stringify(f.sentence)} turns something the bill only recommends into a requirement. Match the bill's wording: "must" only where the bill says "shall" or "must".`
  return `- ${JSON.stringify(f.sentence)} contradicts ${JSON.stringify(f.other)}: the same provision gets two different dates or a different obligation. Give each provision the one date and obligation the bill gives it.`
}
export function overreachCorrection(found) {
  const lines = found.slice(0, 6).map(correctionLine)
  return [
    'Your previous draft went beyond what you know about this reader or the bill:',
    ...lines,
    'Rewrite it using only facts in the READER PROFILE and the BILL block. Age alone doesn\'t tell you whether someone is in school or working. Describe what the bill requires and of whom (for example "the bill requires schools to screen students"), never that this reader will be asked, selected, screened, or represented, and never assume the reader\'s school has a facility or program the profile doesn\'t mention. Never state the reader\'s habits, health, disability, or the services they use unless the profile says so; write "if you..." instead.',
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
// For a bill already law the outcome fields read "now that it's law" and
// "what it replaced", so the fallback can't be conditional.
const EMPTY_FIELD_ENACTED = {
  ...EMPTY_FIELD,
  headline: 'What this law changes',
  if_it_passes: 'The changes described in the law apply to the people and places it names.',
  if_it_fails: 'Before this law, the earlier rules on this applied.',
}
export function repairOverreach(parsed, found) {
  const enacted = found.some(f => f.kind === 'tense')
  for (const field of FIELDS) {
    const mine = found.filter(f => f.field === field && f.sentence)
    if (!mine.length || typeof parsed[field] !== 'string') continue
    const out = []
    for (const s of explanationSentences(parsed[field])) {
      const hits = mine.filter(f => f.sentence === s)
      if (!hits.length) { out.push(s); continue }
      // A tense problem alone is usually fixable in place instead of losing
      // the sentence; anything else on the same sentence still drops it.
      if (hits.every(f => f.kind === 'tense')) {
        const fixed = fixTense(s, hits[0], hits[0].today)
        if (fixed) out.push(fixed)
      }
    }
    parsed[field] = out.length ? out.join(' ') : (enacted ? EMPTY_FIELD_ENACTED : EMPTY_FIELD)[field]
  }
  const impersonal = found.find(f => f.kind === 'impersonal')
  if (impersonal?.line && typeof parsed.summary === 'string' && !READS_AS_PERSONAL_RE.test(parsed.summary)) {
    parsed.summary = `${parsed.summary.trim()} ${impersonal.line}`
  }
  return parsed
}

// ─── Relevance post-processing ────────────────────────────────────────────
// The Groq model (originally Qwen3, now gpt-oss-120b) tends to over-rate relevance on bills with no real connection
// to the student. This function only pulls DOWN clearly inflated scores —
// it never touches scores where a reasonable connection exists.
export function limitRelevance(parsed, profile) {
  const raw = Number(parsed.relevance)
  if (isNaN(raw) || raw <= 3) return // already low — trust it

  const tag = (parsed.topic_tag || 'Other').toLowerCase()
  const interests = (profile.interests || []).map(i => i.toLowerCase())
  const hasJob = profile.employment
    && !['none', 'retired'].includes(profile.employment)
  const age = parseInt(profile.age ?? profile.grade, 10) || 0
  const isNearCollegeAge = age >= 16 && age <= 20

  // The topic is one the reader picked ("Civil Rights" → civil_rights).
  if (interests.includes(tag.replace(/\s+/g, '_'))) return

  // Direct-connection checks — any of these = trust the LLM score
  if (hasJob && ['economy', 'housing'].includes(tag)) return
  if (isNearCollegeAge && tag === 'education') return

  // Mostly interest names from an older profile form. The check above covers
  // the current ones.
  const affinityMap = {
    education:      ['education', 'teaching', 'college prep', 'stem', 'debate'],
    healthcare:     ['healthcare', 'biology', 'pre-med', 'sports', 'mental health'],
    economy:        ['business', 'economics', 'entrepreneurship', 'finance'],
    environment:    ['environment', 'science', 'agriculture', 'biology'],
    technology:     ['technology', 'gaming', 'computer science', 'stem', 'engineering', 'social media'],
    housing:        ['real estate', 'architecture', 'community service'],
    'civil rights': ['politics', 'debate', 'history', 'social justice'],
    immigration:    ['languages', 'culture', 'politics', 'debate'],
    community:      ['community service', 'volunteering', 'politics'],
    other:          [],
  }
  const related = affinityMap[tag] || []
  const hasInterestMatch = interests.some(i =>
    related.some(r => i.includes(r) || r.includes(i))
  )
  if (hasInterestMatch) return // LLM had a reason — trust it

  // Bill-content keywords that touch a reader of this age no matter what they
  // put in their profile. The school-shaped list only ever helped teenagers:
  // an adult reading a Medicare or property-tax bill had no escape hatch here
  // and got capped at 3 for want of the word "school". Unknown age gets both
  // lists, since over-capping is the worse failure.
  const summary = (parsed.summary || '').toLowerCase()
  const youthKeywords = ['student', 'school', 'minor', 'under 17', 'under 18', 'youth', 'teen', 'college', 'university']
  const adultKeywords = ['medicare', 'medicaid', 'social security', 'retirement', 'pension', 'mortgage', 'property tax', 'income tax', 'taxpayer', 'health insurance', 'premium', 'prescription', 'child care', 'veteran', 'employer']
  const universalKeywords = (age && age < 19) ? youthKeywords : [...youthKeywords, ...adultKeywords]
  if (universalKeywords.some(kw => summary.includes(kw))) return

  // No direct connection found — cap the score
  parsed.relevance = Math.min(raw, 3)
}
