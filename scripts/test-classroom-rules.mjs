#!/usr/bin/env node
// Classroom rules: topic counting, teacher preview, account merge, view access.
import assert from 'node:assert/strict'
import { assignedBillIds, isTeacherPreview, planCompletionMerge, MIN_STUDENTS_FOR_TOPICS, isRemovableMember, completionOwner } from '../api/classroomRules.js'
import { shouldRedirectToJoin } from '../src/lib/classroomAccess.js'

// A federal bill assigned by LegiScan id also matches the bill page's id.
const federal = assignedBillIds([{ bill_id: 'ls-5', bill_data: { type: 'HR', number: 1, congress: 119, legiscan_bill_id: 5 } }])
for (const id of ['ls-5', 'hr1-119', 'HR1-119']) assert.ok(federal.includes(id), id)
assert.ok(!federal.includes('hr2-119'))
// State bills are recorded with congress 0 on the bill page.
const state = assignedBillIds([{ bill_id: 'ls-7', bill_data: { type: 'sb', number: 89, isStateBill: true, legiscan_bill_id: 7 } }])
assert.ok(state.includes('sb89-0'))
// A state bill with no LegiScan id is recorded under its state-and-session id,
// even when it was assigned under the older one.
const stateNoLs = assignedBillIds([{ bill_id: 'hb5001-0', bill_data: { type: 'hb', number: 5001, congress: 0, state: 'CT', session: '2027', isStateBill: true } }])
assert.ok(stateNoLs.includes('ct-2027-hb5001-0') && stateNoLs.includes('hb5001-0'))
assert.deepEqual(assignedBillIds([{ bill_id: 'hr1-119' }]), ['hr1-119'])
assert.deepEqual(assignedBillIds([]), [])
assert.equal(MIN_STUDENTS_FOR_TOPICS, 5)

assert.equal(isTeacherPreview('t', 't', null), true)
assert.equal(isTeacherPreview('co', 't', 'teacher'), true)
assert.equal(isTeacherPreview('s', 't', 'student'), false)
assert.equal(isTeacherPreview('s', 't', undefined), false)

assert.deepEqual(
  planCompletionMerge(
    [{ id: 'a1', assignment_id: 'x' }, { id: 'a2', assignment_id: 'y' }],
    [{ assignment_id: 'y' }],
  ),
  { move: ['a1'], drop: ['a2'] },
)

// Removing a student: never a teacher's row or the caller's own.
assert.equal(isRemovableMember({ role: 'student', user_id: 's' }, 't'), true)
assert.equal(isRemovableMember({ role: 'student', user_id: null, anonymous_id: 'n' }, 't'), true)
assert.equal(isRemovableMember({ role: 'teacher', user_id: 't' }, 't'), false)
assert.equal(isRemovableMember({ role: 'teacher', user_id: 'owner' }, 't'), false)
assert.equal(isRemovableMember({ role: 'student', user_id: 't' }, 't'), false)
assert.equal(isRemovableMember(null, 't'), false)
assert.deepEqual(completionOwner({ user_id: 's', anonymous_id: null }), { column: 'user_id', value: 's' })
assert.deepEqual(completionOwner({ user_id: null, anonymous_id: 'n' }), { column: 'anonymous_id', value: 'n' })

const base = { code: 'ABC123', joined: [], memberRooms: [] }
assert.equal(shouldRedirectToJoin(base), true)
assert.equal(shouldRedirectToJoin({ ...base, code: 'abc123', joined: [{ code: 'ABC123' }] }), false)
assert.equal(shouldRedirectToJoin({ ...base, memberRooms: [{ join_code: 'ABC123' }] }), false)
assert.equal(shouldRedirectToJoin({ ...base, memberRooms: null }), false)
assert.equal(shouldRedirectToJoin({ ...base, justJoined: true }), false)
console.log('classroom-rules: passed')
