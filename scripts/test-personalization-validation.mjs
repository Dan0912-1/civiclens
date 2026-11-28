#!/usr/bin/env node
import assert from 'node:assert/strict'
import { validateFundingClaims } from '../api/personalizationValidation.js'
import { findOverreach, overreachCorrection, repairOverreach } from '../api/personalizeGuards.js'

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

console.log('✓ personalization funding-accuracy tests passed')
