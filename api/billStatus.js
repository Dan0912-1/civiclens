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

import { amendedStage, amendedStageBadge, amendedStageSentence, companionLaw, companionBadge, companionSentence } from '../src/lib/billStage.js'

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
const ENACTED_ANYWHERE = new RegExp([
  /signed\s+by\s+(?:the\s+)?(?:president|governor)|approved\s+by\s+(?:the\s+)?governor/.source,
  /bec(?:ame|omes)\s+(?:public\s+)?law|\bpublic\s+law\s+no|\benacted\b|\bchaptered\b/.source,
  // A 48-state sample of public bill pages (2026-11-30) found these laws
  // reading "Introduced": CO/UT "Governor Signed", VT "House message:
  // Governor approved bill on June 18, 2026", LA "Becomes Act No. 947
  // without the Governor's signature", RI "06/24/2026 Effective without
  // Governor's signature", DE "Enact w/o Sign by Governor", NY "SIGNED
  // CHAP.323", VA "Acts of Assembly Chapter text (CHAP0662)", WY "Assigned
  // Chapter Number 83", MI "assigned PA 0023'26 with immediate effect", AK
  // "PERMANENTLY FILED 9/22 LEGIS RESOLVE 36", and UT "Senate/ to Lieutenant
  // Governor" (Utah files a bill with the Lieutenant Governor after the
  // Governor acts on it; a veto reads "Governor Vetoed").
  /\bgovernor\s+(?:signed|approved)\b|bec(?:ame|omes)\s+act\s+no|effective\s+without\s+(?:the\s+)?governor'?s?\s+signature/.source,
  /\benact\s+w\/?o\s+sign|\bsigned\s+chap(?:ter|\.)\s*\d|acts\s+of\s+assembly\s+chapter|assigned\s+chapter\s+(?:number|no)/.source,
  /\bassigned\s+pa\s+\d|\blegis(?:lative)?\s+resolve\s+(?:no\.?\s*)?\d|\bto\s+(?:the\s+)?lieutenant\s+governor\b/.source,
].join('|'), 'i')
// A chapter number counts only at the start of the action (or of a clause
// after ";"), never inside a parenthesis: a Florida bill that died has the
// latest action "Laid on Table, companion bill(s) passed, see CS/HB 1159
// (Ch. 2026-20)", and that chapter is the companion's.
const CHAPTER_ACTION = /(?:^|;)\s*(?:\([a-z]\)\s*)?(?:chapter\s*(?:no\.?|number|#)?|ch\.|chap\.)\s*\d/i
// Numbered laws, only as the whole action's start: PA "Act No. 66 of 2026",
// SC "Act No. 140", IN "Public Law 157", DC "Law L26-0033, Effective from
// Aug 23, 2025", ND "Filed with Secretary Of State 04/29" (North Dakota's
// last step after the Governor signs), NM "Signed" (the whole action).
const LAW_NUMBER_ACTION = /^\s*(?:(?:public\s+)?act\s+no\.?\s*\d|public\s+(?:act|law)\s+(?:no\.?\s*)?\d|law\s+(?:number\s+)?l\d+-\d|filed\s+with\s+(?:the\s+)?secretary\s+of\s+state\b|signed\.?\s*$)/i
export function isEnactedAction(text) {
  const t = String(text || '')
  return ENACTED_ANYWHERE.test(t) || CHAPTER_ACTION.test(t) || LAW_NUMBER_ACTION.test(t)
}

// Actions that end a bill for good, whatever stage it reached first. A loose
// "failed" ("Motion to recommit failed") can't be trusted to override a
// stored stage, but these can: FL "Died in Health Policy" read "In committee"
// and FL "Laid on Table, companion bill(s) passed, see CS/HB 1159 (Ch.
// 2026-20)" read "Passed one chamber" (89 of 250 Florida 2026 bills). Same
// sample, other states: KS/MS/WY "Died in Committee", AR "Died in Senate at
// Sine Die adjournment" and a bare "Sine Die adjournment", CO "House
// Committee on Judiciary Postpone Indefinitely", AL "Currently Indefinitely
// Postponed", DC "Postponed Indefinitely", VA "Left in Committee General
// Laws", UT "House/ filed" (Utah files bills that didn't pass when the
// session ends), CA "From committee: Filed with the Chief Clerk pursuant to
// Joint Rule 56", ND/WI "failed to pass", WY "S Failed Introduction", AZ
// "FAILED", MD "Withdrawn by Sponsor", RI "05/11/2026 Withdrawn at sponsor's
// request".
//
// Left out on purpose: "Laid on the table" alone (routine in Pennsylvania,
// where bills come back with "Removed from table"), "Withdrawn from <a
// committee>" (a re-referral), and anything about an amendment or a motion.
const DEAD_ACTION = new RegExp([
  /\bdied\b|\b(?:postponed?\s+indefinitely|indefinitely\s+postponed)\b|^\s*sine\s+die\b/.source,
  /^\s*left\s+in\s+committee\b|pursuant\s+to\s+joint\s+rule\s+56\b|^\s*(?:house|senate)\s*\/\s*filed\b/.source,
  /^\s*laid\s+on\s+(?:the\s+)?table\b[^()]*\bcompanion\s+bill/.source,
  /^\s*(?:\d{1,2}\/\d{1,2}\/\d{2,4}\s+)?withdrawn\b(?!\s+from\s+(?!further\b))/.source,
  /\bfailed\s+to\s+pass\b|^\s*(?:[hs]\s+)?failed(?:\s+introduction)?\s*(?:[\d-]+\s*)?$/.source,
].join('|'), 'i')
export function isDeadAction(text) {
  const t = String(text || '')
  if (!t || /\b(?:amendment|amdt|motion)\b/i.test(t)) return false
  return DEAD_ACTION.test(t)
}


// A state bill's introduced date when nothing better is known (no LegiScan
// history). The latest action's date only stands in for it when that action
// could be the introduction: FL SB 1134 showed "Introduced 2026-04-23", the
// day it became Chapter 2026-43. '' hides the field.
export function introducedDateFallback(latestAction, latestActionDate) {
  if (!latestActionDate) return ''
  const action = String(latestAction || '')
  if (isEnactedAction(action) || isDeadAction(action) || /\b(?:vetoed|presented\s+to|enrolled|passed|adopted|died|withdrawn|effective|failed|tabled|postponed)\b/i.test(action)) return ''
  return latestActionDate
}

export function normalizeStatus(rawStatus, latestAction, originChamber = null) {
  // Both status descriptor and latest-action text carry stage signal; callers
  // often pass one empty (e.g. Congress.gov sync passes '' for rawStatus), so
  // we scan the combined string instead of treating them separately.
  const combined = `${rawStatus || ''} ${latestAction || ''}`.toLowerCase()

  // Before every other rule: "Chapter No. 2026-18; Companion bill(s) passed"
  // must not reach \bpassed\b.
  if (isEnactedAction(rawStatus) || isEnactedAction(latestAction)) return 'enacted'
  // "Effective Date", "Effective 10/6/26", "(H) EFFECTIVE DATE(S) OF LAW 1/1/27":
  // an effective-date action only exists for a bill that became law.
  if (/^\s*(\([a-z]\)\s*)?effective\b/i.test(latestAction || '')) return 'enacted'
  if (/\bvetoed\b/.test(combined)) return 'vetoed'
  // Before \bpassed\b: "Laid on Table, companion bill(s) passed" is a bill
  // that stopped.
  if (isDeadAction(rawStatus) || isDeadAction(latestAction)) return 'failed'
  // Connecticut's "Favorable Report, Tabled for the Calendar, Senate" puts a
  // bill on the floor calendar; the loose "tabled" below read it as failed.
  if (/tabled\s+for\s+the\s+calendar/.test(combined)) return 'floor_vote'
  if (/\b(failed|defeated|withdrawn|tabled|died)\b/.test(combined)) return 'failed'
  // NE "President/Speaker signed", AZ "Transmit to Governor", UT "House/ to
  // Governor": both chambers passed it and it went to the Governor.
  if (/passed\s+both|enrolled|presented\s+to\s+(the\s+)?(president|governor)|president\/speaker\s+signed|transmit(?:ted)?\s+to\s+(?:the\s+)?governor|\/\s*to\s+governor\b/.test(combined)) return 'passed_both'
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

// The stage to write back to bills.status_stage when a read computed a
// different one, or null. Only outcomes the action text proves (signed,
// chaptered, vetoed): FL SB 1134 was stored "introduced" at sync time and its
// ended session is never re-synced, so the OG card (raw status_stage) and the
// ranker kept treating a law as introduced. Everything short of an outcome is
// left to the sync, which already never moves a stage backward.
//
// `latestAction`, when given, also lets a definite ending be written back as
// failed ("Died in Committee"; see isDeadAction), never a loose one.
export function stageToWriteBack(storedStage, computedStage, latestAction = null) {
  const proven = computedStage === 'enacted' || computedStage === 'vetoed'
    || (computedStage === 'failed' && isDeadAction(latestAction))
  if (!proven) return null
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
 * win outright, and so does a definite ending (isDeadAction: "Died in
 * Committee"). Any other text "failed" counts only when nothing else is
 * known: it matches loosely ("Motion to recommit failed").
 */
export function deriveStage({ storedStage, progress, statusDesc, lastAction, originChamber } = {}) {
  const fromProgress = stageFromProgress(progress)
  if (fromProgress && TERMINAL.has(fromProgress)) return fromProgress
  const fromText = (statusDesc || lastAction) ? normalizeStatus(statusDesc || '', lastAction || '', originChamber) : null
  if (fromText === 'enacted' || fromText === 'vetoed') return fromText
  let stored = storedStage && (storedStage in STAGE_RANK || TERMINAL.has(storedStage)) ? storedStage : null
  // A stored "failed" can come from the loose rule below (Connecticut's
  // "Tabled for the Calendar" read as tabled). When the latest action shows
  // the bill on the floor or past a chamber, that wins.
  if (stored === 'failed' && ['floor_vote', 'passed_one', 'passed_both'].includes(fromText)) stored = null
  if (stored && TERMINAL.has(stored)) return stored
  // A bill's own ending ("Died in Committee", "Postponed Indefinitely") wins
  // over any stage it reached first; see isDeadAction.
  if (isDeadAction(lastAction) || isDeadAction(statusDesc)) return 'failed'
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
    case 'failed': {
      const companion = versions ? companionLaw(versions.latestAction) : null
      if (companion) return { label: companionBadge(companion), kind: 'committee', note: companionSentence(companion) }
      return { label: 'Failed', kind: 'committee' }
    }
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
const OUTCOME_ACTION_RE = {
  // Not LAW_NUMBER_ACTION: a "Public Act 26-45" numbering action can come
  // days after the signing, and the dot should keep the signing's date.
  enacted: { test: (t) => ENACTED_ANYWHERE.test(t) || CHAPTER_ACTION.test(t) || ENACTED_OUTCOME_EXTRA.test(t) },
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
