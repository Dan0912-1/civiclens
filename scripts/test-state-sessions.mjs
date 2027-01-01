#!/usr/bin/env node
// Regression tests for src/lib/stateSessions.js.
//
// The bug: on 2027-01-01 the hand-kept table still described August 2026, so
// 43 states got a note such as "reconvenes in January 2027 ... no new bills
// are being introduced" that stayed up after the legislature was back.
// Rows now carry their session's dates and advance themselves, and a row that
// time has overtaken shows no note rather than a false one.
//
// Plain node + assert to match the other scripts/test-*.mjs checks.

import assert from 'node:assert/strict'
import {
  STATE_SESSIONS, STATE_NAMES,
  resolveSession, getStateSession, getSessionNote, isStateInSession,
} from '../src/lib/stateSessions.js'

const at = day => new Date(`${day}T12:00:00Z`)
let passed = 0
function check(name, fn) {
  fn()
  passed++
  console.log(`  ok  ${name}`)
}

check('every state has a well-formed row', () => {
  assert.equal(Object.keys(STATE_SESSIONS).length, 50)
  const iso = /^\d{4}-\d{2}-\d{2}$/
  for (const [state, row] of Object.entries(STATE_SESSIONS)) {
    assert.ok(STATE_NAMES[state], state)
    assert.ok(['in_session', 'adjourned', 'biennial_off_year'].includes(row.status), state)
    if (row.yearRound) continue
    assert.match(row.convenes, iso, state)
    assert.match(row.scheduledAdjournment, iso, state)
    assert.ok(row.convenes < row.scheduledAdjournment, state)
    if (row.status === 'adjourned') {
      assert.match(row.adjournedOn, iso, state)
      assert.ok(row.adjournedOn < row.convenes, state)
    }
  }
})

check('before it convenes, a state gets a note with the real date', () => {
  assert.deepEqual(getSessionNote('TX', at('2027-01-01')), {
    title: 'The Texas Legislature only meets in odd-numbered years.',
    body: 'Texas holds regular legislative sessions every other year. The next session convenes January 12, 2027. Until then, no new bills are being introduced.',
  })
  assert.deepEqual(getSessionNote('CT', at('2027-01-05')), {
    title: "Connecticut's 2026 legislative session has ended.",
    body: 'The legislature adjourned sine die on May 6, 2026 and reconvenes on January 6, 2027. No new bills are being introduced until then.',
  })
  assert.equal(isStateInSession('CT', at('2027-01-05')), false)
})

check('the note goes away the day the session convenes', () => {
  for (const [state, day] of [['CT', '2027-01-06'], ['TX', '2027-01-12'], ['FL', '2027-03-02']]) {
    assert.equal(getStateSession(state, at(day)).status, 'in_session', state)
    assert.equal(isStateInSession(state, at(day)), true, state)
    assert.equal(getSessionNote(state, at(day)), null, state)
  }
  assert.ok(getSessionNote('FL', at('2027-03-01')))
})

check('states already meeting on the data date are in session', () => {
  for (const state of ['CA', 'ME', 'NY']) {
    assert.equal(isStateInSession(state, at('2027-01-01')), true, state)
    assert.equal(getSessionNote(state, at('2027-01-01')), null, state)
  }
  assert.equal(isStateInSession('ca', at('2027-01-01')), true)
})

check('a passed scheduled adjournment is worded as scheduled, for that year', () => {
  assert.equal(isStateInSession('CT', at('2027-06-09')), true)
  const info = getStateSession('CT', at('2027-06-10'))
  assert.equal(info.status, 'adjourned')
  assert.equal(info.derived, true)
  assert.deepEqual(getSessionNote('CT', at('2027-06-10')), {
    title: "Connecticut's 2027 legislative session has ended.",
    body: 'The legislature was scheduled to adjourn on June 9, 2027. No new bills are being introduced until its next session begins.',
  })
})

check('no note once the following year arrives and nobody refreshed the table', () => {
  for (const state of ['CT', 'TX', 'CA']) {
    const info = getStateSession(state, at('2028-01-01'))
    assert.equal(info.status, 'unknown', state)
    assert.equal(info.derived, true, state)
    assert.equal(getSessionNote(state, at('2028-01-01')), null, state)
    // Unknown is not a claim that the legislature is meeting.
    assert.equal(isStateInSession(state, at('2028-01-01')), false, state)
  }
})

check('year-round legislatures never get a note', () => {
  for (const day of ['2027-01-01', '2027-08-15', '2028-06-01']) {
    assert.equal(isStateInSession('NY', at(day)), true)
    assert.equal(getSessionNote('NY', at(day)), null)
  }
})

check('a hand-written row with only a reconvene month goes quiet in that month', () => {
  const adjourned = { status: 'adjourned', adjournedOn: '2026-05-06', nextConvenes: '2027-01' }
  assert.equal(resolveSession(adjourned, '2026-12-31').status, 'adjourned')
  assert.equal(resolveSession(adjourned, '2027-01-01').status, 'unknown')
  const offYear = { status: 'biennial_off_year', nextConvenes: '2027-01' }
  assert.equal(resolveSession(offYear, '2026-12-31').status, 'biennial_off_year')
  assert.equal(resolveSession(offYear, '2027-01-01').status, 'unknown')
  const noDate = { status: 'adjourned', adjournedOn: '2026-05-06' }
  assert.equal(resolveSession(noDate, '2026-12-31').status, 'adjourned')
  assert.equal(resolveSession(noDate, '2027-01-01').status, 'unknown')
})

check('missing and unknown states', () => {
  assert.equal(getStateSession(''), null)
  assert.equal(getStateSession('ZZ'), null)
  assert.equal(getSessionNote('ZZ'), null)
})

console.log(`\n${passed} checks passed`)
