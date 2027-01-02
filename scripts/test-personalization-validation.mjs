#!/usr/bin/env node
import assert from 'node:assert/strict'
import { validateFundingClaims } from '../api/personalizationValidation.js'
import { explanationSentences, findOverreach, findPartisanWording, limitRelevance, namesState, overreachCorrection, overreachLabel, relevanceLine, repairOverreach, settleDraft } from '../api/personalizeGuards.js'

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

// ─── One-sided or partisan wording ──────────────────────────────────────────
const partisan = (summary, source = '') => findPartisanWording({ summary }, source).map(f => f.sentence)
// Neutral reporting, and plain uses of the same words, are left alone.
for (const text of [
  'Supporters say the bill would lower costs; opponents say it would raise taxes.',
  'Supporters argue the bill is necessary to keep drivers safe, while critics argue the bill is unfair to small towns.',
  'Supporters say this bill is needed. Opponents say the bill is harmful to small farms.',
  'Democrats and Republicans both sponsored the bill.',
  'The bill has sponsors from both parties, including two Republicans and three Democrats.',
  'Most Republicans supported the bill and most Democrats opposed it in the House vote.',
  'Republicans say the bill would cut waste; Democrats say it would cut services.',
  'The House passed it with 212 Republicans and 6 Democrats voting yes.',
  'Supporters, mostly Democrats, say it would expand coverage; opponents, mostly Republicans, say it would raise premiums.',
  'Backers call the measure common-sense, and opponents call it a power grab.',
  'Advocates for renters support the bill, and landlord groups oppose it.',
  'People who support the change can comment until March 1, 2027, and so can people who oppose it.',
  'The bill would support school counselors with existing grant money.',
  'It supports research into childhood asthma.',
  'The commission must include members from both major political parties.',
  'No more than three of the five commissioners may belong to the same political party.',
  'The bill lets a parent oppose a school transfer at a hearing.',
  'Voters who are not registered with a party could vote in a primary election.',
  'Child support payments would be calculated from both parents\' income.',
  'The bill requires both parties to a contract to sign the notice.',
  'If you register by mail, you must vote in person the first time.',
  'You must stop for a school bus with its lights flashing, as the law requires today.',
  'If you are divorced, you must support your children until they turn 18.',
  'You would have to vote by mail or at an early voting site in your county.',
  'You would need to back up your claim with a receipt.',
  'Students likely to fail a class would be offered tutoring.',
  'Bridges likely to fail an inspection would be repaired first.',
  'The bill would take effect 90 days after it is signed.',
  'If the Senate approves it, the bill goes to the Governor.',
  'The bill raises the penalty for assault on a police officer.',
  'Assault on a nurse or hospital worker would become a felony.',
  'Schools would have to give families printed handouts about vaccines.',
  'The bill says the change is necessary to protect drinking water.',
  'The bill\'s findings state that this policy is important for rural hospitals.',
  'Current law stays in place, and schools keep setting their own policies.',
  'The bill would set a conservative limit on spending growth.',
  'It would create a progressive income tax with three brackets.',
  'This does not directly affect Connecticut residents; it matters if you follow federal land policy.',
  'The measure would give workers a fair hearing before they lose a license.',
  'Employers would have to show that the change is fair to part-time workers.',
  'The bill would fund treatment for people harmed by dangerous chemicals.',
  'Proponents say the measure would be beneficial for patients, but skeptics warn the measure would be harmful to rural clinics.',
  'Backers believe it would bring jobs; detractors believe it would harm wetlands.',
  'Some lawmakers support the bill and others oppose it.',
  'Republican and Democratic senators introduced the bill together.',
  'Democratic lawmakers and Republican lawmakers voted for it.',
  'Two Democrats and a Republican wrote the bill.',
  'Democrats argue the bill protects renters. Republicans argue it discourages new housing.',
  'Republicans voted for the bill and Democrats voted against it.',
  'Opponents say the policy is unfair, and supporters say the policy is overdue.',
  'In the Senate, Republicans backed it 48 to 2, while Democrats opposed it 45 to 3.',
  'Unions support the bill; business groups oppose it.',
  'The governor has not said whether she supports the bill.',
  'You could contact your state senator to support or oppose the bill.',
  'The bill would let you vote by mail without giving a reason.',
  'You must vote at your assigned polling place under current law.',
  'The law would stop schools from selling student data.',
  'Opponents of a zoning change would get 30 days to appeal.',
  'A new driver would have to pass a road test before getting a license.',
  'Applicants who are expected to pass the exam could start training early.',
  'The bill would add a fair housing office in Hartford.',
  'If the bill is not approved by June 2027, the program ends.',
  'The program is set to expire in 2027 unless Congress acts.',
  'The state must show that the law is necessary to protect public health.',
  'Each party in a lawsuit would pay its own costs.',
  'The bill bans threats or assault on election workers.',
  'The text says the policy is necessary because wells have run dry.',
  'Advocates and critics both spoke at the hearing, the bill summary says.',
  'Critics say the change is unfair to small stores. Supporters say the change is fair because large stores pay the same rate.',
  'The bill would define hazardous, harmful and dangerous waste.',
]) assert.deepEqual(partisan(text), [], text)
// Loaded words and party names the bill itself uses.
for (const [text, source] of [
  ['The course would cover communism, fascism and the Holocaust.', 'Instruction shall include communist and fascist regimes.'],
  ['Federal agencies would report on violent extremists who recruit online.', 'a report on violent extremism'],
  ['The bill creates a tax amnesty period that ends on June 30, 2027.', 'the tax amnesty period'],
  ['The Republican River Compact would stay as it is.', 'the Republican River Compact'],
]) assert.deepEqual(partisan(text, source), [], text)
// Taking a side is caught, also next to fair reporting.
for (const text of [
  'Republicans support this bill and it is good for you.','Republicans support this bill.','Democrats want to raise your taxes.',
  'This bill is a good step for renters.','You should support this bill.','You should vote against it.','You must stop this bill.','The bill is likely to pass.','The bill is likely to pass the House.','It is a common-sense fix.',
  'Critics call it a government handout.','Supporters say the bill is necessary.','Supporters say it cuts costs; opponents say it raises taxes, but this bill is harmful.',
  'Supporters say it cuts costs; opponents say it raises taxes. The bill is good for families.','Republicans want to protect kids while Democrats want to hurt them.','This is an assault on our freedom.','It is an assault on the rights of gun owners.',
  'We support this change.','Supporters say it cuts costs; opponents say you should vote no.','Radical activists wrote it.','Republicans and Democrats agree, but conservatives are right.','Studies show that the bill is beneficial.','It would hand power to extremists.',
  'Democrats and Republicans sponsored it. Republicans deserve the credit.','You need to back the bill.','The bill would be a win for workers.',
]) assert.ok(partisan(text).length, text)

// One regenerate with a note, then the sentence comes out.
const sided = { headline: 'Schools post menus', summary: 'Republicans support this bill. It applies in Connecticut, where you live.', if_it_passes: 'This bill is good for families.', if_it_fails: 'Schools keep their own rules.' }
const findPartisan = d => findPartisanWording(d, '', { stage: 'enacted' })
const fixes = {}
const again = structuredClone(sided)
assert.equal(settleDraft(again, { overreach: [], findPartisan, fixes, canRetry: true }), 'retry')
assert.deepEqual(again, sided)
assert.match(fixes.partisan, /mentioning political parties.*Republicans support this bill\./)
assert.equal(settleDraft(again, { overreach: [], findPartisan, fixes, canRetry: true }), 'repaired')
assert.equal(again.summary, 'It applies in Connecticut, where you live.')
assert.equal(again.if_it_passes, 'The changes described in the law apply to the people and places it names.')
// No attempt left: repaired at once. A clean draft is untouched.
assert.equal(settleDraft(structuredClone(sided), { overreach: [], findPartisan, fixes: {}, canRetry: false }), 'repaired')
assert.equal(settleDraft(structuredClone(again), { overreach: [], findPartisan, fixes: {}, canRetry: true }), 'ok')
// Removing one side's sentence doesn't leave the other side's verdict alone.
const lopsided = { summary: 'Supporters say the bill is needed. Opponents say you should vote against it. It applies in Connecticut, where you live.' }
settleDraft(lopsided, { overreach: [], findPartisan, fixes: {}, canRetry: false })
assert.equal(lopsided.summary, 'It applies in Connecticut, where you live.')

console.log('✓ personalization funding-accuracy tests passed')
