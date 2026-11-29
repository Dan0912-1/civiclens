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
import { deriveStage, stageBadge, alignOutcomeDates } from '../api/billStatus.js'
import { stageLabels, outcomeLabels, billWithDetailStage } from '../src/lib/billStage.js'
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
  assert.deepEqual(stageBadge('passed_both', 'hr'), { label: 'Passed both chambers', kind: 'passed' })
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
})
// QA: a Connecticut bill showed "Signed 2026-05-04" above "Signed by the
// Governor · 2026-05-07".
check('alignOutcomeDates: the signed dot takes the signing action\'s date', () => {
  const progress = [{ date: '2026-02-10', event: 1 }, { date: '2026-05-04', event: 8 }]
  const history = [{ date: '2026-02-10', action: 'Referred to Joint Committee on Public Health' }, { date: '2026-05-07', action: 'Signed by the Governor' }]
  assert.deepEqual(alignOutcomeDates(progress, history).map(p => p.date), ['2026-02-10', '2026-05-07'])
  assert.deepEqual(alignOutcomeDates(progress, []).map(p => p.date), ['2026-02-10', '2026-05-04'])
})


// QA: HR 2347 had passed both chambers and still read "If it passes".
check('outcomeLabels: wording follows the stage', () => {
  assert.deepEqual(outcomeLabels('passed_both'), { passes: 'If it becomes law', fails: "If it's vetoed or stalls" })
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
  assert.equal(isCurrentLink('/search', '/search', '?q=tax'), true)
  assert.equal(isCurrentLink('/search', '/search', '?ask=1'), false)
  assert.equal(isCurrentLink('/search?ask=1', '/search', '?ask=1'), true)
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
