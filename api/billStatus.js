// One way to say where a bill stands, used everywhere a stage is shown: the
// sync that stores bills.status_stage, every API response that builds a bill
// from a stored row or from LegiScan, the search results, and the homepage
// "Moving this week" badges.
//
// QA on HR 2347 (passed House 4/27, passed Senate with an amendment 11/19,
// latest action "Message on Senate action sent to the House") found three
// answers on three surfaces: the search card said INTRODUCED (a text-only
// check that didn't know the bill started in the House), the homepage said
// "In Congress" (its own regex, no match), and the bill page said "Passed"
// (LegiScan's progress events). They now all go through deriveStage().
//
// Stage vocabulary: src/lib/billStage.js. The frontend can't import from
// api/ (.vercelignore), so labels for the dots live there.

// `originChamber` ("House"/"Senate", or a federal bill type) lets an action by
// the *other* chamber count: a House bill whose latest action is "Passed
// Senate with an amendment" or "Message on Senate action sent to the House"
// has passed both chambers. Without it, HR 2347 (passed by the House, then by
// the Senate with a substitute) read "introduced": that message matched none
// of the patterns below. Optional, so state callers are unchanged.
function originOf(originChamber) {
  const c = String(originChamber || '').toLowerCase().trim()
  if (!c) return null
  if (c === 'house' || /^h(?:r|jres|res|conres)$/.test(c)) return 'house'
  if (c === 'senate' || /^s(?:jres|res|conres)?$/.test(c)) return 'senate'
  return null
}

export function normalizeStatus(rawStatus, latestAction, originChamber = null) {
  // Both status descriptor and latest-action text carry stage signal; callers
  // often pass one empty (e.g. Congress.gov sync passes '' for rawStatus), so
  // we scan the combined string instead of treating them separately.
  const combined = `${rawStatus || ''} ${latestAction || ''}`.toLowerCase()

  if (/signed\s+by\s+(the\s+)?(president|governor)|became\s+(public\s+)?law|\bpublic\s+law\s+no|\benacted\b|chaptered/.test(combined)) return 'enacted'
  // "Effective Date", "Effective 10/6/26", "(H) EFFECTIVE DATE(S) OF LAW 1/1/27":
  // an effective-date action only exists for a bill that became law.
  if (/^\s*(\([a-z]\)\s*)?effective\b/i.test(latestAction || '')) return 'enacted'
  if (/\bvetoed\b/.test(combined)) return 'vetoed'
  if (/\b(failed|defeated|withdrawn|tabled|died)\b/.test(combined)) return 'failed'
  if (/passed\s+both|enrolled|presented\s+to\s+(the\s+)?(president|governor)/.test(combined)) return 'passed_both'
  const origin = originOf(originChamber)
  // "S.Amdt.1234 ... agreed to in Senate" is one amendment passing, not the
  // bill. Keep it away from the chamber rules below.
  const amendmentAction = /\bamdt\b|\bamendment\s+(?:sa\s*)?\d/.test(combined)
  if (origin && !amendmentAction) {
    const other = origin === 'house' ? 'senate' : 'house'
    // The second chamber passed it, possibly in a different version. Both
    // chambers have now voted it through; differences get resolved next.
    const bothPassed = new RegExp(
      `passed\\s+(?:the\\s+)?${other}|agreed\\s+to\\s+in\\s+(?:the\\s+)?${other}`
      + `|message\\s+on\\s+${other}\\s+action\\s+(?:sent\\s+to\\s+the\\s+${origin}|received\\s+in\\s+(?:the\\s+)?${origin})`
      + `|resolving\\s+differences|conference\\s+report|${origin}\\s+agreed\\s+to\\s+(?:the\\s+)?${other}\\s+amendment`
      + `|agree\\s+to\\s+the\\s+${other}\\s+amendment`)
    if (bothPassed.test(combined)) return 'passed_both'
    // The first chamber passed it and it has moved on: its own message to
    // the other chamber, or the other chamber receiving it ("Received in the
    // Senate and referred to the Committee on Finance", "Held at the desk").
    // Checked before the committee pattern, which would otherwise read the
    // first of those as still in committee. Verified against Congress.gov's
    // action history: for S 1288 and S 2479, "Held at the desk" is the
    // House's action right after the Senate passed them.
    const inSecond = new RegExp(
      `received\\s+in\\s+(?:the\\s+)?${other}|held\\s+at\\s+the\\s+desk`
      + `|message\\s+on\\s+${origin}\\s+action\\s+sent\\s+to\\s+the\\s+${other}`)
    if (inSecond.test(combined)) return 'passed_one'
  }
  // A resolution adopted by its chamber ("Resolution agreed to in Senate
  // without amendment..."). For a simple resolution that is its final vote.
  if (!amendmentAction && /\bresolution\s+agreed\s+to\s+in\b/.test(combined)) return 'passed_one'
  if (/passed\s+(the\s+)?(house|senate)|\bpassed\b|engrossed/.test(combined)) return 'passed_one'
  if (/floor\s+(vote|consideration|calendar)/.test(combined)) return 'floor_vote'
  if (/committee|reported|markup|subcommittee|referred/.test(combined)) return 'in_committee'
  return 'introduced'
}

// A bill only moves forward through these. The latest action alone often
// can't show that ("Held at the desk" after passing one chamber), so the
// sync keeps the stored stage when a new action would rank lower. Terminal
// stages are left out on purpose: "failed" matches loosely ("Motion to
// recommit failed"), and a bill has to be able to leave it.
export const STAGE_RANK = { introduced: 0, in_committee: 1, floor_vote: 2, passed_one: 3, passed_both: 4 }
export function laterStage(stored, computed) {
  if (!(stored in STAGE_RANK) || !(computed in STAGE_RANK)) return computed
  return STAGE_RANK[stored] > STAGE_RANK[computed] ? stored : computed
}

const TERMINAL = new Set(['enacted', 'vetoed', 'failed'])

// LegiScan progress event ids: 1 Introduced, 2 Engrossed (passed its first
// chamber), 3 Enrolled (passed both), 4 Passed, 5 Vetoed, 6 Failed,
// 7 Veto override, 8 Signed/Chaptered, 9 Referred to committee.
const TERMINAL_EVENTS = new Set([5, 6, 7, 8])
export function stageFromProgress(progress) {
  const list = Array.isArray(progress) ? progress : []
  if (!list.length) return null
  const terminal = list.find(p => TERMINAL_EVENTS.has(Number(p.event)))
  if (terminal) {
    const e = Number(terminal.event)
    return e === 5 ? 'vetoed' : e === 6 ? 'failed' : 'enacted'
  }
  const events = new Set(list.map(p => Number(p.event) || 0))
  if (events.has(3) || events.has(4)) return 'passed_both'
  if (events.has(2)) return 'passed_one'
  if (events.has(9)) return 'in_committee'
  if (events.has(1)) return 'introduced'
  return null
}

/**
 * The stage to show for a bill, from whatever is known about it:
 *   storedStage    bills.status_stage (the sync already applied these rules)
 *   progress       LegiScan progress events
 *   statusDesc     LegiScan status_desc
 *   lastAction     the latest action text
 *   originChamber  "House"/"Senate" or a bill type ("hr", "s", "sb"), so an
 *                  action by the other chamber counts (see normalizeStatus)
 *
 * Takes the furthest stage any source supports, since a latest action alone
 * often can't show progress ("Held at the desk"). Outcomes (signed, vetoed)
 * win outright. A text "failed" counts only when nothing else is known: it
 * matches loosely ("Motion to recommit failed").
 */
export function deriveStage({ storedStage, progress, statusDesc, lastAction, originChamber } = {}) {
  const fromProgress = stageFromProgress(progress)
  if (fromProgress && TERMINAL.has(fromProgress)) return fromProgress
  const fromText = (statusDesc || lastAction) ? normalizeStatus(statusDesc || '', lastAction || '', originChamber) : null
  if (fromText === 'enacted' || fromText === 'vetoed') return fromText
  const stored = storedStage && (storedStage in STAGE_RANK || TERMINAL.has(storedStage)) ? storedStage : null
  if (stored && TERMINAL.has(stored)) return stored
  let best = null
  for (const s of [stored, fromProgress, fromText === 'failed' ? null : fromText]) {
    if (!s || !(s in STAGE_RANK)) continue
    if (!best || STAGE_RANK[s] > STAGE_RANK[best]) best = s
  }
  if (fromText === 'failed' && (!best || best === 'introduced')) return 'failed'
  return best || 'introduced'
}

function chamberName(originChamber) {
  const o = originOf(originChamber)
  return o === 'house' ? 'House' : o === 'senate' ? 'Senate' : null
}

/**
 * The short status badge for a stage, e.g. on the homepage cards. Same
 * vocabulary as the progress dots (src/lib/billStage.js).
 */
export function stageBadge(stage, originChamber) {
  const chamber = chamberName(originChamber)
  switch (stage) {
    case 'enacted': return { label: 'Signed into law', kind: 'passed' }
    case 'vetoed': return { label: 'Vetoed', kind: 'committee' }
    case 'failed': return { label: 'Failed', kind: 'committee' }
    case 'passed_both': return { label: 'Passed both chambers', kind: 'passed' }
    case 'passed_one': return { label: chamber ? `Passed ${chamber}` : 'Passed one chamber', kind: 'passed' }
    case 'floor_vote': return { label: 'Floor vote scheduled', kind: 'active' }
    case 'in_committee': return { label: 'In committee', kind: 'committee' }
    default: return { label: 'Introduced', kind: 'committee' }
  }
}

// The date on the progress bar's last dot should be the day the outcome
// happened. LegiScan's progress event can carry an earlier date than the
// history action it stands for: a Connecticut bill showed "Signed 2026-05-04"
// above a latest action of "Signed by the Governor · 2026-05-07". When the
// history has the action itself, its date wins.
const OUTCOME_ACTION_RE = {
  enacted: /\b(?:signed\s+by\s+(?:the\s+)?(?:governor|president)|approved\s+by\s+(?:the\s+)?governor|became\s+(?:public\s+)?law|public\s+(?:act|law)\s+(?:no|number)|chaptered\b|veto\s+overridden)/i,
  vetoed: /\bvetoed\b/i,
}
const EVENT_OUTCOME = { 5: 'vetoed', 7: 'enacted', 8: 'enacted' }
export function alignOutcomeDates(progress, history) {
  const list = Array.isArray(progress) ? progress : []
  const hist = Array.isArray(history) ? history : []
  return list.map(p => {
    const outcome = EVENT_OUTCOME[Number(p.event)]
    if (!outcome) return p
    const match = [...hist].reverse().find(h => OUTCOME_ACTION_RE[outcome].test(String(h.action || '')) && h.date)
    return match && match.date !== p.date ? { ...p, date: match.date } : p
  })
}
