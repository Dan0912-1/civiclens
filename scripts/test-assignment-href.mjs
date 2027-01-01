#!/usr/bin/env node
// Every stored shape of a classroom assignment's bill_data must open a bill.
import assert from 'node:assert/strict'
import { assignmentHref, assignmentBill } from '../src/lib/billUrl.js'

const cases = [
  ['federal, AssignBillModal', { type: 'hr', number: 1, congress: 119, jurisdiction: 'Federal', legiscan_bill_id: 5 }, '/bill/119/hr/1?legiscan_id=5'],
  ['federal, no LegiScan id', { type: 'HR', number: 1, congress: 119, jurisdiction: 'Federal' }, '/bill/119/hr/1'],
  ['state, AssignBillModal', { type: 'sb', number: 89, congress: 0, jurisdiction: 'CT', legiscan_bill_id: 7 }, '/bill/0/sb/89?legiscan_id=7'],
  ['state, no LegiScan id', { type: 'sb', number: 89, congress: 0, state: 'CT', session: '2026', isStateBill: true, legiscan_bill_id: null }, '/states/ct/2026/sb/89'],
  ['bill_type / bill_number keys', { bill_type: 'sb', bill_number: 89, jurisdiction: 'CT', session: '2026' }, '/states/ct/2026/sb/89'],
  // 'Federal' is not a state.
  ['Federal with no congress', { type: 'hr', number: 1, jurisdiction: 'Federal', session: '2026' }, null],
  ['state, no id or session', { type: 'sb', number: 89, congress: 0, state: 'CT' }, null],
  ['empty', {}, null],
  ['missing', undefined, null],
]
for (const [name, data, expected] of cases) assert.equal(assignmentHref(data), expected, name)

// Old state assignments only name the state in `jurisdiction`.
assert.deepEqual(
  assignmentBill({ type: 'sb', number: 89, congress: 0, jurisdiction: 'CT', analysis: { headline: 'x' } }),
  { type: 'sb', number: 89, congress: 0, jurisdiction: 'CT', state: 'CT', isStateBill: true },
)
// 'Federal' is not a state, and a federal bill is left as stored.
const federal = { type: 'hr', number: 1, congress: 119, jurisdiction: 'Federal' }
assert.deepEqual(assignmentBill(federal), federal)
assert.deepEqual(assignmentBill({ ...federal, state: 'US' }), { ...federal, state: 'US' })
assert.deepEqual(assignmentBill(undefined), {})
console.log(`assignment-href: ${cases.length + 4} passed`)
