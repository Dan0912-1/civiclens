#!/usr/bin/env node
// State bill numbers restart each session, so a state + type + number lookup
// can return another session's bill. These rules decide which row's text an
// explanation is written from (api/stateBills.js).
import assert from 'node:assert/strict'
import { pickRequestedStateBillRow, resolveStateBillRow, billIdentityKey } from '../api/stateBills.js'

const va2026 = { id: 'a', session: '2026 Regular Session', legiscan_bill_id: 111, latest_action_date: '2026-03-01' }
const va2027 = { id: 'b', session: '2027', legiscan_bill_id: 222, latest_action_date: '2027-01-10' }
const noId = { id: 'c', session: '2025', legiscan_bill_id: null, latest_action_date: '2025-02-01' }
const both = [va2027, va2026]
const pick = (rows, want) => pickRequestedStateBillRow(rows, want)?.id ?? null

// 1. LegiScan id, number or string, ahead of the session.
assert.equal(pick(both, { legiscanBillId: 111 }), 'a')
assert.equal(pick(both, { legiscanBillId: '222' }), 'b')
assert.equal(pick(both, { legiscanBillId: 111, sessionSlug: '2027' }), 'a')
// 2. Session, raw or slug.
assert.equal(pick(both, { sessionSlug: '2026-regular-session' }), 'a')
assert.equal(pick(both, { sessionSlug: '2026 Regular Session' }), 'a')
assert.equal(pick([...both, noId], { legiscanBillId: 999, sessionSlug: '2025' }), 'c')
// 3. The only row, even when its session is spelled differently.
assert.equal(pick([va2027], {}), 'b')
assert.equal(pick([va2027], { sessionSlug: '2027-regular-session' }), 'b')
assert.equal(pick([noId], { legiscanBillId: 999 }), 'c')
// ...but not when the two sessions name different years.
assert.equal(pick([noId], { sessionSlug: '2025-2026' }), 'c')
assert.equal(pick([noId], { sessionSlug: '2027' }), null)
assert.equal(pick([va2027], { sessionSlug: '2026-regular-session' }), null)
// Can't tell: no row, never a guess.
assert.equal(pick(both, {}), null)
assert.equal(pick(both, { sessionSlug: '2024' }), null)
assert.equal(pick([...both, noId], { legiscanBillId: 999 }), null)
assert.equal(pick([], { legiscanBillId: 111 }), null)
assert.equal(pick(null), null)
// A row with a different LegiScan id is a different bill.
assert.equal(pick([va2026], { legiscanBillId: 999 }), null)
assert.equal(pick([va2026], { legiscanBillId: 999, sessionSlug: '2026-regular-session' }), null)

// resolveStateBillRow: strict uses the rule above, the default keeps the
// most-recent fallback the page, redirect and bot renderer rely on.
const selects = []
const fakeDb = rows => {
  const q = { select: c => { selects.push(c); return q }, eq: () => q, limit: async () => ({ data: rows, error: null }) }
  return { from: () => q }
}
const ids = { state: 'va', type: 'SB', number: '811' }
assert.equal((await resolveStateBillRow(fakeDb(both), { ...ids, sessionSlug: '' })).id, 'b')
assert.equal((await resolveStateBillRow(fakeDb(both), { ...ids, sessionSlug: '2024' })).id, 'b')
assert.equal((await resolveStateBillRow(fakeDb(both), { ...ids, sessionSlug: '2026-regular-session' })).id, 'a')
assert.ok(selects.every(c => !c.includes('full_text')), 'page lookups must not pull bill text')
assert.equal(await resolveStateBillRow(fakeDb(both), { ...ids, sessionSlug: '', strict: true }), null)
assert.equal((await resolveStateBillRow(fakeDb(both), { ...ids, legiscanBillId: 111, strict: true, extraColumns: 'full_text' })).id, 'a')
assert.match(selects.at(-1), /, full_text$/)

// Identity: unchanged for LegiScan-backed and federal bills.
assert.equal(billIdentityKey({ type: 'hb', number: 5001, congress: 0, state: 'CT', isStateBill: true, legiscan_bill_id: 42 }), 'ls-42')
assert.equal(billIdentityKey({ type: 'HR', number: 1, congress: 119, state: 'US', isStateBill: false }), 'HR1-119')
assert.equal(billIdentityKey({ type: 'hr', number: 1, congress: 119 }), 'hr1-119')
// State bills without an id: state and session are part of it.
const hb = { type: 'hb', number: 5001, congress: 0, state: 'CT', session: '2026 Regular Session', isStateBill: true }
assert.equal(billIdentityKey(hb), 'CT-2026-regular-session-hb5001-0')
assert.equal(billIdentityKey({ ...hb, session: '2026-regular-session' }), billIdentityKey(hb))
assert.equal(billIdentityKey({ ...hb, session: undefined }), 'CT-any-hb5001-0')
assert.equal(new Set([hb, { ...hb, state: 'MI' }, { ...hb, session: '2027' }].map(billIdentityKey)).size, 3)

console.log('✓ state bill row and identity tests passed')
