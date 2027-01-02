#!/usr/bin/env node
import assert from 'node:assert/strict'
import { validateFundingClaims } from '../api/personalizationValidation.js'
import { explanationSentences, findOverreach, limitRelevance, namesState, overreachCorrection, overreachLabel, relevanceLine, repairOverreach } from '../api/personalizeGuards.js'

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

// A bill that really awards grants has a "Use of funds" section too: the
// accurate summary must pass.
const grantCard = {
  headline: 'The bill creates a grant program for school counselors',
  summary: 'The bill provides funding for school counselors. Schools could apply for grants to hire them.',
  if_it_passes: 'Schools could receive funding for counselors.',
  if_it_fails: 'No federal grant for this starts.',
}
for (const text of [
  'The Secretary shall award grants to local educational agencies. (b) USE OF FUNDS.—A grant may be used for hiring counselors. (c) There are authorized to be appropriated $50,000,000 for fiscal year 2027.',
  'The Secretary may make competitive grants to schools. Use of funds: counselors.',
  'The department shall establish and administer a program to provide\ngrants to districts. Grant money may be used for counselors.',
  'USE OF FUNDS. To carry out this section, there is hereby appropriated from the general fund $2,000,000.',
  'For purposes of this section $5,000,000 is appropriated, which may be used for counselors.',
]) assert.doesNotThrow(() => validateFundingClaims(structuredClone(grantCard), text), text)
// Money another law provides is still existing money, and the error says what to fix.
for (const text of [allowableUseText, 'Funds authorized to be appropriated under section 5 may be used for counselors.']) {
  assert.throws(() => validateFundingClaims(grantCard, text), err => /creates a grant/.test(err.correction) && /existing funds/.test(err.correction), text)
}
// Saying there is no new money is the accurate statement.
for (const summary of ['It does not provide new funding.', "It doesn't create a new grant.", 'Schools may spend existing money on this without receiving any new funding.']) {
  assert.doesNotThrow(() => validateFundingClaims({ summary }, allowableUseText), summary)
}
// A negation in an earlier sentence doesn't excuse a later claim.
assert.throws(() => validateFundingClaims({ summary: 'It does not change taxes. It provides funding for AI.' }, allowableUseText))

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

// ─── QA batch 7: tense on enacted bills, facts the profile never gave ────────
const today = '2026-11-28'
// CT HB 5323, signed 2026-06-04: written conditionally under "NOW THAT IT'S LAW".
const hb5323Law = {
  headline: 'Connecticut school health centers get a recommended screening tool',
  summary: 'The law has the Commissioner of Public Health recommend a screening tool for school-based health centers. It applies in Connecticut, where you live.',
  if_it_passes: 'If the bill becomes law, any school-based health center would be able to use the recommended tool.',
  if_it_fails: 'If the bill does not pass, school-based health centers keep choosing their own screening tools.',
}
const lawFound = findOverreach(hb5323Law, detailProfile, { stage: 'enacted', today })
assert.deepEqual(lawFound.map(f => [f.field, overreachLabel(f)]), [['if_it_passes', 'tense:conditional'], ['if_it_fails', 'tense:conditional']])
assert.match(overreachCorrection(lawFound), /already law/)
const lawFixed = repairOverreach(structuredClone(hb5323Law), lawFound)
assert.equal(lawFixed.if_it_passes, 'Any school-based health center will be able to use the recommended tool.')
assert.doesNotMatch(lawFixed.if_it_fails, /if the bill/i)
assert.doesNotMatch(JSON.stringify(lawFixed), /if the bill (?:becomes law|passes|does not pass)/i)
// The same wording on a bill that isn't law yet is right.
assert.deepEqual(findOverreach(hb5323Law, detailProfile, { stage: 'pending', today }), [])
assert.deepEqual(findOverreach(hb5323Law, detailProfile, { stage: 'passed_both', today }), [])
assert.deepEqual(findOverreach(hb5323Law, detailProfile), [])
// HB 5557 (signed 2026-06-02) and HB 5518: future tense for dates already reached.
const hb5557 = {
  headline: 'New rules for Connecticut disability services',
  summary: 'The changes take effect on July 1, 2026. Starting October 1 2026, providers must post their rules, and the rules will be in effect beginning October 1 2026. It applies in Connecticut, where you live.',
  if_it_passes: 'Providers must follow the new rules, which took effect on July 1, 2026.',
  if_it_fails: 'Before this law, providers set their own posting rules.',
}
const pastFound = findOverreach(hb5557, detailProfile, { stage: 'enacted', today })
assert.deepEqual(pastFound.map(f => [f.field, overreachLabel(f), f.match]), [['summary', 'tense:past_date', 'July 1, 2026'], ['summary', 'tense:past_date', 'October 1 2026']])
assert.match(overreachCorrection(pastFound), /today is 2026-11-28/)
const pastFixed = repairOverreach(structuredClone(hb5557), pastFound)
assert.equal(pastFixed.summary, 'The changes took effect on July 1, 2026. Since October 1 2026, providers must post their rules, and the rules took effect on October 1 2026. It applies in Connecticut, where you live.')
// A date still ahead keeps its future tense; past tense on a past date passes.
assert.deepEqual(findOverreach({ summary: 'Starting January 1, 2027, providers must post their rules for you in Connecticut.' }, detailProfile, { stage: 'enacted', today }), [])
assert.deepEqual(findOverreach({ summary: 'The law took effect on July 1, 2026 and applies to you in Connecticut.' }, detailProfile, { stage: 'enacted', today }), [])
// No date given: only the conditional wording is checked.
assert.deepEqual(findOverreach(hb5557, detailProfile, { stage: 'enacted' }), [])

// Facts about the reader the profile doesn't give (HB 5557, HB 5518).
const assumedCard = {
  headline: 'Bottled water labels change in Connecticut',
  summary: 'As a Connecticut resident who drinks bottled water, you would see new labels. Because you are 17 and not currently receiving services for an intellectual disability, the service changes do not apply to you.',
  if_it_passes: 'Your disability services would be reviewed each year.',
  if_it_fails: 'Bottled water labels stay as they are.',
}
const assumedFound = findOverreach(assumedCard, feedProfile)
assert.deepEqual(assumedFound.map(f => [f.field, f.kind]), [['summary', 'assumed'], ['summary', 'assumed'], ['if_it_passes', 'assumed']])
assert.match(overreachCorrection(assumedFound), /Write it as a conditional instead/)
assert.match(overreachCorrection(assumedFound), /habits, health, disability/)
const assumedFixed = repairOverreach(structuredClone(assumedCard), assumedFound)
assert.doesNotMatch(JSON.stringify(assumedFixed), /drinks bottled water|not currently receiving|Your disability/)
// The conditional the prompt asks for passes.
for (const ok of [
  'If you drink bottled water, you would see new labels in Connecticut.',
  'If you receive services for an intellectual disability, your provider would have to post its rules.',
  'Whether you are receiving services or not, the bill applies to providers in Connecticut, where you live.',
  'As a Connecticut resident who follows environmental policy, you may want to track this.',
  'As a Connecticut resident, you live where the bill applies.',
  'The bill requires providers to review services for people receiving them in Connecticut, where you live.',
]) assert.deepEqual(findOverreach({ summary: ok }, feedProfile), [], ok)
// The reader's own words back it.
assert.deepEqual(findOverreach({ summary: 'Because you drink well water, the testing rule reaches your home.' }, { ...detailProfile, additionalContext: 'We drink well water at home' }).filter(f => f.kind === 'assumed'), [])

// PR #156 review: the profile's employment field backs a work claim, and a
// water bill's "your drinking water supply" isn't a claim about the reader.
const assumedIn = (summary, profile) => findOverreach({ summary }, profile).filter(f => f.kind === 'assumed').map(f => f.match)
const worksLine = 'As someone who works part-time in Connecticut, the scheduling rules apply to your shifts.'
assert.deepEqual(assumedIn(worksLine, { ...detailProfile, employment: 'part_time' }), [])
assert.deepEqual(assumedIn('As a Connecticut adult who has a full-time job, the rules apply to you.', { ...detailProfile, employment: 'full_time' }), [])
assert.deepEqual(assumedIn(worksLine, feedProfile), ['As someone who works'])
assert.deepEqual(assumedIn(worksLine, { ...detailProfile, employment: 'none' }), ['As someone who works'])
assert.deepEqual(assumedIn('As a resident who is retired, the pension change reaches you.', { ...detailProfile, employment: 'retired' }), [])
assert.deepEqual(assumedIn('As a resident who is retired, the pension change reaches you.', detailProfile), ['As a resident who is'])
for (const generic of [
  'Under the bill, your drinking water supply would be tested each year in Connecticut, where you live.',
  'Your water supply would be tested for lead under the bill, which applies in Connecticut, where you live.',
  'The bill aims to protect your well-being through school health centers in Connecticut, where you live.',
]) assert.deepEqual(assumedIn(generic, feedProfile), [], generic)
// A habit or a private well is still a claim.
assert.deepEqual(assumedIn('Your well would be tested every year.', feedProfile), ['Your well'])
assert.deepEqual(assumedIn('Since you drink bottled water, the labels would change for you.', feedProfile), ['you drink'])

// ─── Relevance cap ───────────────────────────────────────────────────────────
const capped = (topic_tag, profile, summary = 'The bill changes a federal rule.') => {
  const p = { topic_tag, summary, relevance: 8 }
  limitRelevance(p, profile)
  return p.relevance
}
// A topic the reader picked is never capped, at any age, with no job.
const TAGS = { education: 'Education', healthcare: 'Healthcare', economy: 'Economy', environment: 'Environment', technology: 'Technology', housing: 'Housing', civil_rights: 'Civil Rights', immigration: 'Immigration', community: 'Community' }
for (const [interest, tag] of Object.entries(TAGS)) {
  for (const age of ['15', '30', '']) assert.equal(capped(tag, { age, employment: 'none', interests: [interest] }), 8, `${interest} ${age}`)
}
// One they didn't pick still is.
assert.equal(capped('Immigration', { age: '15', interests: ['housing'] }), 3)
assert.equal(capped('Other', { age: '30', interests: ['economy'] }), 3)
assert.equal(capped('Economy', { age: '30', employment: 'full_time', interests: [] }), 8)
assert.equal(capped('Economy', { age: '30', interests: [] }, 'The bill changes the income tax.'), 8)

// ─── Sentence splitting: dollar amounts and abbreviations stay whole ─────────
const wageCard = { summary: 'The bill raises the federal minimum wage from $7.25 to $17.50 an hour. You may be required to fill out a new form. The U.S. Department of Labor enforces it in Washington, D.C. and you live in Connecticut.' }
const wageFixed = repairOverreach(structuredClone(wageCard), findOverreach(wageCard, feedProfile))
assert.equal(wageFixed.summary, 'The bill raises the federal minimum wage from $7.25 to $17.50 an hour. The U.S. Department of Labor enforces it in Washington, D.C. and you live in Connecticut.')
// The whole sentence goes, not just the half after the decimal.
const halfCard = { summary: 'If wages reach $17.50 an hour, you will be asked to sign a form. It applies in Connecticut, where you live.' }
assert.equal(repairOverreach(structuredClone(halfCard), findOverreach(halfCard, feedProfile)).summary, 'It applies in Connecticut, where you live.')
for (const [text, n] of [
  ['It covers the U.S. The fee is 2.5 percent! Does it last? Yes.', 4],
  ['Rep. Smith and Sen. Lee wrote H.R. 5 and S. 12 under Sec. 4, No. 7. It starts Jan. 1, 2027.', 2],
  ['The law took effect in 2026. 18-year-olds could register.', 2],
  ['It adds "covered products." The rule covers apps (e.g. games). Schools report by 5 p.m. each day', 3],
  ['The current answer is no. The bill changes that.', 2],
  ['Acme Inc. Stores would close. Grants go to Acme, Inc. The bill caps them.', 3],
]) {
  assert.equal(explanationSentences(text).length, n, text)
  assert.equal(explanationSentences(text).join(' '), text)
}
assert.deepEqual(explanationSentences(''), [])

console.log('✓ personalization funding-accuracy tests passed')
