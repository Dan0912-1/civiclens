// What a feed card's explanation is written from, and the cache key it is
// shared under. Pure functions; api/server.js does the reads and the AI call.
//
// A class of 30 looking at the same bill used to make nearly 30 AI calls,
// because the key held each student's exact age and whole interest list. Now:
//   - the prompt gets an age RANGE, never the exact age
//   - the prompt gets only the interests that match the bill's topics, when
//     we know those topics
//   - the key is a hash of the exact profile text the model is shown, so
//     nothing about a reader can reach the prompt without also reaching the
//     key. Two readers share text only when the model was told the same
//     things about both.
// The full bill page (/api/personalize) doesn't use any of this: it stays
// written for one exact profile.

import crypto from 'node:crypto'

// Lines that change what a law means for the reader, so one text can be true
// for everyone in a band:
//   16  full-hours work in most jobs (federal child labor rules), driving in
//       most states, most teen online-privacy rules
//   18  voting, contracts, jury duty, hazardous jobs, legal adulthood
//   21  alcohol, tobacco and vapes
//   26  end of cover on a parent's health plan
//   40  federal age-discrimination protection
//   62  earliest Social Security retirement benefits
//   65  Medicare
// 13 is the youngest age the profile accepts (COPPA), 99 the oldest.
const AGE_BANDS = [
  { min: 13, max: 15, label: '13–15' },
  { min: 16, max: 17, label: '16–17' },
  { min: 18, max: 20, label: '18–20' },
  { min: 21, max: 25, label: '21–25' },
  { min: 26, max: 39, label: '26–39' },
  { min: 40, max: 61, label: '40–61' },
  { min: 62, max: 64, label: '62–64' },
  { min: 65, max: 99, label: '65 or older' },
]

// Range answers from the old profile form. One that fits inside a band joins
// it; one that straddles a line above ("17-18" covers voters and non-voters)
// stays its own group.
const LEGACY_AGE_RANGES = {
  '13-14': '13–15',
  '15-16': '15–16',
  '17-18': '17–18',
  '18+': '18 or older',
  '19-21': '19–21',
  '22-25': '21–25',
  '26+': '26 or older',
}

/** The age range shown to the model, or '' when the age isn't known. */
export function feedAgeBand(age) {
  const raw = String(age ?? '').trim()
  if (Object.hasOwn(LEGACY_AGE_RANGES, raw)) return LEGACY_AGE_RANGES[raw]
  const n = raw === '' ? NaN : Number(raw)
  return AGE_BANDS.find(b => Number.isInteger(n) && n >= b.min && n <= b.max)?.label || ''
}

// Above this the prompt holds only sections picked by the reader's interests
// (BILL_TEXT_WORD_LIMIT in server.js), so the whole list matters.
export const FEED_TOPICS_MAX_WORDS = 4000
const TOPIC_WINDOW_WORDS = 800

/**
 * The topics a stored bill touches, or null when we can't say (not stored, no
 * text, too long, nothing recognized). Null means "use every interest".
 *
 * Deliberately generous: a missed topic would hide a real link to a reader's
 * interest, an extra one only costs some sharing. bills.topics is often
 * judged from the title alone, so the text is classified too, in the
 * 800-word pieces that `classify` (billSync.js classifyTopics) reads.
 */
export function feedBillTopics(row, classify) {
  const words = String(row?.full_text || '').split(/\s+/).filter(Boolean)
  if (!words.length || words.length > FEED_TOPICS_MAX_WORDS) return null
  const topics = new Set(row.topics || [])
  for (let i = 0; i < words.length; i += TOPIC_WINDOW_WORDS) {
    for (const t of classify(row.subjects || [], row.title || '', words.slice(i, i + TOPIC_WINDOW_WORDS).join(' '))) topics.add(t)
  }
  return topics.size ? [...topics].sort() : null
}

/**
 * The reader as the feed prompt sees them. `norm` is server.js's
 * normalizeProfile output. Built field by field, never spread: a field
 * missing here can't reach the prompt. Work, household, specific issues,
 * field of work and free text are left out of feed cards (the full bill page
 * uses them), and read as "not specified", not as "none".
 *
 * interestScope: 'all' (every interest listed), 'matching' (only those the
 * bill touches) or 'no_match' (the reader has interests, none touched).
 */
export function buildFeedProfile(norm, billTopics = null) {
  const all = [...new Set(norm.interests || [])].sort()
  const matching = billTopics ? all.filter(i => billTopics.includes(i)) : all
  return {
    state: norm.state || '',
    ageBand: feedAgeBand(norm.age),
    interests: matching,
    interestScope: !billTopics || !all.length ? 'all' : matching.length ? 'matching' : 'no_match',
    employment: '',
    familySituation: [],
    subInterests: [],
    career: '',
    additionalContext: '',
  }
}

function interestsLine({ interests, interestScope }) {
  if (interestScope === 'matching') return `${interests.join(', ')} (only the ones that match this bill's topics; the reader may have picked others, so never say what they did or didn't pick beyond these)`
  if (interestScope === 'no_match') return 'none that match this bill\'s topics (the reader picked other ones; never say they have no interests, and don\'t guess what they picked)'
  return interests.join(', ') || 'Not specified'
}

/** The READER PROFILE block of the feed prompt: all the model is told about the reader. */
export function feedReaderBlock(p) {
  const age = p.ageBand
    ? `${p.ageBand} (a range: this text is shown to readers of every age in it. Never state or guess an exact age, and write only what is true for everyone in the range. If a rule in the bill depends on age, say which ages it covers)`
    : 'not specified'
  return `READER PROFILE:
- State: ${p.state}
- Age: ${age}
- Working: ${p.employment || 'Not specified'}
- Household: ${(p.familySituation || []).join(', ') || 'Not specified'}
- Top interests: ${interestsLine(p)}
- Specific issues: ${(p.subInterests || []).join(', ') || 'None specified'}
- Field of work or interest: ${p.career || 'Not specified'}
- Other context: ${p.additionalContext || 'None provided'}`
}

/** The reader half of the feed cache key. */
export function feedReaderHash(feedProfile) {
  return crypto.createHash('md5').update(feedReaderBlock(feedProfile)).digest('hex').slice(0, 12)
}

// Bump when the feed prompt changes in a way the reader hash doesn't see
// (system prompt, bill block). Separate from promptVersion in server.js, so a
// feed-only change doesn't throw away full bill-page explanations.
// v18: age ranges and matching interests (was v17, shared with the bill page).
// v19: clears entries the repair step broke up ("$17. 50", "the U. S.
// Department"; personalizeGuards.js explanationSentences).
// Also clears entries whose title and latest action came from a visitor's
// request instead of our own row (trustedBill.js).
const FEED_PROMPT_VERSION = 'v19'

export function feedCacheKey({ billIdentity, statusBucket, textTag, feedProfile }) {
  return `${FEED_PROMPT_VERSION}-feed-${billIdentity}-${statusBucket}-t${textTag || '0'}-${feedReaderHash(feedProfile)}`
}
