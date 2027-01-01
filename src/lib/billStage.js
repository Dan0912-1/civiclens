// Canonical status-stage vocabulary shared by the server, DB, and UI.
// Every bill carries one of these strings. The 5-dot progress bar maps each
// stage to a 1..5 dot position; terminal stages (enacted/vetoed/failed) all
// live on dot 5 but the label at that dot differs so we don't mislabel a
// vetoed bill as "Signed".

const STAGE_TO_DOT = {
  introduced:   1,
  in_committee: 2,
  floor_vote:   3,
  passed_one:   3,
  passed_both:  4,
  enacted:      5,
  vetoed:       5,
  failed:       5,
}

const DEFAULT_LABELS = ['Introduced', 'Committee', 'Floor Vote', 'Passed', 'Signed']

// Accept legacy numeric shapes (1..5) from pre-refactor cached bookmarks.
const NUMERIC_TO_STAGE = {
  1: 'introduced',
  2: 'in_committee',
  3: 'floor_vote',
  4: 'passed_both',
  5: 'enacted',
}

export function normalizeStage(stage) {
  if (stage == null || stage === '') return null
  if (typeof stage === 'number') return NUMERIC_TO_STAGE[stage] || null
  const s = String(stage).toLowerCase().trim()
  if (s in STAGE_TO_DOT) return s
  if (/^\d+$/.test(s)) return NUMERIC_TO_STAGE[Number(s)] || null
  if (s === 'signed') return 'enacted'
  if (s === 'enrolled') return 'passed_both'
  if (s === 'engrossed') return 'floor_vote'
  if (s === 'dead' || s === 'withdrawn' || s === 'tabled') return 'failed'
  return null
}

export function stageToDot(stage) {
  const n = normalizeStage(stage)
  return n ? STAGE_TO_DOT[n] : 0
}

const PAST_ONE_CHAMBER = new Set(['passed_one', 'passed_both', 'enacted', 'vetoed'])

// "House"/"Senate" from an origin chamber or a bill type ("hr", "s", "sb").
function chamberOf(originChamber) {
  const c = String(originChamber ?? '').toLowerCase().replace(/\./g, '').trim()
  if (!c) return null
  if (c.includes('senate') || /^s(?:b|r|cr|jr|jres|res|conres)?$/.test(c)) return 'Senate'
  if (c.includes('house') || c.includes('assembly') || /^(?:hr|h|hb|hjres|hres|hconres|ab|a)$/.test(c)) return 'House'
  return null
}

// Returns the 5 labels for the dot row, with the last label swapped for
// terminal-but-not-signed outcomes. Dot 3 is "Floor Vote" only while that's
// the next step: once a chamber has passed the bill it reads "Passed House"
// (or Senate). Feed cards said FLOOR VOTE for bills already in the second
// chamber's committee ("Received in the Senate and referred to...").
// `versions` ({ textVersion, latestAction }, optional) marks a bill that
// passed both chambers in different versions (see amendedStage below).
export function stageLabels(stage, originChamber, versions = null) {
  const n = normalizeStage(stage)
  const labels = DEFAULT_LABELS.slice()
  if (n && PAST_ONE_CHAMBER.has(n)) {
    const chamber = chamberOf(originChamber)
    labels[2] = chamber ? `Passed ${chamber}` : 'Passed 1 chamber'
    labels[3] = n === 'passed_both' && amendedStageFor(n, versions) ? 'Passed both, versions differ' : 'Passed both'
  }
  if (n === 'vetoed') labels[4] = 'Vetoed'
  else if (n === 'failed') labels[4] = 'Failed'
  return labels
}

export function stagesEqual(a, b) {
  return normalizeStage(a) === normalizeStage(b)
}

// Labels for a personalized summary's two outcome fields, by stage. A bill
// that has passed both chambers isn't waiting to "pass" (QA, HR 2347), and a
// law can't "fail". The personalization prompt writes the fields to match
// (api/server.js OUTCOME_PROMPTS).
//
// When the chambers passed different versions, the next step is the two
// chambers agreeing on one text, not the President: "If it becomes law" read
// as if HR 2347 were waiting on a signature.
export function outcomeLabels(stage, versions = null) {
  const n = normalizeStage(stage)
  if (n === 'passed_both' && amendedStageFor(n, versions)) {
    return { passes: 'If both chambers agree and it becomes law', fails: "If the chambers don't agree" }
  }
  if (n === 'passed_both') return { passes: 'If it becomes law', fails: "If it's vetoed or stalls" }
  if (n === 'enacted') return { passes: 'Now that it’s law', fails: 'What it replaced' }
  if (n === 'vetoed' || n === 'failed') return { passes: 'If it had passed', fails: 'What stays in place' }
  return { passes: 'If it passes', fails: 'If it fails' }
}

/**
 * The bill the page posts to /api/personalize, with the detail payload's
 * stage. The bill object a page starts from can be a search hit or feed
 * card whose stage was guessed from its latest action alone: CT HB 5323
 * ("Public Act 26-45") arrived as introduced while the detail payload, read
 * from our stored stage, said enacted. The page labeled the fields "Now
 * that it's law" and the prompt wrote "If the bill becomes law". Returns the
 * same object when nothing changes, so it's safe inside a state setter.
 */
export function billWithDetailStage(bill, detail) {
  if (!bill) return bill
  const stage = normalizeStage(detail?.statusStage) ? detail.statusStage : null
  if (!stage || bill.statusStage === stage) return bill
  return { ...bill, statusStage: stage }
}

// ─── Passed both chambers, in different versions ─────────────────────────────
//
// "Passed both chambers" covers two situations a reader needs told apart: the
// same text waiting on the President, and two versions still being settled.
// The stored text version (bills.text_version) says which: "Engrossed
// Amendment Senate" is the Senate's own amended version, so unless a later
// action shows the bill was cleared or sent on, the other chamber still has
// to agree to it. HR 2347 (119th): the Senate passed a substitute on
// 2026-11-19 and every surface said "Passed both chambers" while the House
// had yet to take it up.
//
// Shared by the API (api/billStatus.js stageBadge, the prerender, the OG card,
// the Ask prompt via api/billQuestions.js amendedStageLine) and the SPA (dots,
// outcome labels, bookmarks), so they make the same call from the same fields.

// The chambers settled it, or it moved past them: no longer two versions.
// "agree to the Senate amendment with an amendment" is another round, so it
// doesn't count.
const VERSIONS_SETTLED_RE = new RegExp([
  /presented\s+to|enrolled|signed\s+by|became\s+(?:public\s+)?law|cleared\s+for\s+(?:the\s+)?(?:white\s+house|president)|vetoed/.source,
  // "On motion that the House agree to the Senate amendment Agreed to by voice vote."
  /\bagree\s+to\s+the\s+(?:senate|house)\s+amendments?\b(?!\s+with\s+an?\s+amendment)[^.;]*\bagreed\s+to\b/.source,
  // "Senate concurred in the House amendment."
  /\bconcurred\s+in\s+(?:the\s+)?(?:senate|house)\s+amendments?\b(?!\s+with\s+an?\s+amendment)/.source,
].join('|'), 'i')

/**
 * { amender, other } when the bill passed both chambers in different versions
 * and the other chamber still has to agree, else null.
 *   amendedStage('Engrossed Amendment Senate', 'Message on Senate action sent to the House.')
 *     → { amender: 'Senate', other: 'House' }
 */
export function amendedStage(textVersion, latestAction) {
  const m = /engrossed\s+amendment\s+(senate|house)/i.exec(String(textVersion || ''))
  if (!m) return null
  if (VERSIONS_SETTLED_RE.test(String(latestAction || ''))) return null
  const amender = m[1].toLowerCase() === 'senate' ? 'Senate' : 'House'
  return { amender, other: amender === 'Senate' ? 'House' : 'Senate' }
}

// Only a passed_both bill can be "passed in different versions".
function amendedStageFor(stage, versions) {
  if (normalizeStage(stage) !== 'passed_both' || !versions) return null
  return amendedStage(versions.textVersion ?? versions.text_version, versions.latestAction ?? versions.latest_action)
}

// Short form for badges: "Senate amendment pending in the House".
export function amendedStageBadge(amended) {
  return amended ? `${amended.amender} amendment pending in the ${amended.other}` : null
}

// Long form for a subtitle, the prerender and the Ask prompt.
export function amendedStageSentence(amended) {
  if (!amended) return null
  return `Passed both chambers, but in different versions: the ${amended.amender} passed its own amended version. Next, the ${amended.other} must agree to that version, or the two chambers must settle their differences, before it can go to the President.`
}

/**
 * The status label people read for a stage. Same words as the API's
 * stageBadge for the common stages; a passed_both bill whose chambers passed
 * different versions gets the qualifier instead of a bare "Passed both
 * chambers". `labels` overrides the per-stage wording a surface already uses.
 */
export function stageDisplayLabel(stage, versions = null, labels = null) {
  const n = normalizeStage(stage)
  const amended = amendedStageFor(n, versions)
  if (amended) return amendedStageBadge(amended)
  return (labels && n && labels[n]) || null
}

// ─── Federal bills whose Congress has ended ──────────────────────────────────
//
// A bill dies with its Congress, but no action is ever recorded for it: its
// stored stage stays "in committee" or "passed one chamber" for good. This is
// worked out when a stage is shown, from the bill's Congress and the clock.
// Never store it: bills.status_stage and the bill-update job (api/server.js
// checkBillUpdates) must not see a change that didn't happen.

// Days after a Congress ends during which the President may still sign its
// bills. Same as PREVIOUS_CONGRESS_SYNC_DAYS (api/federalCongress.js), the
// days late signatures are still synced.
export const SIGNING_WINDOW_DAYS = 60

// The Nth Congress ends at noon Eastern (17:00 UTC) on Jan 3 of 1789 + 2N.
function congressEnd(congress) {
  return Date.UTC(1789 + 2 * congress, 0, 3, 17)
}

function ordinal(n) {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th'
  return `${n}${suffix}`
}

// Last actions that can follow the second chamber's final vote without saying
// so; the stage only catches up at "Presented to President".
const MAY_HAVE_CLEARED_RE = /motion\s+to\s+reconsider|title\s+of\s+the\s+measure|agreed\s+to\s+without\s+objection|cleared\s+for/i

/**
 * What to show for a federal bill whose Congress has ended without it becoming
 * law: { dead, label, outcomes }, where `outcomes` replaces outcomeLabels().
 * Null when the usual wording still holds: a Congress still in session, a
 * state bill (no Congress), a law, a veto, an adopted resolution (it never
 * needed a signature), or a bill that may still be signed.
 */
export function endedCongressStatus({ congress, type, stage, textVersion, latestAction } = {}, now = Date.now()) {
  const n = Number(congress)
  if (!Number.isInteger(n) || n <= 0) return null
  const end = congressEnd(n)
  if (Number(now) < end) return null
  const s = normalizeStage(stage)
  if (!s || STAGE_TO_DOT[s] === 5) return null

  const t = String(type ?? '').toLowerCase().replace(/[^a-z]/g, '')
  if (/^[hs]res$/.test(t) && PAST_ONE_CHAMBER.has(s)) return null
  if (/^[hs]conres$/.test(t) && s === 'passed_both') return null

  const canBeSigned = Number(now) < end + SIGNING_WINDOW_DAYS * 86400000
  if (s === 'passed_both') {
    if (!canBeSigned) {
      return { dead: true, label: `Did not become law in the ${ordinal(n)} Congress`, outcomes: { passes: 'If it had become law', fails: 'What stays in place' } }
    }
    // Not called dead: the stored text version can lag the final vote. But
    // "must agree next" no longer holds either.
    return amendedStageFor(s, { textVersion, latestAction })
      ? { dead: false, label: 'Passed both chambers in different versions', outcomes: { passes: 'If it becomes law', fails: 'If it doesn’t become law' } }
      : null
  }
  if (canBeSigned && MAY_HAVE_CLEARED_RE.test(String(latestAction || ''))) return null
  return { dead: true, label: `Did not pass before the ${ordinal(n)} Congress ended`, outcomes: { passes: 'If it had passed', fails: 'What stays in place' } }
}
