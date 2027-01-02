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
// api/ (.vercelignore), so labels for the dots live there, and so does the
// "passed in different versions" check this file reuses.

import { amendedStage, amendedStageBadge, amendedStageSentence } from '../src/lib/billStage.js'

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

// Actions that only exist for a bill that became law. Shared by the stage
// (normalizeStatus) and the outcome dot's date (alignOutcomeDates), so the two
// agree on what "signed" looks like.
//
// Florida records the signing as "Approved by Governor" and then "Chapter No.
// 2026-43". Neither matched, so FL SB 1134 (Chapter 2026-43) read
// "Introduced", and "Chapter No. 2026-18; Companion bill(s) passed, see ..."
// fell through to the \bpassed\b rule and read "Passed one chamber".
// The same public sample (2026-11-30) found Oklahoma's "Approved by Governor
// 05/06/2026" and "Becomes law without Governor's signature", Maryland's
// "Approved by the Governor - Chapter 223", and West Virginia's "Chapter 294,
// Acts, Regular Session, 2026" all short of "enacted" too.
const ENACTED_ANYWHERE = /signed\s+by\s+(?:the\s+)?(?:president|governor)|\bapproved\s+by\s+(?:the\s+)?governor|bec(?:ame|omes)\s+(?:public\s+)?law|\bpublic\s+law\s+no|\benacted\b|\bchaptered\b/i
// A chapter number counts only at the start of the action (or of a clause
// after ";"), never inside a parenthesis: a Florida bill that died has the
// latest action "Laid on Table, companion bill(s) passed, see CS/HB 1159
// (Ch. 2026-20)", and that chapter is the companion's.
const CHAPTER_ACTION = /(?:^|;)\s*(?:\([a-z]\)\s*)?(?:chapter\s*(?:no\.?|number|#)?|ch\.|chap\.)\s*\d/i
// Signing wordings with none of the above: Arkansas "Notification that SB67 is
// now Act 147", Indiana "Public Law 157", Colorado "Governor Signed",
// Pennsylvania "Act No. 66 of 2026", Hawaii "Act 256, 07/14/2026 (...)",
// Connecticut "Public Act 26-45". All must open the action or a clause, so a
// companion's or an amended law's number doesn't count, and the number must end
// there, so "Act 250 review" doesn't either. "Governor Signed" followed by
// "by ..." or anything about a veto is something else.
const ACT_NUMBER = String.raw`\d+(?:-\d+)?(?=\s*(?:$|[,.;(]|of\s+\d{4}\b|effective\b))`
const ACT_ACTION = new RegExp(String.raw`(?:^|;)\s*(?:\([a-z]\)\s*)?(?:`
  + String.raw`governor\s+signed\b(?!\s+by\b)(?![^;]*(?:\bveto|\bobjection))`
  + String.raw`|(?:public\s+(?:law|act)|act)\b[\s.]*(?:no\.?\s*)?${ACT_NUMBER}`
  + String.raw`|notification\s+that\s+\S+\s+is\s+now\s+act\s+${ACT_NUMBER})`, 'i')
// Legislative steps that read like a signing but leave the bill waiting for the
// governor. They are cut out of the text before the test above, so a real
// signing in the same action ("Signed by the President of the Senate; signed by
// the Governor") still counts.
//
// The Senate's president signing the enrolled copy: named as such, or next to
// the speaker, a chamber prefix ("Senate/ signed by President/ returned to
// House") or the bill's next stop.
const SENATE_PRESIDENT_SIGNED = /(?:\bsenate\s*[/:-]\s*|\(s\)\s*)signed\s+by\s+(?:the\s+)?president\b|\bsigned\s+by\s+(?:the\s+)?president(?=\s+of\s+the\s+senate\b|\s+pro[\s-]?tem|\s*(?:,|&|and)\s*(?:the\s+)?speaker\b|\W+(?:(?:returned|sent|transmitted|delivered)\s+)?to\s+(?:the\s+)?(?:house|governor)\b)/gi
// The U.S. President signs no state bills.
const PRESIDENT_SIGNED = /\bsigned\s+by\s+(?:the\s+)?president\b/gi
// One chamber's enactment vote (Maine, Massachusetts).
const ENACTMENT_VOTE = /\bto\s+be\s+enacted\b|\benacted\s+in\s+(?:the\s+)?(?:house|senate)\b|\benacted\s+and\s+laid\s+before\b/gi
function presidentSignedPattern(state) {
  return state && String(state).toUpperCase() !== 'US' ? PRESIDENT_SIGNED : SENATE_PRESIDENT_SIGNED
}

// `state` (bills.jurisdiction, optional): a bare "Signed by President" is a
// signing only for a federal bill. Without it, the action is taken at its word.
export function isEnactedAction(text, state = null) {
  const t = String(text || '')
  return ENACTED_ANYWHERE.test(t.replace(presidentSignedPattern(state), ' ').replace(ENACTMENT_VOTE, ' '))
    || CHAPTER_ACTION.test(t)
    || ACT_ACTION.test(t)
}

// A state bill's introduced date when nothing better is known (no LegiScan
// history). The latest action's date only stands in for it when that action
// could be the introduction: FL SB 1134 showed "Introduced 2026-04-23", the
// day it became Chapter 2026-43. '' hides the field.
export function introducedDateFallback(latestAction, latestActionDate) {
  if (!latestActionDate) return ''
  const action = String(latestAction || '')
  if (isEnactedAction(action) || /\b(?:vetoed|presented\s+to|enrolled|passed|adopted|died|withdrawn|effective)\b/i.test(action)) return ''
  return latestActionDate
}

// Does this action end the bill? "Failed", "withdrawn", "tabled" and the like
// also get said of an amendment, a procedural motion or a committee referral,
// which leaves the bill alive. Read one clause at a time, so "Amendment
// withdrawn; bill failed to pass" still ends it. Anything not clearly about
// something else counts as the bill's own failure.
const FAILURE_WORD = /\b(?:failed|defeated|withdrawn|tabled|died)\b/
// The clause names the bill itself or its final vote.
const ABOUT_THE_BILL = /\b(?:bill|measure|pass|passage|final|constitution\w*)\b|\b(?:2nd|3rd|second|third)\s+reading\b/
const AMENDMENT_FAILED = /\b(?:amendments?|amdts?)\b(?:(?!\b(?:adopted|agreed|accepted|approved|but)\b).)*\b(?:failed|defeated|withdrawn|tabled)\b|\bfailed\s+to\s+(?:adopt|agree|concur)\b.*\bamendments?\b/
// Only motions whose failure leaves the bill where it was. "Motion to pass",
// "do pass motion" and "motion to override" are the bill's own vote.
const MOTION_FAILED = /\bmotion\s+to\s+(?:lay|table|recommit|commit|reconsider|re-?refer|refer|postpone|adjourn|discharge|withdraw|amend|proceed)\b.*\b(?:failed|defeated|withdrawn|tabled|died)\b/
// "Withdrawn from Appropriations Committee", or Florida's "Withdrawn from
// Rules; Placed on Calendar". Not "Withdrawn from (further) consideration".
const LEFT_COMMITTEE = /\bwithdrawn\s+from\s+(?:(?!further\b|consideration\b)[^\s;]+\s+){0,8}?(?:(?:sub)?committee|calendar)\b/g
const MOVED_ON = /\bwithdrawn\s+from\s+(?!further\b|consideration\b)[^;]*;\s*-?\s*(?:placed\s+on|now\s+in|(?:re-?)?referred\s+to)\b/gi
// Put off for a day, not killed: "Tabled, 3rd Reading", "Tabled for the Calendar".
const TABLED_FOR_LATER = /\btabled(?=\W+(?:(?:on|for|to|until)\s+)?(?:the\s+)?(?:(?:2nd|3rd|second|third)\s+reading|calendar|later)\b)/g
function isFailedAction(text) {
  const t = String(text || '').replace(MOVED_ON, ' ')
  return t.split(/;|\.\s+(?=[A-Z])/).some(part => {
    const clause = part.toLowerCase().replace(TABLED_FOR_LATER, ' ').replace(LEFT_COMMITTEE, ' ')
    if (!FAILURE_WORD.test(clause)) return false
    return ABOUT_THE_BILL.test(clause) || !(AMENDMENT_FAILED.test(clause) || MOTION_FAILED.test(clause))
  })
}

export function normalizeStatus(rawStatus, latestAction, originChamber = null, state = null) {
  // Both status descriptor and latest-action text carry stage signal; callers
  // often pass one empty (e.g. Congress.gov sync passes '' for rawStatus), so
  // we scan the combined string instead of treating them separately.
  const combined = `${rawStatus || ''} ${latestAction || ''}`.toLowerCase()

  // Before every other rule: "Chapter No. 2026-18; Companion bill(s) passed"
  // must not reach \bpassed\b.
  if (isEnactedAction(rawStatus, state) || isEnactedAction(latestAction, state)) return 'enacted'
  // "Effective Date", "Effective 10/6/26", "(H) EFFECTIVE DATE(S) OF LAW 1/1/27":
  // an effective-date action only exists for a bill that became law.
  if (/^\s*(\([a-z]\)\s*)?effective\b/i.test(latestAction || '')) return 'enacted'
  if (/\bvetoed\b/.test(combined)) return 'vetoed'
  // Not "line items disapproved by Governor": the rest of that bill is law.
  if (/\bdisapproved\s+by\s+(?:the\s+)?governor\b/.test(combined) && !/\b(?:items?|parts?|partial(?:ly)?)\b/.test(combined)) return 'vetoed'
  if (isFailedAction(rawStatus) || isFailedAction(latestAction)) return 'failed'
  if (/passed\s+both|enrolled|presented\s+to\s+(the\s+)?(president|governor)|laid\s+before\s+(the\s+)?governor/.test(combined)) return 'passed_both'
  // The presiding officers sign a bill once both chambers have passed it.
  if (combined.search(presidentSignedPattern(state)) !== -1) return 'passed_both'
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
  if (/passed\s+(the\s+)?(house|senate)|\bpassed\b|engrossed|\benacted\s+in\s+(the\s+)?(house|senate)\b/.test(combined)) return 'passed_one'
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

// The stage to write back to bills.status_stage when a read computed a
// different one, or null. Only outcomes the action text proves (signed,
// chaptered, vetoed): FL SB 1134 was stored "introduced" at sync time and its
// ended session is never re-synced, so the OG card (raw status_stage) and the
// ranker kept treating a law as introduced. Everything short of an outcome is
// left to the sync, which already never moves a stage backward.
export function stageToWriteBack(storedStage, computedStage) {
  if (computedStage !== 'enacted' && computedStage !== 'vetoed') return null
  return storedStage === computedStage ? null : computedStage
}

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

// bills.status_stage for a LegiScan masterlist entry: its numeric `status`
// (1 introduced, 2 engrossed, 3 enrolled, 4 passed, 5 vetoed, 6 failed)
// together with its last action. An outcome the action spells out beats the
// number, except that 4 on a vetoed bill is an override or a line-item veto.
// For a resolution 4 means adopted, which never makes it law.
const LEGISCAN_STAGE = { 1: 'introduced', 2: 'passed_one', 3: 'passed_both', 5: 'vetoed', 6: 'failed' }
const LAW_BILL_TYPE = /b$|^(?:[has]|[hs][fd]|ld)$/
export function stageFromLegiScanStatus({ status, lastAction, billType, originChamber, state } = {}) {
  const code = Number(status)
  const text = lastAction ? normalizeStatus('', lastAction, originChamber, state) : null
  if (text === 'enacted') return 'enacted'
  if (code === 4) {
    const type = String(billType || '').toLowerCase()
    if (!LAW_BILL_TYPE.test(type)) return text === 'vetoed' ? 'vetoed' : /^(?:hj|sj|aj|hc|sc|ac|j|c)/.test(type) ? 'passed_both' : 'passed_one'
    // The Senate president's signature is still the step before the governor's.
    return String(lastAction || '').search(presidentSignedPattern(state)) !== -1 ? 'passed_both' : 'enacted'
  }
  if (text === 'vetoed' || text === 'failed') return text
  return deriveStage({ storedStage: LEGISCAN_STAGE[code], lastAction, originChamber, state })
}

/**
 * The stage to show for a bill, from whatever is known about it:
 *   storedStage    bills.status_stage (the sync already applied these rules)
 *   progress       LegiScan progress events
 *   statusDesc     LegiScan status_desc
 *   lastAction     the latest action text
 *   originChamber  "House"/"Senate" or a bill type ("hr", "s", "sb"), so an
 *                  action by the other chamber counts (see normalizeStatus)
 *   state          bills.jurisdiction, when known (see isEnactedAction)
 *
 * Takes the furthest stage any source supports, since a latest action alone
 * often can't show progress ("Held at the desk"). Outcomes (signed, vetoed)
 * win outright. A text "failed" counts only when nothing else is known: it
 * matches loosely ("Motion to recommit failed").
 */
export function deriveStage({ storedStage, progress, statusDesc, lastAction, originChamber, state } = {}) {
  const fromProgress = stageFromProgress(progress)
  if (fromProgress && TERMINAL.has(fromProgress)) return fromProgress
  const fromText = (statusDesc || lastAction) ? normalizeStatus(statusDesc || '', lastAction || '', originChamber, state) : null
  if (fromText === 'enacted' || fromText === 'vetoed') return fromText
  const stored = storedStage && (storedStage in STAGE_RANK || TERMINAL.has(storedStage)) ? storedStage : null
  // A stored "failed" came from the same loose text, so LegiScan progress past
  // a chamber beats it, unless the latest action also says the bill failed.
  const aliveInProgress = STAGE_RANK[fromProgress] >= STAGE_RANK.passed_one && fromText !== 'failed'
  if (stored && TERMINAL.has(stored) && !(stored === 'failed' && aliveInProgress)) return stored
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
 *
 * `versions` ({ textVersion, latestAction }, optional): a passed_both bill
 * whose chambers passed different versions reads "Senate amendment pending
 * in the House", not a bare "Passed both chambers" (HR 2347), and carries the
 * long sentence as `note`.
 */
export function stageBadge(stage, originChamber, versions = null) {
  const chamber = chamberName(originChamber)
  switch (stage) {
    case 'enacted': return { label: 'Signed into law', kind: 'passed' }
    case 'vetoed': return { label: 'Vetoed', kind: 'committee' }
    case 'failed': return { label: 'Failed', kind: 'committee' }
    case 'passed_both': {
      const amended = versions ? amendedStage(versions.textVersion, versions.latestAction) : null
      if (amended) return { label: amendedStageBadge(amended), kind: 'active', note: amendedStageSentence(amended) }
      return { label: 'Passed both chambers', kind: 'passed' }
    }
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
const ENACTED_OUTCOME_EXTRA = /\b(?:public\s+(?:act|law)\s+(?:no|number)|veto\s+overridden)/i
// A bare "Public Act 26-45" says it is law but not when it was signed:
// Connecticut's can be listed days before the governor's signature.
const UNDATED_ACT = /^\s*public\s+act\b(?!\s+(?:no|number))/i
const OUTCOME_ACTION_RE = {
  enacted: { test: (t) => (isEnactedAction(t) && !UNDATED_ACT.test(t)) || ENACTED_OUTCOME_EXTRA.test(t) },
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
