#!/usr/bin/env node
import assert from 'node:assert/strict'
import {
  currentFederalCongress,
  previousCongressToSync,
  congressFromLegiscanUrl,
  federalBillCongress,
} from '../api/federalCongress.js'

// Local-time dates, matching how the helpers read the clock.
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h)

// LegiScan search-hit url → the bill's Congress
const url = year => `https://legiscan.com/US/bill/HB11491/${year}`
assert.equal(congressFromLegiscanUrl(url(2025), 120), 119)
assert.equal(congressFromLegiscanUrl(url(2026), 120), 119)
assert.equal(congressFromLegiscanUrl(url(2027), 119), 120)
assert.equal(congressFromLegiscanUrl(`${url(2025)}?x=1`, 120), 119)
for (const bad of ['', undefined, 'not a url', 'https://legiscan.com/US/bill/HB2025', url('abcd'), url('0001')]) {
  assert.equal(congressFromLegiscanUrl(bad, 120), 120, `fallback for ${bad}`)
}

// Bill detail: LegiScan session, then route param, then today's Congress
const bill = { session: { session_id: 2199, year_start: 2025, year_end: 2026 } }
assert.equal(federalBillCongress(bill, '120', 121), 119)
assert.equal(federalBillCongress({}, '119', 120), 119)
assert.equal(federalBillCongress({ session: {} }, '119', 120), 119)
for (const bad of ['0', '-1', 'abc', '119abc', '', undefined]) {
  assert.equal(federalBillCongress({}, bad, 120), 120, `fallback for ${bad}`)
}

// Turnover and the 60-day window
assert.equal(currentFederalCongress(at(2027, 1, 2)), 119)
assert.equal(previousCongressToSync(at(2027, 1, 2)), null)
for (const day of [at(2027, 1, 3, 0), at(2027, 2, 1), at(2027, 3, 3, 23)]) {
  assert.equal(currentFederalCongress(day), 120)
  assert.equal(previousCongressToSync(day), 119)
}
assert.equal(previousCongressToSync(at(2027, 3, 4, 0)), null)
assert.equal(previousCongressToSync(at(2027, 6, 1)), null)
assert.equal(previousCongressToSync(at(2028, 1, 10)), null)

console.log('✓ federal Congress turnover tests passed')
