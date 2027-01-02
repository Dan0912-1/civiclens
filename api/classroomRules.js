// Pure classroom rules, kept out of server.js so they can be tested
// (scripts/test-classroom-rules.mjs).

import { makeBillId } from '../src/lib/billId.js'

// Fewer students than this and a class topic breakdown points at individuals.
export const MIN_STUDENTS_FOR_TOPICS = 5

// Every id bill_interactions may hold for the assigned bills. The same bill is
// recorded as `ls-<legiscan id>` from a card and as `<type><number>-<congress>`
// from the bill page (congress is 0 for state bills), and old rows are
// upper-case.
export function assignedBillIds(assignments) {
  const ids = new Set()
  const add = id => {
    if (!id) return
    ids.add(id)
    ids.add(id.toLowerCase())
  }
  for (const a of assignments || []) {
    add(a.bill_id)
    const bd = a.bill_data || {}
    if (bd.legiscan_bill_id) add(`ls-${bd.legiscan_bill_id}`)
    const type = String(bd.type || bd.bill_type || '').toLowerCase()
    const number = bd.number || bd.bill_number
    // What cards and the bill page record for a bill with no LegiScan id,
    // including a state bill assigned under its legacy id.
    if (type && number) add(makeBillId(bd))
    const isState = Boolean(bd.isStateBill) || bd.congress === 0 || bd.congress === '0'
    const congress = isState ? '0' : bd.congress
    if (type && number && congress) {
      add(`${type}${number}-${congress}`)
      add(`${type.toUpperCase()}${number}-${congress}`)
    }
  }
  return [...ids]
}

// A teacher opening their own class's Google assignment link is previewing it,
// not submitting it.
export function isTeacherPreview(userId, assignedBy, memberRole) {
  return userId === assignedBy || memberRole === 'teacher'
}

// Moving a no-account student's completions onto their account: rows for
// assignments the account already completed are dropped, the rest re-keyed.
export function planCompletionMerge(anonRows, userRows) {
  const done = new Set((userRows || []).map(r => r.assignment_id))
  const move = []
  const drop = []
  for (const r of anonRows || []) (done.has(r.assignment_id) ? drop : move).push(r.id)
  return { move, drop }
}

// A teacher may remove students, never a teacher's row (their own included).
export function isRemovableMember(member, callerId) {
  return member?.role === 'student' && member.user_id !== callerId
}

// Completions carry no member id, only the account or the no-account id.
export function completionOwner(member) {
  return member.user_id
    ? { column: 'user_id', value: member.user_id }
    : { column: 'anonymous_id', value: member.anonymous_id }
}
