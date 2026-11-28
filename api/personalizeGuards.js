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
  { key: 'veteran', re: /\b(?:as\s+a|you(?:'re|\s+are)\s+a)\s+veteran\b/i, backed: p => /\bveteran\b/i.test(`${p.career || ''} ${p.additionalContext || ''}`) },
]

// "you will be asked", "you may be represented", "you'll be selected".
const CERTAINTY_RE = /\byou(?:'ll|\s+will|\s+would|\s+may|\s+might|\s+could|\s+are\s+going\s+to)\s+(?:also\s+|likely\s+|soon\s+)?(?:be\s+)?(?:directly\s+|personally\s+|automatically\s+)?(?:asked|required|selected|chosen|screened|tested|represented|enrolled|appointed|named|assigned|placed|picked|invited|surveyed|contacted)\b/i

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
export function findOverreach(parsed, profile = {}) {
  const found = []
  for (const field of FIELDS) {
    for (const sentence of sentences(parsed?.[field])) {
      const certainty = sentence.match(CERTAINTY_RE)
      if (certainty) found.push({ field, sentence, kind: 'certainty', match: certainty[0] })
      for (const s of STATUSES) {
        const m = sentence.match(s.re)
        if (!m) continue
        if (s.key === 'student' && !aboutTheReader(sentence, m[0].trim())) continue
        if (!s.backed(profile)) { found.push({ field, sentence, kind: 'status', status: s.key, match: m[0].trim() }); break }
      }
    }
  }
  return found
}

export function overreachCorrection(found) {
  const lines = found.slice(0, 3).map(f => (f.kind === 'status'
    ? `- ${JSON.stringify(f.sentence)} calls the reader "${f.match}", which the READER PROFILE doesn't say.`
    : `- ${JSON.stringify(f.sentence)} says what will happen to the reader personally ("${f.match}"), which the bill can't say.`))
  return [
    'Your previous draft went beyond what you know about this reader:',
    ...lines,
    'Rewrite it using only facts in the READER PROFILE. Age alone doesn\'t tell you whether someone is in school or working. Describe what the bill requires and of whom (for example "the bill requires schools to screen students"), never that this reader will be asked, selected, screened, or represented.',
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
    const bad = found.filter(f => f.field === field).map(f => f.sentence)
    if (!bad.length || typeof parsed[field] !== 'string') continue
    const kept = sentences(parsed[field]).filter(s => !bad.includes(s))
    parsed[field] = kept.length ? kept.join(' ') : EMPTY_FIELD[field]
  }
  return parsed
}
