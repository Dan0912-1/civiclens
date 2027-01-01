#!/usr/bin/env node
import assert from 'node:assert/strict'
import {
  parseBillNumberQuery, exactBillMatches, attachStateSessions,
  narrowSearchHits, searchHasMore, storedBillTypes, billRowToSearchCard,
} from '../api/billSearch.js'
import { searchLocalBills } from '../api/billBrowse.js'
import { billHref } from '../src/lib/billUrl.js'
import { makeBillId } from '../src/lib/billId.js'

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

// The exact bill survives companion dedupe, which keeps the first of two
// bills with near-identical titles; keyword searches are still deduped.
const companions = [{ type: 's', number: 9, title: 'Same Act' }, { type: 'hr', number: 1, title: 'Same Act' }]
const keepFirst = (bills) => bills.slice(0, 1)
assert.deepEqual(narrowSearchHits(companions, parseBillNumberQuery('HR 1', 'US'), keepFirst), [companions[1]])
assert.deepEqual(narrowSearchHits(companions, null, keepFirst), [companions[0]])

// LegiScan search pages hold 50 hits.
assert.equal(searchHasMore(1, 35), false)
assert.equal(searchHasMore(1, 50), false)
assert.equal(searchHasMore(1, 51), true)
assert.equal(searchHasMore(2, 100), false)
assert.equal(searchHasMore(1, '120'), true)
assert.equal(searchHasMore(1, undefined), false)
assert.equal(searchHasMore(20, 5000), false, 'page 20 is the last one the endpoint serves')

assert.deepEqual(storedBillTypes('sb', 'NY'), ['sb', 's'])
assert.deepEqual(storedBillTypes('hb', 'MA'), ['hb', 'h'])
assert.deepEqual(storedBillTypes('hjr', 'CT'), ['hjr'])
assert.deepEqual(storedBillTypes('s', 'US'), ['s'])

// A bills row becomes the same card a LegiScan hit does.
const ctRow = {
  jurisdiction: 'CT', session: '2026', bill_type: 'hb', bill_number: 5323, title: 'An Act Concerning Tests',
  legiscan_bill_id: 1987654, latest_action: 'Signed by the Governor', latest_action_date: '2026-06-04', status_stage: 'enacted',
}
const ctCard = billRowToSearchCard(ctRow, 'HB 5323')
assert.equal(billHref(ctCard), '/states/ct/2026/hb/5323')
assert.equal(makeBillId(ctCard), 'ls-1987654')
assert.equal(ctCard.isStateBill, true)
assert.equal(ctCard.congress, 0)
assert.equal(ctCard.originChamber, 'House')
assert.equal(ctCard.statusStage, 'enacted')
assert.equal(ctCard.searchTerm, 'HB 5323')
assert.equal(billRowToSearchCard({ ...ctRow, bill_type: 'sb' }).originChamber, 'Senate')
// Every field the LegiScan transforms in server.js produce.
for (const k of ['congress', 'type', 'number', 'title', 'originChamber', 'latestAction', 'latestActionDate', 'url',
  'updateDate', 'searchTerm', 'legiscan_bill_id', 'state', 'isStateBill', 'statusStage']) assert.ok(k in ctCard, k)

// Federal: the row's own Congress, not today's.
const hr1 = { jurisdiction: 'US', session: '118', congress_bill_id: '118-hr-1', bill_type: 'hr', bill_number: 1, title: 'Old H.R. 1' }
const hr1Card = billRowToSearchCard(hr1)
assert.equal(hr1Card.congress, 118)
assert.equal(billHref(hr1Card), '/bill/118/hr/1')
assert.equal(makeBillId(hr1Card), 'hr1-118')
assert.equal(hr1Card.latestAction, 'No recent action')
assert.ok(!('isStateBill' in hr1Card))
assert.equal(billRowToSearchCard({ ...hr1, congress_bill_id: null }).congress, 118)

// Rows that can't be linked are dropped, never guessed.
assert.equal(billRowToSearchCard({ ...hr1, congress_bill_id: null, session: null }), null)
assert.equal(billRowToSearchCard({ ...ctRow, session: null, legiscan_bill_id: null }), null)
assert.equal(billHref(billRowToSearchCard({ ...ctRow, session: null })), '/bill/0/hb/5323?legiscan_id=1987654')

// searchLocalBills, against a stand-in for the Supabase query builder.
function fakeDb(result) {
  const calls = []
  const query = new Proxy({}, {
    get: (_, name) => name === 'then'
      ? (resolve) => resolve(result)
      : (...args) => { calls.push([name, ...args]); return query },
  })
  return { calls, from: query.from }
}
const called = (db, name) => db.calls.filter(([n]) => n === name).map(([, ...args]) => args)

let db = fakeDb({ data: [ctRow, { ...ctRow, session: '2024', legiscan_bill_id: null }], error: null })
const sessions = await searchLocalBills(db, { level: 'CT', q: 'HB 5323', billNumber: parseBillNumberQuery('HB 5323', 'CT') })
assert.deepEqual(sessions.map((b) => billHref(b)), ['/states/ct/2026/hb/5323', '/states/ct/2024/hb/5323'])
assert.deepEqual(called(db, 'in'), [['bill_type', ['hb', 'h']]])
assert.deepEqual(called(db, 'eq'), [['jurisdiction', 'CT'], ['bill_number', 5323]], 'not limited to feed_eligible')
assert.deepEqual(called(db, 'order')[0], ['latest_action_date', { ascending: false, nullsFirst: false }])

db = fakeDb({ data: [ctRow], error: null })
assert.equal((await searchLocalBills(db, { level: 'CT', q: 'school, housing' })).length, 1)
assert.deepEqual(called(db, 'or'), [
  ['title.ilike."%school%",description.ilike."%school%"'],
  ['title.ilike."%housing%",description.ilike."%housing%"'],
])
// Nothing left to filter on must not list the whole table.
assert.deepEqual(await searchLocalBills(fakeDb({ data: [ctRow], error: null }), { level: 'CT', q: '住宅' }), [])
await assert.rejects(searchLocalBills(fakeDb({ data: null, error: { message: 'down' } }), { level: 'CT', q: 'housing' }), /down/)
await assert.rejects(searchLocalBills(null, { level: 'CT', q: 'housing' }))

console.log('✓ exact bill-number search identity tests passed')
