#!/usr/bin/env node
// Bill ids: a state bill without a LegiScan id is one bill in one state and
// session, and rows saved under the older, shared id are still recognised.
import assert from 'node:assert/strict'
import {
  makeBillId, legacyBillId, isSavedBill, savedBillIds, batchEntry, withLegacyBillIds,
  billInteractions, isPopularBill,
} from '../src/lib/billId.js'
import { ordinal } from '../src/lib/ordinal.js'
import { billIdentityKey } from '../api/stateBills.js'

const ct = { type: 'hb', number: 5001, congress: 0, state: 'CT', session: '2026 Regular Session', isStateBill: true, legiscan_bill_id: null }
const va = { ...ct, state: 'VA', session: '2027' }
const ct27 = { ...ct, session: '2027' }
const hr1 = { type: 'HR', number: 1, congress: 119, state: 'US', isStateBill: false }

// Unchanged: federal bills and anything with a LegiScan id.
assert.equal(makeBillId(hr1), 'hr1-119')
assert.equal(makeBillId({ bill_type: 'hr', bill_number: 1, session: '119', jurisdiction: 'US' }), 'hr1-119')
assert.equal(makeBillId({ type: 'hr', number: 1, congress: 119, jurisdiction: 'Federal' }), 'hr1-119')
assert.equal(makeBillId({ ...hr1, congress: '119', state: 'CT' }), 'hr1-119')
assert.equal(makeBillId({ ...ct, legiscan_bill_id: 42 }), 'ls-42')
assert.equal(makeBillId({ ...hr1, legiscan_bill_id: 42 }), 'ls-42')
assert.equal(makeBillId(null), '')

// Without a state there is nothing better than the old id.
assert.equal(makeBillId({ type: 'hb', number: 5001, congress: 0 }), 'hb5001-0')

// State bills: unique per state and session, and the same from every shape.
assert.equal(makeBillId(ct), 'ct-2026-regular-session-hb5001-0')
assert.equal(new Set([ct, va, ct27].map(makeBillId)).size, 3)
assert.deepEqual([ct, va, ct27].map(legacyBillId), ['hb5001-0', 'hb5001-0', 'hb5001-0'])
assert.equal(makeBillId({ bill_type: 'HB', bill_number: 5001, jurisdiction: 'CT', session: '2026-regular-session' }), makeBillId(ct))
assert.equal(makeBillId({ type: 'hb', number: '5001', congress: '0', state: 'ct', session: '2026-regular-session' }), makeBillId(ct))
for (const b of [ct, va, ct27, { ...ct, session: null }]) assert.equal(makeBillId(b), billIdentityKey(b).toLowerCase())
// Server and bookmark code read "<type><number>-<congress>" as a federal id.
assert.doesNotMatch(makeBillId(va), /^([a-z]+)(\d+)-(\d+)$/i)
assert.ok(makeBillId(ct).length <= 80)

// Saved rows. Bookmarks keep the bill under bill_data.bill, assignments in bill_data.
const oldBookmark = { bill_id: 'hb5001-0', bill_data: { bill: ct, analysis: {} } }
const oldAssignment = { bill_id: 'hb5001-0', bill_data: { type: 'hb', number: 5001, jurisdiction: 'CT' } }
const bareRow = { bill_id: 'HB5001-0', bill_data: {} }
assert.ok(isSavedBill(oldBookmark, ct))
assert.ok(!isSavedBill(oldBookmark, va))
assert.ok(!isSavedBill(oldBookmark, ct27))
assert.ok(isSavedBill(oldAssignment, ct) && isSavedBill(oldAssignment, ct27))
assert.ok(!isSavedBill(oldAssignment, va))
assert.ok(isSavedBill(bareRow, ct) && isSavedBill(bareRow, va))
assert.ok(!isSavedBill(oldBookmark, { ...ct, number: 5002 }))
assert.ok(!isSavedBill(oldBookmark, { ...ct, legiscan_bill_id: 42 }))
assert.ok(isSavedBill({ bill_id: 'HR1-119' }, hr1))
// Saved by an old build and by a new one: removing has to clear both.
const newBookmark = { bill_id: makeBillId(ct), bill_data: { bill: ct } }
assert.deepEqual(savedBillIds([oldBookmark, newBookmark, { bill_id: makeBillId(va) }], ct), ['hb5001-0', makeBillId(ct)])

// Batch responses: an old build looks under the legacy id, and never finds
// another state's summary there.
const byId = { [makeBillId(ct)]: 'CT', 'hr1-119': 'HR1' }
assert.deepEqual(withLegacyBillIds(byId, [ct, hr1]), { ...byId, 'hb5001-0': 'CT' })
const both = { [makeBillId(ct)]: 'CT', [makeBillId(va)]: 'VA' }
assert.deepEqual(withLegacyBillIds(both, [ct, va]), both)
assert.equal(batchEntry(both, va, [ct, va]), 'VA')
// A new build against a server that still answers with legacy ids.
assert.equal(batchEntry({ 'hb5001-0': 'CT' }, ct, [ct, hr1]), 'CT')
assert.equal(batchEntry({ 'hb5001-0': '?' }, ct, [ct, va]), undefined)

// Feed ranking finds "already seen" and "popular" under the ids the client
// records, plus the older forms.
const ls = { ...ct, legiscan_bill_id: 42 }
const fed = { ...hr1, legiscan_bill_id: 7 }
const seen = new Map([['ls-42', ['card']], ['hb5001-0', ['old page']], ['hr1-119', ['old fed page']], [makeBillId(va), ['va']]])
assert.deepEqual(billInteractions(seen, ls), ['card', 'old page'])
assert.deepEqual(billInteractions(seen, fed), ['old fed page'])
assert.deepEqual(billInteractions(seen, va), ['va', 'old page'])
assert.deepEqual(billInteractions(seen, { ...ls, number: 9, legiscan_bill_id: 9 }), [])
assert.ok(isPopularBill(new Set(['ls-42']), ls))
assert.ok(isPopularBill(new Set(['hr1-119']), hr1) && isPopularBill(new Set(['hr1-119']), fed))
assert.ok(isPopularBill(new Set([makeBillId(ct)]), ct))
assert.ok(!isPopularBill(new Set(['hb5001-0']), ct) && !isPopularBill(new Set(['hb5001-0']), ls))
assert.ok(!isPopularBill(new Set([42]), ls))

assert.deepEqual([1, 2, 3, 11, 12, 13, 112, 119, 121, '122', 123].map(ordinal),
  ['1st', '2nd', '3rd', '11th', '12th', '13th', '112th', '119th', '121st', '122nd', '123rd'])

console.log('bill ids: ok')
