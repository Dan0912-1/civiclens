// Whether /classroom/view/<code> should send this visitor to the join page.
// Completions are refused for anyone who never joined, so showing them the
// class only leads to a failed "Mark as read".
//
// memberRooms: the signed-in user's classrooms, [] when signed out, or null
// when they couldn't be loaded (don't turn a member away over a network blip).
export function shouldRedirectToJoin({ code, joined, memberRooms, justJoined }) {
  if (justJoined || memberRooms === null) return false
  const wanted = String(code || '').toUpperCase()
  const matches = c => String(c || '').toUpperCase() === wanted
  return !(joined || []).some(c => matches(c.code))
    && !(memberRooms || []).some(c => matches(c.join_code))
}
