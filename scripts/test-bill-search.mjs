#!/usr/bin/env node
import assert from 'node:assert/strict'
import { parseBillNumberQuery, exactBillMatches, attachStateSessions } from '../api/billSearch.js'
import { billHref } from '../src/lib/billUrl.js'

const federal = parseBillNumberQuery('S. 5225', 'US')
assert.deepEqual(
  { type: federal.type, number: federal.number },
  { type: 's', number: 5225 }
)
assert.deepEqual(
  exactBillMatches([
    { type: 'hr', number: 5225 },
    { type: 's', number: 5225 },
    { type: 's', number: 225 },
  ], federal),
  [{ type: 's', number: 5225 }]
)

const state = parseBillNumberQuery('S 5225', 'CT')
assert.equal(state.type, 'sb')
assert.deepEqual(
  exactBillMatches([{ type: 'hb', number: 5225 }], state),
  [],
  'a missing state senate bill must not be substituted with a house bill'
)

assert.equal(parseBillNumberQuery('student loans', 'US'), null)
// State search hits link to the canonical page, not the redirecting
// /bill/0/hb/5323?legiscan_id= URL (QA batch 7).
const hit = { type: 'hb', number: 5323, state: 'CT', isStateBill: true, legiscan_bill_id: 1987654, congress: 0 }
assert.equal(billHref(hit), '/bill/0/hb/5323?legiscan_id=1987654')
const [linked, unstored, mismatched, federalHit] = attachStateSessions([
  hit,
  { ...hit, number: 5557, legiscan_bill_id: 1987000 },
  { ...hit, number: 5518, legiscan_bill_id: 1987111 },
  { type: 'hr', number: 5323, state: 'US', legiscan_bill_id: 1987654, congress: 119 },
], [
  { legiscan_bill_id: 1987654, jurisdiction: 'CT', bill_type: 'hb', bill_number: 5323, session: '2026' },
  // Same id stored against a different bill: not trusted.
  { legiscan_bill_id: 1987111, jurisdiction: 'CT', bill_type: 'sb', bill_number: 5518, session: '2026' },
])
assert.equal(billHref(linked), '/states/ct/2026/hb/5323')
assert.equal(billHref(unstored), '/bill/0/hb/5557?legiscan_id=1987000')
assert.equal(billHref(mismatched), '/bill/0/hb/5518?legiscan_id=1987111')
assert.equal(billHref(federalHit), '/bill/119/hr/5323?legiscan_id=1987654')
assert.deepEqual(attachStateSessions([hit], null), [hit])

console.log('✓ exact bill-number search identity tests passed')
