#!/usr/bin/env node
// Which saved federal bills the daily job announces (api/bookmarkUpdates.js).
// A wrong or repeated notification is worse than a missed one.
import assert from 'node:assert/strict'
import { decideBookmarkUpdate, federalBookmarkRef, checkFederalBookmarks, NOTIFY_MAX_AGE_DAYS, legiscanLatestAction, isRecentAction, optedInToEmail, optedInToPush, legiscanMilestone } from '../api/bookmarkUpdates.js'
import { billUpdateEmail } from '../api/emailTemplates.js'

const NOW = Date.UTC(2026, 11, 10, 8) // the job's hour, 119th Congress in session
const AFTER = Date.UTC(2027, 0, 12, 8) // nine days after it ended
const day = (now, back) => new Date(now - back * 86400000).toISOString().slice(0, 10)

const REFERRED = 'Referred to the House Committee on Education.'
const PASSED = 'Passed House by voice vote.'
const bookmark = (over = {}) => ({
  id: 'b1', user_id: 'u1', bill_id: 'hr1-119', last_known_action: REFERRED, change_hash: null,
  bill_data: { bill: { type: 'HR', number: '1', congress: 119, title: 'Saved title' } }, ...over,
})
const billRow = (over = {}) => ({
  congress_bill_id: '119-hr-1', title: 'Test Act', status_stage: 'passed_one', origin_chamber: 'House',
  latest_action: PASSED, latest_action_date: day(NOW, 1), text_version: null, ...over,
})
const decide = (b, r, now = NOW) => decideBookmarkUpdate(bookmark(b), billRow(r), now)
const outcome = (...args) => { const d = decide(...args); return `${d.action}:${d.reason}` }

// Which bill a bookmark points at
const refId = over => federalBookmarkRef(bookmark(over))?.congressBillId ?? null
assert.equal(refId(), '119-hr-1')
assert.equal(refId({ bill_id: 'HR1-119' }), '119-hr-1')
assert.equal(refId({ bill_id: 'sjres12-119', bill_data: {} }), '119-sjres-12')
assert.equal(refId({ bill_data: { bill: { bill_type: 'hr', bill_number: 1, state: 'US' } } }), '119-hr-1')
for (const bill_id of ['', null, 'ls-42', 'hb5001-0', 'hr1-0', 'hr1-', 'hb1-119', 'ct-2026-hb5001-0', 'hr1-2026-regular-session']) {
  assert.equal(refId({ bill_id, bill_data: {} }), null, `resolved ${bill_id}`)
}
for (const bill of [
  { type: 'hr', number: 2, congress: 119 }, { type: 's', number: 1, congress: 119 }, { type: 'hr', number: 1, congress: 118 },
  { type: 'hr', number: 1, isStateBill: true }, { type: 'hr', number: 1, state: 'CT' },
]) assert.equal(refId({ bill_data: { bill } }), null, JSON.stringify(bill))

// First sight: silent
assert.equal(outcome({ last_known_action: null }), 'seed:first_sight')
assert.equal(outcome({ last_known_action: '' }), 'seed:first_sight')
assert.equal(decide({ last_known_action: null }).newAction, PASSED)
assert.equal(outcome({ change_hash: 'abc' }), 'seed:first_sight') // LegiScan's wording, not ours

// Unchanged, or only cosmetically different
assert.equal(outcome({ last_known_action: PASSED }), 'none:unchanged')
assert.equal(outcome({ last_known_action: ' passed  house by voice vote' }), 'none:unchanged')

// Changed and recent
const passed = decide()
assert.equal(passed.action, 'notify')
assert.deepEqual(passed.change, {
  type: 'HR', number: 1, congress: 119, title: 'Test Act', oldAction: REFERRED, newAction: PASSED, milestone: 'Passed one chamber',
})
assert.equal(outcome({}, { latest_action_date: day(NOW, 0) }), 'notify:changed')
assert.equal(outcome({}, { latest_action_date: day(NOW, NOTIFY_MAX_AGE_DAYS) }), 'notify:changed')

// Changed but old, undated or dated ahead: silent
for (const latest_action_date of [day(NOW, NOTIFY_MAX_AGE_DAYS + 1), day(NOW, 200), day(NOW, -2), null, '', 'soon']) {
  assert.equal(outcome({}, { latest_action_date }), 'seed:old_action', `announced ${latest_action_date}`)
}

// A milestone is named only when this action reached it
const milestone = (b, r, now) => decide(b, r, now).change.milestone
assert.equal(milestone({}, { status_stage: 'in_committee', latest_action: 'Referred to the Subcommittee on Health.' }), '')
assert.equal(milestone({ last_known_action: PASSED }, { latest_action: 'Received in the Senate and referred to the Committee on Finance.' }), '')
assert.equal(milestone({}, { latest_action: 'Rule H. Res. 5 passed House.' }), '')
assert.equal(milestone({}, { status_stage: 'vetoed', latest_action: 'Vetoed by President.' }), '')
assert.equal(milestone({ last_known_action: PASSED }, { status_stage: 'passed_both', latest_action: 'Passed Senate without amendment by Unanimous Consent.' }), 'Passed both chambers')
assert.equal(milestone({ last_known_action: PASSED }, { status_stage: 'passed_both', latest_action: 'Passed Senate with an amendment by Voice Vote.', text_version: 'Engrossed Amendment Senate' }), '')

// After the Congress ended
const late = { latest_action_date: day(AFTER, 1) }
assert.equal(outcome({}, { ...late, status_stage: 'in_committee', latest_action: 'Referred to the Subcommittee on Health.' }, AFTER), 'seed:dead')
assert.equal(outcome({}, late, AFTER), 'seed:dead') // passed one chamber only
assert.equal(outcome({}, { ...late, status_stage: null, latest_action: 'Referred to the Subcommittee on Health.' }, AFTER), 'seed:dead')
const signed = { ...late, status_stage: 'enacted', latest_action: 'Became Public Law No: 119-99.' }
assert.equal(outcome({}, signed, AFTER), 'notify:changed')
assert.equal(outcome({}, { ...signed, status_stage: 'passed_both' }, AFTER), 'notify:changed') // stage not caught up
assert.equal(milestone({}, signed, AFTER), 'Signed into Law')
// One signature, two actions: told once.
assert.equal(outcome({ last_known_action: 'Signed by President.' }, signed, AFTER), 'seed:already_law')
const presented = { ...late, status_stage: 'passed_both', latest_action: 'Presented to President.' }
assert.equal(outcome({}, presented, AFTER), 'notify:changed')
assert.equal(milestone({}, presented, AFTER), '')

// Never ours
assert.equal(outcome({ bill_id: 'ls-42', bill_data: { bill: { type: 'hr', number: 1, congress: 119, legiscan_bill_id: 42 } } }), 'skip:not_federal')
assert.equal(outcome({ bill_data: { bill: { type: 'hr', number: 1, congress: 119, legiscan_bill_id: 42 } } }), 'skip:not_federal')
assert.equal(outcome({ bill_id: 'hb5001-0' }), 'skip:not_federal')
assert.equal(decideBookmarkUpdate(bookmark(), undefined, NOW).action, 'skip')
assert.equal(outcome({}, { latest_action: null }), 'skip:no_row')
assert.equal(outcome({}, { congress_bill_id: '119-hr-2' }), 'skip:no_row')

// The email reads as a federal bill
const { subject, html } = billUpdateEmail('', [passed.change])
assert.equal(subject, 'HR 1 advanced to Passed one chamber')
assert.ok(html.includes('119th Congress'))
assert.doesNotMatch(html, /legiscan|undefined/i)

// The run: one lookup, baselines stored before a change is returned.
function fakeDb(bookmarks, rows, { failUpdates = false } = {}) {
  const log = { selects: 0, updates: 0 }
  const from = table => {
    const filters = []
    let patch = null
    const query = {
      select: () => query,
      update: p => { patch = p; return query },
      eq: (c, v) => { filters.push(r => r[c] === v); return query },
      is: (c, v) => { filters.push(r => (r[c] ?? null) === v); return query },
      in: (c, vs) => { filters.push(r => vs.includes(r[c])); return query },
      then: (resolve, reject) => Promise.resolve().then(() => {
        log[patch ? 'updates' : 'selects']++
        if (patch && failUpdates) return { data: null, error: { message: 'down' } }
        const hits = (table === 'bills' ? rows : bookmarks).filter(r => filters.every(f => f(r)))
        if (patch) hits.forEach(r => Object.assign(r, patch))
        return { data: hits.map(r => ({ ...r })), error: null }
      }).then(resolve, reject),
    }
    return query
  }
  return { from, log }
}
const usRow = { ...billRow(), jurisdiction: 'US' }
const legiscanCopy = known => bookmark({ id: 'ls', bill_id: 'ls-42', last_known_action: known, bill_data: { bill: { type: 'hr', number: 1, congress: 119, legiscan_bill_id: 42 } } })
const run = (db, bookmarks) => checkFederalBookmarks(db, bookmarks.map(b => ({ ...b })), NOW)

{
  const saved = [
    bookmark(), bookmark({ id: 'b2', user_id: 'u2' }), bookmark({ id: 'b3', user_id: 'u3', last_known_action: null }),
    bookmark({ id: 'b4', bill_id: 'HR1-119' }), // u1 again, older spelling of the id
  ]
  const db = fakeDb(saved, [usRow])
  const first = await run(db, saved)
  assert.deepEqual(first.changes.map(c => c.userId), ['u1', 'u2'])
  assert.deepEqual(first.stats, { checked: 4, seeded: 2, notified: 2, failed: 0 })
  assert.equal(db.log.selects, 1)
  assert.ok(saved.every(b => b.last_known_action === PASSED))
  assert.deepEqual((await run(db, saved)).changes, [], 'same change sent twice')
}
{ // The baseline can't be stored: nothing is sent, and it is tried again.
  const saved = [bookmark()]
  assert.deepEqual((await run(fakeDb(saved, [usRow], { failUpdates: true }), saved)).changes, [])
  assert.equal((await run(fakeDb(saved, [usRow]), saved)).changes.length, 1)
}
{ // Another run stored it first.
  const db = fakeDb([bookmark({ last_known_action: PASSED })], [usRow])
  assert.deepEqual((await run(db, [bookmark()])).changes, [])
}
{ // The LegiScan path already tells this user about the bill; its bookmark is left alone.
  const saved = [bookmark(), legiscanCopy('HB1 action')]
  assert.deepEqual((await run(fakeDb(saved, [usRow]), saved)).changes, [])
  assert.equal(saved[1].last_known_action, 'HB1 action')
  const alone = [legiscanCopy(null)]
  const db = fakeDb(alone, [usRow])
  await run(db, alone)
  assert.deepEqual(db.log, { selects: 0, updates: 0 })
}

// LegiScan's getBill has no last_action: the latest action is the last history entry.
{
  const bill = { status: 2, status_date: '2026-03-01', history: [
    { date: '2026-02-01', action: 'Introduced' },
    { date: '2026-03-04', action: 'Passed Senate' },
  ] }
  assert.deepEqual(legiscanLatestAction(bill), { text: 'Passed Senate', date: '2026-03-04' })
  assert.deepEqual(legiscanLatestAction({ last_action: 'Signed', last_action_date: '2026-04-01', history: bill.history }), { text: 'Signed', date: '2026-04-01' })
  assert.deepEqual(legiscanLatestAction({ history: [] }), { text: '', date: '' })
  assert.deepEqual(legiscanLatestAction(undefined), { text: '', date: '' })
  assert.equal(isRecentAction('2026-12-08', NOW), true)
  assert.equal(isRecentAction('2026-10-01', NOW), false)
  assert.equal(isRecentAction('', NOW), false)
}

// LegiScan-backed bookmarks: a milestone only when this action reached it.
{
  const named = (oldAction, newAction, stage, originChamber = 'House') => legiscanMilestone({ oldAction, newAction, stage, originChamber })
  assert.equal(named(REFERRED, 'Passed House.', 'passed_one'), 'Passed one chamber')
  assert.equal(named('Passed House.', 'Referred to Senate Committee on Finance.', 'passed_one'), '')
  assert.equal(named('Referred to Senate Committee on Finance.', 'Passed Senate.', 'passed_both'), 'Passed both chambers')
  assert.equal(named('Passed House.', 'Passed House as amended.', 'passed_one'), '')
  assert.equal(named(REFERRED, 'Passed Senate Education Committee.', 'passed_one'), '')
  assert.equal(named(REFERRED, 'Passed out of committee.', 'in_committee'), '')
  assert.equal(named(REFERRED, 'Amendment 2 passed.', 'in_committee'), '')
  assert.equal(named(REFERRED, 'Rule H. Res. 5 passed House.', 'passed_one'), '')
  assert.equal(named(REFERRED, 'Failed to pass House.', 'failed'), '')
  assert.equal(named(REFERRED, 'Vetoed by Governor.', 'vetoed'), '')
  assert.equal(named(REFERRED, 'Referred to Committee on Rules.', 'in_committee'), '')
  assert.equal(named('Passed Senate.', 'Signed by Governor.', 'passed_both'), 'Signed into Law')
  assert.equal(named('Signed by Governor.', 'Chapter No. 2026-18.', 'enacted'), '')
  assert.equal(legiscanMilestone(), '')
}

// Email is opt-in: nothing but an explicit true sends one.
assert.equal(optedInToEmail({ email_notifications: true }), true)
for (const profile of [{ email_notifications: false }, { email_notifications: null }, {}, null, undefined, { email_notifications: 'true' }]) {
  assert.equal(optedInToEmail(profile), false)
}

// Push is opt-in too. A failed profile read leaves the profile null.
assert.equal(optedInToPush({ push_notifications: true }), true)
for (const profile of [{ push_notifications: false }, { push_notifications: null }, {}, null, undefined, { push_notifications: 'true' }]) {
  assert.equal(optedInToPush(profile), false)
}

console.log('bookmark-updates: all assertions passed')
