#!/usr/bin/env node
import assert from 'node:assert/strict'
import { validateFundingClaims } from '../api/personalizationValidation.js'
import { findOverreach, namesState, overreachCorrection, overreachLabel, relevanceLine, repairOverreach } from '../api/personalizeGuards.js'

const allowableUseText = 'Existing education program funds may be used for artificial intelligence literacy and training.'

assert.throws(
  () => validateFundingClaims({
    headline: 'Schools get new AI funding',
    summary: 'Your school can apply for new funding for AI classes.',
    if_it_passes: 'Schools receive funding.',
    if_it_fails: 'No grants are available.',
  }, allowableUseText),
  /existing funds described as new funding/
)

assert.doesNotThrow(() => validateFundingClaims({
  headline: 'Existing education funds could cover AI lessons',
  summary: 'The bill adds AI literacy as an allowable use of money already available through the program.',
  if_it_passes: 'Schools could choose to spend existing funds on AI literacy.',
  if_it_fails: 'Current allowable uses stay the same.',
}, allowableUseText))


// ─── Claims about the reader the profile doesn't support (QA, CT HB 5323) ────
// The feed path's stripped profile: state, age and interests only.
const feedProfile = { state: 'CT', age: 17, employment: '', familySituation: [], interests: ['environment', 'education'], career: '', additionalContext: '' }
const hb5323 = {
  headline: 'New food screening in Connecticut schools',
  summary: 'Because you are a 17-year-old student in Connecticut, you will be directly asked to complete the screening. The bill requires schools to screen students for food insecurity each year.',
  if_it_passes: 'You may be represented on the food-education working group.',
  if_it_fails: 'Schools keep their current screening rules.',
}
const found = findOverreach(hb5323, feedProfile)
assert.deepEqual(found.map(f => [f.field, f.kind]), [['summary', 'certainty'], ['summary', 'status'], ['if_it_passes', 'certainty']])
assert.match(overreachCorrection(found), /calls the reader "17-year-old student"|calls the reader "student"/)
assert.match(overreachCorrection(found), /Age alone doesn't tell you/)
const repaired = repairOverreach(structuredClone(hb5323), found)
assert.equal(repaired.summary, 'The bill requires schools to screen students for food insecurity each year.')
assert.doesNotMatch(JSON.stringify(repaired), /17-year-old student|you will be|you may be/i)
assert.ok(repaired.if_it_passes.length > 10)
// Talking about students as the bill's subject is fine.
assert.deepEqual(findOverreach({ summary: 'The bill requires schools to screen students.' }, feedProfile), [])
// Backed by the profile: no flag.
assert.deepEqual(findOverreach({ summary: 'As a student in Connecticut, you could see this at your school.' }, { ...feedProfile, additionalContext: 'I am a high school junior' }), [])
assert.deepEqual(findOverreach({ summary: 'Your paycheck could change.' }, { ...feedProfile, employment: 'part_time' }), [])
assert.deepEqual(findOverreach({ summary: 'Your paycheck could change.' }, feedProfile).map(f => f.status), ['worker'])
assert.deepEqual(findOverreach({ summary: 'Your landlord could raise the rent.' }, feedProfile).map(f => f.status), ['renter'])

// ─── Dates, obligations, assumed facilities, speculation (QA, CT HB 5323) ────
const hb5323Text = 'Section 1. (NEW) (Effective July 1, 2026) (a) As used in this section, "school-based health center" means a health center located in a public school that provides primary care to students. (b) Not later than January 1, 2028, the Commissioner of Public Health shall recommend a screening tool that school-based health centers may use to screen students for environmental health risks. (c) The commissioner shall post the recommendation on the department website. ' + 'Additional definitions and reporting language follow here. '.repeat(3)
const detailProfile = { state: 'CT', age: 17, employment: 'part_time', familySituation: ['standard'], interests: ['environment', 'education'], career: '', additionalContext: '' }
const hb5323Card = {
  headline: 'A recommended health screening tool for Connecticut school health centers',
  summary: 'The Commissioner of Public Health would recommend a screening tool by January 1, 2028. Starting July 1, 2026, every school-based health center must use that tool. You live in Connecticut, where the bill applies.',
  if_it_passes: 'Your school\'s health center would screen you, which could affect the health and environmental lessons you receive.',
  if_it_fails: 'School-based health centers keep choosing their own screening tools.',
}
const dateFound = findOverreach(hb5323Card, detailProfile, { sourceText: hb5323Text, bill: { state: 'CT', isStateBill: true } })
const labels = dateFound.map(overreachLabel)
assert.ok(labels.some(l => l === 'date:conflict' || l === 'date:obligation'), labels.join(','))
assert.ok(labels.includes('school'), labels.join(','))
assert.ok(labels.includes('speculation'), labels.join(','))
assert.ok(!labels.includes('impersonal'), labels.join(','))
assert.match(overreachCorrection(dateFound), /two different dates|only recommends/)
const dateRepaired = repairOverreach(structuredClone(hb5323Card), dateFound)
assert.doesNotMatch(dateRepaired.summary, /must use that tool/)
assert.match(dateRepaired.summary, /recommend a screening tool by January 1, 2028/)
assert.doesNotMatch(dateRepaired.if_it_passes, /your school|lessons you receive/i)
// With no text to check against, the card still can't contradict itself.
assert.deepEqual(findOverreach(hb5323Card, detailProfile, { sourceText: '' }).filter(f => f.kind === 'date').map(overreachLabel), ['date:conflict'])
// A date the bill doesn't contain is flagged; the bill's own dates are not.
assert.deepEqual(findOverreach({ summary: 'By March 3, 2027, you would see a new tool.' }, detailProfile, { sourceText: hb5323Text }).map(overreachLabel), ['date:unsupported'])
assert.deepEqual(findOverreach({ summary: 'By January 1, 2028, the commissioner must recommend a tool for you.' }, detailProfile, { sourceText: hb5323Text }), [])
// A "must" on a date the bill only ties to a recommendation.
assert.deepEqual(findOverreach({ summary: 'By January 1, 2028, every center must use the tool on you.' }, detailProfile, { sourceText: hb5323Text }).map(overreachLabel), ['date:obligation'])
// A real requirement keeps its "must".
const wageText = 'Section 1. (Effective January 1, 2027) Each employer shall pay each employee not less than sixteen dollars and fifty cents per hour. ' + 'Further provisions follow. '.repeat(10)
assert.deepEqual(findOverreach({ summary: 'Starting January 1, 2027, employers must pay you at least $16.50 an hour.' }, detailProfile, { sourceText: wageText }), [])
// Effective date given only in the action metadata still counts.
assert.deepEqual(findOverreach({ summary: 'The law would start July 1, 2027 for you.' }, detailProfile, { sourceText: wageText + '\n- Takes Effect On (future date): 2027-07-01' }), [])
// "If your school has one" is an honest conditional, and a profile that names a school backs it.
assert.deepEqual(findOverreach({ summary: 'If your school has a school-based health center, it could choose the tool.' }, detailProfile), [])
assert.deepEqual(findOverreach({ summary: 'Your school\'s health center could choose the tool.' }, { ...detailProfile, additionalContext: 'high school junior' }), [])

// ─── Summaries with no tie to the reader (HR 10136, CT HB 5518) ──────────────
const crossett = { headline: 'Transfers the Crossett Experimental Forest', summary: 'The bill transfers the Crossett Experimental Forest in Arkansas from the Forest Service to the University of Arkansas.', if_it_passes: 'The university would manage the land.', if_it_fails: 'The Forest Service keeps managing it.', topic_tag: 'Environment' }
const crossettText = 'The Secretary of Agriculture shall convey to the University of Arkansas all right, title, and interest of the United States in the Crossett Experimental Forest in Ashley County, Arkansas. ' + 'Further terms follow. '.repeat(5)
const imp = findOverreach(crossett, feedProfile, { sourceText: crossettText, bill: { state: 'US', isStateBill: false } })
assert.deepEqual(imp.map(overreachLabel), ['impersonal'])
assert.match(overreachCorrection(imp), /doesn't directly affect Connecticut residents/)
const crossettFixed = repairOverreach(structuredClone(crossett), imp)
assert.equal(crossettFixed.summary, `${crossett.summary} Nothing in it is specific to Connecticut, where you live; it matters most if you follow environmental policy.`)
// Arkansas reader: the text names their state, so don't say it isn't specific to them.
assert.equal(relevanceLine({ bill: { state: 'US' }, profile: { state: 'AR' }, topic: 'Environment', sourceText: crossettText }), 'Some of its provisions name Arkansas, where you live.')
// A state name only counts as that state (PR review): Washington, D.C. isn't
// Washington state, and West Virginia isn't Virginia.
const dcOnly = 'Begun and held at the City of Washington on Monday, the sixth day of January. The Administrator shall relocate the headquarters office to Washington, D.C., and maintain a field office in Washington, DC and in Washington D.C. within the District of Columbia. This Act was enacted at Washington. The George Washington Memorial Parkway is unaffected.'
assert.equal(namesState(dcOnly, 'WA'), false)
assert.equal(relevanceLine({ bill: { state: 'US' }, profile: { state: 'WA' }, topic: 'Economy', sourceText: dcOnly }), 'Nothing in it is specific to Washington, where you live; it matters most if you follow economic policy.')
assert.equal(namesState(dcOnly, 'DC'), true)
assert.equal(namesState('The Secretary shall convey national forest land in Washington and in the State of Washington to Washington State University.', 'WA'), true)
assert.equal(namesState('Funds go to Spokane, Washington.', 'WA'), true)
const wvOnly = 'The Secretary shall designate the Monongahela National Forest in West Virginia as a wilderness study area, in consultation with the Governor of WEST VIRGINIA and west virginia counties.'
assert.equal(namesState(wvOnly, 'VA'), false)
assert.equal(relevanceLine({ bill: { state: 'US' }, profile: { state: 'VA' }, topic: 'Environment', sourceText: wvOnly }), 'Nothing in it is specific to Virginia, where you live; it matters most if you follow environmental policy.')
assert.equal(namesState(wvOnly, 'WV'), true)
assert.equal(namesState(`${wvOnly} The George Washington National Forest in Virginia is included.`, 'VA'), true)
// Arkansas still matches its own name, and Kansas doesn't match inside it.
assert.equal(namesState(crossettText, 'AR'), true)
assert.equal(namesState(crossettText, 'KS'), false)
assert.equal(relevanceLine({ bill: { state: 'CT', isStateBill: true }, profile: { state: 'CT' }, topic: 'Environment' }), 'It applies in Connecticut, where you live; it matters most if you follow environmental policy.')
assert.equal(relevanceLine({ bill: { state: 'TX', isStateBill: true }, profile: { state: 'CT' }, topic: 'Housing' }), "It's a Texas bill, so it doesn't apply in Connecticut, where you live.")
assert.equal(relevanceLine({ bill: { state: 'US' }, profile: {} }), '')
// A summary that already speaks to the reader is left alone; no bill passed → no check.
assert.deepEqual(findOverreach({ ...crossett, summary: crossett.summary + ' It doesn\'t directly affect you in Connecticut.' }, feedProfile, { sourceText: crossettText, bill: { state: 'US' } }), [])
assert.deepEqual(findOverreach(crossett, feedProfile), [])

console.log('✓ personalization funding-accuracy tests passed')
