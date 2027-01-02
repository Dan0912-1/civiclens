#!/usr/bin/env node
// Regression tests for src/lib/actionDate.js and the places that read
// bills.latest_action_date as "the last thing that happened".
//
// Cases are real production rows from 2026-09-28: effective dates (GA sb160,
// MN hf3827), scheduled DC hearings (b769, b707), and Alaska/Michigan rows
// whose text names a past date but whose stamp is a few days ahead.
//
// Plain node + assert to match the other scripts/test-*.mjs checks.

import assert from 'node:assert/strict'
import { classifyActionDate, describeLatestAction, formatActionDate } from '../src/lib/actionDate.js'
import { computeScore } from '../api/billRanker.js'
import { normalizeStatus, laterStage } from '../api/billSync.js'
import { deriveStage, stageFromLegiScanStatus, stageBadge, alignOutcomeDates, stageToWriteBack, introducedDateFallback } from '../api/billStatus.js'
import { stageLabels, outcomeLabels, billWithDetailStage, stageDisplayLabel } from '../src/lib/billStage.js'
import { isCurrentLink } from '../src/lib/navLinks.js'
import { deriveFederalProgress } from '../api/federalProgress.js'

const TODAY = '2026-09-28'
let passed = 0
function check(name, fn) {
  fn()
  passed++
  console.log(`  ok  ${name}`)
}

check('past and missing dates stay past', () => {
  assert.deepEqual(classifyActionDate('Referred to Education', '2026-09-20', TODAY), { kind: 'past', date: '2026-09-20' })
  assert.deepEqual(classifyActionDate('Passed Senate', TODAY, TODAY), { kind: 'past', date: TODAY })
  assert.deepEqual(classifyActionDate('No recent action', '', TODAY), { kind: 'past', date: '' })
})

check('future effective dates are effective', () => {
  assert.deepEqual(classifyActionDate('Effective Date', '2028-07-01', TODAY), { kind: 'effective', date: '2028-07-01' })
  assert.deepEqual(classifyActionDate('Effective date 01/01/2027', '2027-01-01', TODAY), { kind: 'effective', date: '2027-01-01' })
  assert.deepEqual(classifyActionDate('Effective 10/6/26', '2026-10-06', TODAY), { kind: 'effective', date: '2026-10-06' })
})

check('other future dates are scheduled', () => {
  assert.deepEqual(classifyActionDate('Public Hearing', '2026-10-23', TODAY), { kind: 'scheduled', date: '2026-10-23' })
  assert.deepEqual(classifyActionDate('Committee Mark-up of B26-0707', '2026-10-14', TODAY), { kind: 'scheduled', date: '2026-10-14' })
  assert.deepEqual(classifyActionDate('FN4: (CC:HB263/EED)', '2026-09-30', TODAY), { kind: 'scheduled', date: '2026-09-30' })
})

check('a past date written in the text wins over a future stamp', () => {
  assert.deepEqual(classifyActionDate('VETOED BY GOVERNOR 8/31/26', '2026-09-30', TODAY), { kind: 'past', date: '2026-08-31' })
  assert.deepEqual(classifyActionDate('PERMANENTLY FILED 9/22 LEGIS RESOLVE 34', '2026-09-30', TODAY), { kind: 'past', date: '2026-09-22' })
  assert.deepEqual(classifyActionDate('Bill Electronically Reproduced 09/24/2026', '2026-09-29', TODAY), { kind: 'past', date: '2026-09-24' })
  assert.deepEqual(classifyActionDate('EFFECTIVE DATE(S) OF LAW 9/10/26', '2026-09-30', TODAY), { kind: 'past', date: '2026-09-10' })
})

check('display copy', () => {
  assert.equal(formatActionDate('2028-07-01'), 'Jul 1, 2028')
  assert.deepEqual(describeLatestAction('Effective Date', '2028-07-01', TODAY),
    { kind: 'effective', label: 'Takes effect', text: 'Jul 1, 2028', date: '' })
  assert.deepEqual(describeLatestAction('Public Hearing', '2026-10-23', TODAY),
    { kind: 'scheduled', label: 'Scheduled', text: 'Public Hearing on Oct 23, 2026', date: '' })
  assert.deepEqual(describeLatestAction('No recent action', '2026-10-23', TODAY),
    { kind: 'scheduled', label: 'Scheduled', text: 'Oct 23, 2026', date: '' })
  assert.deepEqual(describeLatestAction('Passed House', '2026-09-01', TODAY),
    { kind: 'past', label: 'Last action', text: 'Passed House', date: '2026-09-01' })
})

// Real "today" here: the ranker computes recency against the clock.
const iso = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)
const base = { full_text: true, text_word_count: 2000, topics: ['education'], title: 'An act concerning schools', bill_type: 'sb', jurisdiction: 'GA' }
const score = (b) => computeScore({ ...base, ...b })

check('ranker: a future effective date earns no recency', () => {
  const effective = score({ status_stage: 'introduced', latest_action: 'Effective Date', latest_action_date: iso(640) })
  const stale = score({ status_stage: 'introduced', latest_action: 'Referred to committee', latest_action_date: iso(-400) })
  const fresh = score({ status_stage: 'introduced', latest_action: 'Referred to committee', latest_action_date: iso(-3) })
  assert.equal(effective, stale)
  assert.equal(fresh - effective, 25)
  const enacted = score({ status_stage: 'enacted', latest_action: 'Effective Date', latest_action_date: iso(640) })
  const oldLaw = score({ status_stage: 'enacted', latest_action: 'Signed by Governor', latest_action_date: iso(-400) })
  assert.equal(enacted, oldLaw) // keeps the enacted-law floor
})

check('ranker: a scheduled event counts as today', () => {
  const hearing = score({ status_stage: 'in_committee', latest_action: 'Public Hearing', latest_action_date: iso(20) })
  const today = score({ status_stage: 'in_committee', latest_action: 'Public Hearing', latest_action_date: iso(0) })
  assert.equal(hearing, today)
})

check('normalizeStatus: effective-date actions are enacted', () => {
  for (const text of ['Effective Date', 'Effective date 01/01/2027', 'Effective 10/6/26', '(H) EFFECTIVE DATE(S) OF LAW 1/1/27', "Effective without Governor's signature"]) {
    assert.equal(normalizeStatus('bill', text), 'enacted', text)
  }
  assert.equal(normalizeStatus('bill', 'Amendment to effective date adopted'), 'introduced')
  assert.equal(normalizeStatus('bill', 'Public Hearing'), 'introduced')
})

check('normalizeStatus: the second chamber acting means both passed (HR 2347)', () => {
  // HR 2347 read "introduced" after the Senate passed it with a substitute.
  assert.equal(normalizeStatus('', 'Message on Senate action sent to the House.', 'House'), 'passed_both')
  assert.equal(normalizeStatus('', 'Message on Senate action sent to the House.', 'hr'), 'passed_both')
  assert.equal(normalizeStatus('', 'Passed Senate with an amendment by Yea-Nay Vote. 60 - 38.', 'hr'), 'passed_both')
  assert.equal(normalizeStatus('', 'Passed/agreed to in House: On motion to suspend the rules and pass the bill Agreed to by the Yeas and Nays.', 's'), 'passed_both')
  assert.equal(normalizeStatus('', 'Message on House action received in Senate and at desk: House amendment to Senate bill.', 'Senate'), 'passed_both')
  assert.equal(normalizeStatus('', 'Resolving differences -- House actions: On motion that the House agree to the Senate amendment Agreed to by voice vote.', 'hr'), 'passed_both')
})

check('normalizeStatus: in the second chamber means the first passed it', () => {
  // ~600 House bills read "in committee" or "introduced" from these.
  assert.equal(normalizeStatus('', 'Received in the Senate and Read twice and referred to the Committee on Finance.', 'hr'), 'passed_one')
  assert.equal(normalizeStatus('', 'Received in the Senate.', 'hr'), 'passed_one')
  // S 1288 / S 2479: the House's "Held at the desk" right after Senate passage.
  assert.equal(normalizeStatus('', 'Held at the desk.', 's'), 'passed_one')
  assert.equal(normalizeStatus('', 'Message on Senate action sent to the House.', 's'), 'passed_one')
  assert.equal(normalizeStatus('', 'Resolution agreed to in Senate without amendment and with a preamble by Unanimous Consent.', 'sres'), 'passed_one')
})

check('normalizeStatus: an amendment passing is not the bill passing', () => {
  assert.equal(normalizeStatus('', 'S.Amdt.3456 Amendment SA 3456 agreed to in Senate by Voice Vote.', 'hr'), 'introduced')
})

check('normalizeStatus: no origin chamber behaves as before (state callers)', () => {
  assert.equal(normalizeStatus('', 'Message on Senate action sent to the House.'), 'introduced')
  assert.equal(normalizeStatus('', 'Referred to the Committee on Ways and Means.', 'hr'), 'in_committee')
  assert.equal(normalizeStatus('', 'On passage Passed by the Yeas and Nays: 250 - 170 (Roll no. 123).', 'hr'), 'passed_one')
})

check('laterStage: never moves a bill backward, but terminal stages can change', () => {
  assert.equal(laterStage('passed_one', 'introduced'), 'passed_one')
  assert.equal(laterStage('passed_both', 'in_committee'), 'passed_both')
  assert.equal(laterStage('introduced', 'passed_one'), 'passed_one')
  assert.equal(laterStage('passed_both', 'enacted'), 'enacted')
  assert.equal(laterStage('failed', 'in_committee'), 'in_committee')
  assert.equal(laterStage(undefined, 'in_committee'), 'in_committee')
})


// QA: HR 2347 read INTRODUCED on its search card, "In Congress" on the
// homepage and "Passed" on its page. One derivation now feeds all three.
check('deriveStage: HR 2347 reads the same from every source', () => {
  const lastAction = 'Message on Senate action sent to the House.'
  // Search card: action text only, plus the bill type.
  assert.equal(deriveStage({ lastAction, originChamber: 'hr' }), 'passed_both')
  // A stored row that still says introduced.
  assert.equal(deriveStage({ storedStage: 'introduced', lastAction, originChamber: 'House' }), 'passed_both')
  // LegiScan progress that only got as far as engrossed.
  assert.equal(deriveStage({ progress: [{ event: 1 }, { event: 2 }], lastAction, originChamber: 'House' }), 'passed_both')
  // Both chambers passed it, but the Senate passed its own substitute
  // (bills.text_version "Engrossed Amendment Senate"): the House still has to
  // agree, so the badge must not read as a bare "Passed both chambers".
  const amended = stageBadge('passed_both', 'hr', { textVersion: 'Engrossed Amendment Senate', latestAction: lastAction })
  assert.equal(amended.label, 'Senate amendment pending in the House')
  assert.notEqual(amended.label, 'Passed both chambers')
  assert.match(amended.note, /different versions: the Senate passed its own amended version\. Next, the House must agree/)
  assert.doesNotMatch(amended.label, /President/)
  // No text version known: unchanged.
  assert.deepEqual(stageBadge('passed_both', 'hr'), { label: 'Passed both chambers', kind: 'passed' })
})
check('stageBadge: same text sent on still reads "Passed both chambers"', () => {
  assert.deepEqual(stageBadge('passed_both', 'hr', { textVersion: 'Enrolled Bill', latestAction: 'Presented to President.' }), { label: 'Passed both chambers', kind: 'passed' })
  assert.deepEqual(stageBadge('passed_both', 'hr', { textVersion: 'Engrossed Amendment Senate', latestAction: 'Presented to President.' }), { label: 'Passed both chambers', kind: 'passed' })
  assert.deepEqual(stageBadge('passed_both', 'hr', { textVersion: 'Engrossed Amendment Senate', latestAction: 'On motion that the House agree to the Senate amendment Agreed to by voice vote.' }), { label: 'Passed both chambers', kind: 'passed' })
  // Another round of amendments: still two versions.
  assert.equal(stageBadge('passed_both', 'hr', { textVersion: 'Engrossed Amendment Senate', latestAction: 'On motion that the House agree to the Senate amendment with an amendment Agreed to by voice vote.' }).label, 'Senate amendment pending in the House')
  assert.equal(stageBadge('passed_both', 's', { textVersion: 'Engrossed Amendment House', latestAction: 'Message on House action received in Senate and at desk: House amendment to Senate bill.' }).label, 'House amendment pending in the Senate')
  // Only passed_both gets the qualifier.
  assert.equal(stageBadge('enacted', 'hr', { textVersion: 'Engrossed Amendment Senate', latestAction: 'x' }).label, 'Signed into law')
})

// QA 2026-11-30: FL SB 1134 (Chapter 2026-43) read "Introduced"; Florida
// bills whose latest action was "Chapter No. ...; Companion bill(s) passed"
// read "Passed one chamber".
check('normalizeStatus: Florida chapter and approval actions are enacted', () => {
  assert.equal(normalizeStatus('', 'Chapter No. 2026-43'), 'enacted')
  assert.equal(normalizeStatus('bill', 'Chapter No. 2026-43', 'Senate'), 'enacted')
  assert.equal(normalizeStatus('', 'Chapter No. 2026-18; Companion bill(s) passed, see CS/CS/HB 1159 (Ch. 2026-20)'), 'enacted')
  assert.equal(normalizeStatus('', 'Chapter # 2026-43'), 'enacted')
  assert.equal(normalizeStatus('', 'Ch. 2026-43'), 'enacted')
  assert.equal(normalizeStatus('', 'Ch. 2026-43, companion bill(s) passed'), 'enacted')
  assert.equal(normalizeStatus('', 'Approved by Governor'), 'enacted')
  assert.equal(normalizeStatus('', 'Approved by the Governor'), 'enacted')
  // Same miss in other states' formats (public sample, 2026-11-30).
  assert.equal(normalizeStatus('', 'Approved by Governor 05/06/2026'), 'enacted') // OK
  assert.equal(normalizeStatus('', "Becomes law without Governor's signature 04/28/2026"), 'enacted') // OK
  assert.equal(normalizeStatus('', 'Approved by the Governor - Chapter 223'), 'enacted') // MD
  assert.equal(normalizeStatus('', 'Chapter 294, Acts, Regular Session, 2026'), 'enacted') // WV
  assert.equal(normalizeStatus('', 'Enrolled Bill Signed'), 'passed_both') // MS: the officers, not the Governor
  // Unchanged.
  assert.equal(normalizeStatus('', 'Signed by the Governor'), 'enacted')
  assert.equal(normalizeStatus('', 'Became Public Law No: 119-55.'), 'enacted')
  assert.equal(normalizeStatus('', 'Chaptered by Secretary of State - Chapter 123, Statutes of 2026.'), 'enacted')
  // The companion's chapter number isn't this bill's.
  assert.notEqual(normalizeStatus('', 'Laid on Table, companion bill(s) passed, see CS/HB 1159 (Ch. 2026-20)'), 'enacted')
  assert.equal(normalizeStatus('', 'Referred to Community Affairs; Appropriations; Rules'), 'in_committee')
  assert.equal(normalizeStatus('', 'Amends chapter 163, F.S.; referred to Rules'), 'in_committee')
})
check('normalizeStatus: act and public-law numbers, "Governor Signed" are enacted', () => {
  for (const [state, text] of [
    ['AR', 'Notification that SB67 is now Act 147'], ['AR', 'Notification that HB1023 is now Act 12 '],
    ['IN', 'Public Law 157'], ['CO', 'Governor Signed'], ['PA', 'Act No. 66 of 2026'],
    ['HI', 'Act 256, 07/14/2026 (Gov. Msg. No. 1358).'], ['CT', 'Public Act 26-45'],
    ['IL', 'Public Act . . . . . . . . . 104-0123'], ['SC', 'Act No. 120'],
  ]) {
    assert.equal(normalizeStatus('', text, null, state), 'enacted', text)
    assert.equal(deriveStage({ storedStage: 'introduced', lastAction: text, originChamber: 'hb', state }), 'enacted', text)
  }
  for (const text of [
    'Laid on Table, companion bill(s) passed (Act 12)', 'Governor Vetoed', 'Governor signed veto message',
    'Governor signed with line item veto', 'Governor signed objections to the bill',
    'Enrolled and presented to Governor signed by the Speaker', 'Governor signed by the Speaker',
    'Referred to Committee on Public Law', 'Referred to Committee on Act 250 review', 'Act 250 review scheduled',
    'Students performed act 1 of the play', 'Amends Act 1949 P.L.30', 'Sent to the Governor',
    'Public Law Committee hearing',
  ]) assert.notEqual(normalizeStatus('', text), 'enacted', text)
})
// Review 2, #14: steps before the governor's desk read "Signed into law".
check('normalizeStatus: waiting for the governor is not enacted', () => {
  for (const [text, stage] of [
    ['Signed by the President of the Senate', 'passed_both'],
    ['Signed by President Pro Tempore', 'passed_both'],
    ['Signed by President and Speaker', 'passed_both'],
    ['Senate/ signed by President/ returned to House', 'passed_both'],
    ['(S) Signed by President', 'passed_both'],
    ['Signed by President; to Governor', 'passed_both'],
    ['Enacted and laid before the Governor', 'passed_both'],
    ['PASSED TO BE ENACTED, in concurrence.', 'passed_one'],
    ['Enacted in House', 'passed_one'],
    ['Failed to be enacted', 'failed'],
    ['Disapproved by the Governor', 'vetoed'],
  ]) assert.equal(normalizeStatus('', text), stage, text)
  // Bare, it is the U.S. President only on a federal bill.
  assert.equal(normalizeStatus('', 'Signed by President.', 'hr'), 'enacted')
  assert.equal(normalizeStatus('', 'Signed by President.', 'House', 'US'), 'enacted')
  assert.equal(normalizeStatus('', 'Signed by President', 'House', 'ID'), 'passed_both')
  assert.equal(deriveStage({ lastAction: 'Signed by President', state: 'ID' }), 'passed_both')
})
check('normalizeStatus: a real signing beside those steps is still enacted', () => {
  for (const text of [
    'Signed by the President of the Senate; signed by the Governor',
    'Passed to be enacted; Signed by the Governor, Chapter 12 of the Acts of 2026',
    'Enacted in House; became law without signature',
    'Signed by the President of the United States',
    'Enacted', 'Governor Approved by Governor', 'Line items disapproved by Governor; approved by Governor',
    'Became law without being approved by the Governor',
  ]) assert.equal(normalizeStatus('', text, null, text.includes('United') ? 'US' : 'MA'), 'enacted', text)
  assert.notEqual(normalizeStatus('', 'Line items disapproved by Governor'), 'vetoed')
})
// Review 2, #33: an amendment or a motion failing read "Failed".
check('normalizeStatus: an amendment or motion failing is not the bill failing', () => {
  for (const [text, stage] of [
    ['Amendment withdrawn', 'introduced'],
    ['House Amendment No. 3 failed', 'introduced'],
    ['Withdrawn from committee; referred to Finance', 'in_committee'],
    ['Withdrawn from Rules; Placed on Calendar, 2nd reading', 'introduced'],
    ['Committee substitute adopted; amendment failed', 'in_committee'],
    ['Amendment failed; passed House', 'passed_one'],
    ['Motion to table failed', 'introduced'],
    ['Motion to recommit failed', 'introduced'],
    ['Tabled, 3rd Reading', 'introduced'],
    ['Tabled for the Calendar, House', 'introduced'],
    ['Senate failed to concur in House amendments', 'introduced'],
  ]) assert.equal(normalizeStatus('', text), stage, text)
})
check('normalizeStatus: a bill failing is still failed', () => {
  for (const text of [
    'Failed to pass', 'Failed House', 'Bill failed', 'Defeated', 'Died in Committee', 'Tabled', 'Tabled in Committee',
    'Withdrawn', 'Withdrawn by sponsor', 'Withdrawn from further consideration', 'Withdrawn from consideration by committee',
    'Amendment withdrawn; bill failed to pass', 'Amendment adopted. Failed House', 'Amendment adopted, failed on third reading',
    'Failed to pass with House amendments', 'Third reading failed', 'Constitutional amendment failed', 'Motion to pass failed',
    'Do pass motion failed', 'Motion to override veto failed', 'Motion to table prevailed; bill tabled',
    'On motion to suspend the rules and pass the bill Failed by the Yeas and Nays: (2/3 required): 200 - 220.',
    'Withdrawn from Rules; Placed on Calendar; Died on Calendar', 'Withdrawn from Rules Committee, died in Senate',
    'Died in conference committee; House amendment pending',
  ]) assert.equal(normalizeStatus('', text), 'failed', text)
  assert.equal(normalizeStatus('Failed', ''), 'failed')
})
check('deriveStage: a stored "failed" gives way to LegiScan progress only', () => {
  const passed = [{ event: 1 }, { event: 2 }]
  assert.equal(deriveStage({ storedStage: 'failed', progress: passed, lastAction: 'Amendment withdrawn' }), 'passed_one')
  assert.equal(deriveStage({ storedStage: 'failed', progress: passed, lastAction: 'Died in Committee' }), 'failed')
  assert.equal(deriveStage({ storedStage: 'failed', progress: [...passed, { event: 6 }] }), 'failed')
  assert.equal(deriveStage({ storedStage: 'failed', lastAction: 'Indefinitely postponed' }), 'failed')
  assert.equal(deriveStage({ storedStage: 'failed', progress: [{ event: 1 }], lastAction: 'Sine die' }), 'failed')
})
// Review 2, #15: LegiScan's catalog rows never got a stage.
check('stageFromLegiScanStatus: the number and the action together', () => {
  for (const [status, lastAction, billType, stage] of [
    [4, 'Ch. SL 2026-12', 'h', 'enacted'],
    [4, 'Public Act 26-45', 'hb', 'enacted'],
    [4, 'Signed by the President of the Senate', 'sb', 'passed_both'],
    [4, 'Line item vetoed by Governor', 'hb', 'enacted'],
    [4, 'Adopted', 'hr', 'passed_one'],
    [4, 'Filed with Secretary of State', 'scr', 'passed_both'],
    [1, 'Signed by the Governor', 'hb', 'enacted'],
    [1, null, 'hb', 'introduced'],
    [1, 'Referred to Committee on Rules', 'hb', 'in_committee'],
    [2, 'Referred to Committee on Rules', 'hb', 'passed_one'],
    [2, 'Died in Committee', 'hb', 'failed'],
    [2, 'Amendment withdrawn', 'hb', 'passed_one'],
    [3, 'Sent to Governor', 'hb', 'passed_both'],
    [5, 'Pocket Veto by Governor', 'hb', 'vetoed'],
    [5, 'Veto overridden; became law', 'hb', 'enacted'],
    [6, 'Sine Die', 'hb', 'failed'],
    [6, 'Inexpedient to Legislate', 'hb', 'failed'],
    [null, 'Vetoed by Governor', 'hb', 'vetoed'],
    [0, '', 'hb', 'introduced'],
  ]) assert.equal(stageFromLegiScanStatus({ status, lastAction, billType, state: 'NC' }), stage, `${status} ${lastAction}`)
})
check('deriveStage + stageBadge: FL SB 1134 stored "introduced" reads "Signed into law"', () => {
  const stage = deriveStage({ storedStage: 'introduced', lastAction: 'Chapter No. 2026-43', originChamber: 'Senate' })
  assert.equal(stage, 'enacted')
  assert.equal(stageBadge(stage, 'Senate').label, 'Signed into law')
  assert.equal(deriveStage({ storedStage: 'passed_one', lastAction: 'Chapter No. 2026-18; Companion bill(s) passed, see CS/CS/HB 1159 (Ch. 2026-20)', originChamber: 'sb' }), 'enacted')
  assert.equal(deriveStage({ storedStage: 'passed_both', lastAction: 'Approved by Governor', originChamber: 'hb' }), 'enacted')
})
check('stageToWriteBack: only proven outcomes are written back', () => {
  assert.equal(stageToWriteBack('introduced', 'enacted'), 'enacted')
  assert.equal(stageToWriteBack('passed_one', 'enacted'), 'enacted')
  assert.equal(stageToWriteBack('passed_both', 'vetoed'), 'vetoed')
  assert.equal(stageToWriteBack('enacted', 'enacted'), null)
  assert.equal(stageToWriteBack('introduced', 'passed_both'), null)
  assert.equal(stageToWriteBack('in_committee', 'failed'), null)
  assert.equal(stageToWriteBack(null, 'enacted'), 'enacted')
})
check('introducedDateFallback: a chapter or signing date is not the introduced date', () => {
  assert.equal(introducedDateFallback('Chapter No. 2026-43', '2026-04-23'), '')
  assert.equal(introducedDateFallback('Approved by Governor', '2026-04-22'), '')
  assert.equal(introducedDateFallback('Signed by Officers and presented to Governor', '2026-03-20'), '')
  assert.equal(introducedDateFallback('Filed', '2026-01-05'), '2026-01-05')
  assert.equal(introducedDateFallback('Referred to Rules', '2026-01-12'), '2026-01-12')
  assert.equal(introducedDateFallback('Chapter No. 2026-43', ''), '')
})
check('deriveStage: never moves backward, outcomes win, loose "failed" only alone', () => {
  assert.equal(deriveStage({ storedStage: 'passed_one', lastAction: 'Referred to the Committee on Finance.', originChamber: 'hr' }), 'passed_one')
  assert.equal(deriveStage({ storedStage: 'passed_both', lastAction: 'Signed by the Governor', originChamber: 'sb' }), 'enacted')
  assert.equal(deriveStage({ progress: [{ event: 1 }, { event: 8 }], lastAction: 'Referred to committee' }), 'enacted')
  assert.equal(deriveStage({ storedStage: 'passed_one', lastAction: 'Motion to recommit failed', originChamber: 'hr' }), 'passed_one')
  assert.equal(deriveStage({ lastAction: 'Failed to pass' }), 'failed')
  assert.equal(deriveStage({}), 'introduced')
})
check('stageBadge: passed one chamber names the chamber', () => {
  assert.equal(stageBadge('passed_one', 'House').label, 'Passed House')
  assert.equal(stageBadge('passed_one', 's').label, 'Passed Senate')
  assert.equal(stageBadge('in_committee', 'hr').label, 'In committee')
})
// QA: feed cards said FLOOR VOTE for bills in the second chamber's committee.
check('stageLabels: dot 3 says which chamber passed it once one has', () => {
  assert.equal(stageLabels('passed_one', 'hr')[2], 'Passed House')
  assert.equal(stageLabels('passed_one', 'sb')[2], 'Passed Senate')
  assert.equal(stageLabels('passed_both', 'House')[3], 'Passed both')
  assert.equal(stageLabels('in_committee', 'hr')[2], 'Floor Vote')
  assert.equal(stageLabels('vetoed', 'hr')[4], 'Vetoed')
  // Passed in different versions (HR 2347).
  const hr2347 = { textVersion: 'Engrossed Amendment Senate', latestAction: 'Message on Senate action sent to the House.' }
  assert.equal(stageLabels('passed_both', 'hr', hr2347)[3], 'Passed both, versions differ')
  assert.equal(stageLabels('passed_both', 'hr', { textVersion: 'Enrolled Bill', latestAction: 'Presented to President.' })[3], 'Passed both')
  assert.equal(stageLabels('enacted', 'hr', hr2347)[3], 'Passed both')
})
check('stageDisplayLabel: the qualifier, else the surface\'s own label', () => {
  const labels = { passed_both: 'Passed both chambers', enacted: 'Signed into law' }
  const hr2347 = { text_version: 'Engrossed Amendment Senate', latest_action: 'Message on Senate action sent to the House.' }
  assert.equal(stageDisplayLabel('passed_both', hr2347, labels), 'Senate amendment pending in the House')
  assert.equal(stageDisplayLabel('passed_both', null, labels), 'Passed both chambers')
  assert.equal(stageDisplayLabel('enacted', hr2347, labels), 'Signed into law')
  assert.equal(stageDisplayLabel('passed_both', hr2347), 'Senate amendment pending in the House')
  assert.equal(stageDisplayLabel('passed_both', null), null)
})
// QA: a Connecticut bill showed "Signed 2026-05-04" above "Signed by the
// Governor · 2026-05-07".
check('alignOutcomeDates: the signed dot takes the signing action\'s date', () => {
  const progress = [{ date: '2026-02-10', event: 1 }, { date: '2026-05-04', event: 8 }]
  const history = [{ date: '2026-02-10', action: 'Referred to Joint Committee on Public Health' }, { date: '2026-05-07', action: 'Signed by the Governor' }]
  assert.deepEqual(alignOutcomeDates(progress, history).map(p => p.date), ['2026-02-10', '2026-05-07'])
  assert.deepEqual(alignOutcomeDates(progress, []).map(p => p.date), ['2026-02-10', '2026-05-04'])
  // Same rule as the stage: Florida's chapter action counts as the signing.
  const fl = [{ date: '2026-01-05', action: 'Filed' }, { date: '2026-04-22', action: 'Approved by Governor' }, { date: '2026-04-23', action: 'Chapter No. 2026-43' }]
  assert.deepEqual(alignOutcomeDates(progress, fl).map(p => p.date), ['2026-02-10', '2026-04-23'])
  assert.deepEqual(alignOutcomeDates(progress, [{ date: '2026-03-01', action: 'Public Act 26-45' }]).map(p => p.date), ['2026-02-10', '2026-05-04'])
  assert.deepEqual(alignOutcomeDates(progress, [{ date: '2026-03-02', action: 'Public Act No. 26-45' }]).map(p => p.date), ['2026-02-10', '2026-03-02'])
})


// QA: HR 2347 had passed both chambers and still read "If it passes".
check('outcomeLabels: wording follows the stage', () => {
  assert.deepEqual(outcomeLabels('passed_both'), { passes: 'If it becomes law', fails: "If it's vetoed or stalls" })
  // Passed in different versions: the next step is the chambers agreeing,
  // not a signature (HR 2347).
  const amended = outcomeLabels('passed_both', { textVersion: 'Engrossed Amendment Senate', latestAction: 'Message on Senate action sent to the House.' })
  assert.deepEqual(amended, { passes: 'If both chambers agree and it becomes law', fails: "If the chambers don't agree" })
  assert.deepEqual(outcomeLabels('passed_both', { textVersion: 'Enrolled Bill', latestAction: 'Presented to President.' }), { passes: 'If it becomes law', fails: "If it's vetoed or stalls" })
  assert.deepEqual(outcomeLabels('in_committee'), { passes: 'If it passes', fails: 'If it fails' })
  assert.equal(outcomeLabels('enacted').fails, 'What it replaced')
  assert.equal(outcomeLabels('vetoed').passes, 'If it had passed')
})
// PR #156 review: a search hit's stage (guessed from "Public Act 26-45")
// must not be what /api/personalize sees once the detail payload says enacted.
check('billWithDetailStage: the detail payload\'s stage wins', () => {
  const hit = { type: 'hb', number: 5323, state: 'CT', isStateBill: true, statusStage: 'introduced', latestAction: 'Public Act 26-45' }
  const posted = billWithDetailStage(hit, { statusStage: 'enacted' })
  assert.equal(posted.statusStage, 'enacted')
  assert.equal(posted.latestAction, 'Public Act 26-45')
  assert.equal(hit.statusStage, 'introduced', 'the original object is not mutated')
  assert.equal(outcomeLabels(posted.statusStage).passes, outcomeLabels('enacted').passes)
  // Nothing to change: the same object back (safe inside setBill).
  assert.equal(billWithDetailStage(posted, { statusStage: 'enacted' }), posted)
  assert.equal(billWithDetailStage(hit, null), hit)
  assert.equal(billWithDetailStage(hit, { statusStage: '' }), hit)
  assert.equal(billWithDetailStage(hit, { statusStage: 'bogus' }), hit)
  assert.equal(billWithDetailStage(null, { statusStage: 'enacted' }), null)
  // A bill with no stage at all gets the detail's.
  assert.equal(billWithDetailStage({ type: 'hb', number: 1 }, { statusStage: 'passed_both' }).statusStage, 'passed_both')
})
// QA: on /about the About link had no active state.
check('isCurrentLink: desktop nav marks the current page', () => {
  assert.equal(isCurrentLink('/about', '/about'), true)
  assert.equal(isCurrentLink('/about', '/about/'), true)
  assert.equal(isCurrentLink('/classroom', '/classroom/abc123'), true)
  assert.equal(isCurrentLink('/topics', '/topics/housing'), true)
  assert.equal(isCurrentLink('/search', '/search'), true)
  assert.equal(isCurrentLink('/ask', '/ask'), true)
  assert.equal(isCurrentLink('/search', '/ask'), false)
  assert.equal(isCurrentLink('/ask', '/search'), false)
  assert.equal(isCurrentLink('/about', '/'), false)
})

// Federal progress dots get their dates from Congress.gov actions (QA, HR 2347:
// mobile showed "PASSED BOTH" with no date). Congress.gov lists newest first.
check('federal progress: dates from the actions list', () => {
  const hr2347 = [
    { actionDate: '2026-11-19', text: 'Passed/agreed to in Senate: Passed Senate with an amendment by Unanimous Consent.', type: 'Floor', actionCode: '17000', sourceSystem: { name: 'Library of Congress' } },
    { actionDate: '2026-11-19', text: 'Passed Senate with an amendment by Unanimous Consent.', type: 'Floor', sourceSystem: { name: 'Senate' } },
    { actionDate: '2026-05-01', text: 'Received in the Senate and Read twice and referred to the Committee on Environment and Public Works.', type: 'IntroReferral', sourceSystem: { name: 'Senate' } },
    { actionDate: '2026-04-27', text: 'On passage Passed by recorded vote: 251 - 170 (Roll no. 112).', type: 'Floor', actionCode: 'H38310', sourceSystem: { name: 'House floor actions' } },
    { actionDate: '2026-04-27', text: 'Passed/agreed to in House: On passage Passed by recorded vote: 251 - 170 (Roll no. 112).', type: 'Floor', actionCode: '8000', sourceSystem: { name: 'Library of Congress' } },
    { actionDate: '2026-03-25', text: 'Referred to the House Committee on Transportation and Infrastructure.', type: 'IntroReferral', actionCode: 'H11100', sourceSystem: { name: 'House floor actions' } },
    { actionDate: '2026-03-25', text: 'Introduced in House', type: 'IntroReferral', actionCode: 'Intro-H', sourceSystem: { name: 'Library of Congress' } },
  ]
  assert.deepEqual(deriveFederalProgress(hr2347), [
    { date: '2026-03-25', event: 1 },
    { date: '2026-03-25', event: 9 },
    { date: '2026-04-27', event: 2 },
    { date: '2026-11-19', event: 3 },
  ])
})

check('federal progress: one chamber, law, veto, empty', () => {
  assert.deepEqual(deriveFederalProgress([]), [])
  assert.deepEqual(deriveFederalProgress(null), [])
  const oneChamber = deriveFederalProgress([
    { actionDate: '2026-06-02', text: 'Passed/agreed to in Senate: Passed Senate without amendment by Voice Vote.', actionCode: '17000' },
    { actionDate: '2026-02-10', text: 'Read twice and referred to the Committee on Finance.', sourceSystem: { name: 'Senate' } },
    { actionDate: '2026-02-10', text: 'Introduced in Senate', actionCode: 'Intro-S' },
  ])
  assert.deepEqual(oneChamber.map(p => p.event), [1, 9, 2])
  assert.equal(oneChamber[2].date, '2026-06-02')
  const law = deriveFederalProgress([
    { actionDate: '2026-08-01', text: 'Became Public Law No: 119-55.', type: 'BecameLaw' },
    { actionDate: '2026-07-20', text: 'Resolving differences -- House actions: On motion that the House agree to the Senate amendment Agreed to by voice vote.', sourceSystem: { name: 'House floor actions' } },
    { actionDate: '2026-07-01', text: 'Passed/agreed to in Senate: Passed Senate with an amendment by Yea-Nay Vote. 60 - 38.', actionCode: '17000' },
    { actionDate: '2026-04-01', text: 'Passed/agreed to in House: On motion to suspend the rules and pass the bill Agreed to by voice vote.', actionCode: '8000' },
    { actionDate: '2026-01-05', text: 'Introduced in House', actionCode: 'Intro-H' },
  ])
  assert.deepEqual(law, [
    { date: '2026-01-05', event: 1 },
    { date: '2026-04-01', event: 2 },
    { date: '2026-07-20', event: 3 },
    { date: '2026-08-01', event: 8 },
  ])
  const failedVote = deriveFederalProgress([
    { actionDate: '2026-04-01', text: 'On passage Failed by recorded vote: 200 - 220.', sourceSystem: { name: 'House floor actions' } },
    { actionDate: '2026-01-05', text: 'Introduced in House', actionCode: 'Intro-H' },
  ])
  assert.deepEqual(failedVote.map(p => p.event), [1])
})

console.log(`\n${passed} action-date checks passed`)
