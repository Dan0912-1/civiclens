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
  else if (n === 'failed') labels[4] = companionFor(n, versions) ? 'Companion became law' : 'Failed'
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
  if (n === 'failed' && companionFor(n, versions)) return { passes: 'If it had passed', fails: 'What happened instead' }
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
 * chambers", and a failed bill whose companion became law says so instead
 * of "Failed". `labels` overrides the per-stage wording a surface already
 * uses.
 */
export function stageDisplayLabel(stage, versions = null, labels = null) {
  const n = normalizeStage(stage)
  const amended = amendedStageFor(n, versions)
  if (amended) return amendedStageBadge(amended)
  const companion = companionFor(n, versions)
  if (companion) return companionBadge(companion)
  return (labels && n && labels[n]) || null
}

// ─── Stopped because a companion bill became law ─────────────────────────────
//
// Florida's "Laid on Table, companion bill(s) passed, see CS/HB 1159 (Ch.
// 2026-20)" (89 of 250 Florida 2026 bills): this bill stopped because a
// matching bill passed instead and became law. A bare "Failed" tells a
// student nothing changed, which is wrong. Shared by the API's stageBadge,
// the prerender and the SPA. Only meaningful on a failed bill: the API rules
// (api/billStatus.js isDeadAction) decide that.

/**
 * { bill, chapter } named in a "companion bill(s) passed" action, with nulls
 * when the action doesn't name them, or null when it isn't one. A bill that
 * itself became law ("Chapter No. 2026-18; Companion bill(s) passed, ...")
 * is not one of these: its stage is enacted, so callers never ask.
 */
export function companionLaw(latestAction) {
  const t = String(latestAction || '')
  if (!/companion\s+bills?(?:\(s\))?\s+passed/i.test(t)) return null
  const m = /see\s+([^()]+?)\s*\((ch\.?\s*[\d-]+)\)/i.exec(t)
  return m
    ? { bill: m[1].trim(), chapter: m[2].replace(/^ch\.?\s*/i, 'Chapter ') }
    : { bill: null, chapter: null }
}

function companionFor(stage, versions) {
  if (normalizeStage(stage) !== 'failed' || !versions) return null
  return companionLaw(versions.latestAction ?? versions.latest_action)
}

/**
 * The longer sentence that goes with stageDisplayLabel's qualifier (who
 * still has to agree, or which companion became law), else null.
 */
export function stageDisplayNote(stage, versions = null) {
  const n = normalizeStage(stage)
  return amendedStageSentence(amendedStageFor(n, versions)) || companionSentence(companionFor(n, versions))
}

export function companionBadge(companion) {
  return companion ? 'Companion bill became law' : null
}

export function companionSentence(companion) {
  if (!companion) return null
  if (!companion.bill) return 'This bill stopped here because a matching companion bill passed instead and became law.'
  return `This bill stopped here because a matching companion bill, ${companion.bill}, passed instead and became law${companion.chapter ? ` (${companion.chapter})` : ''}.`
}
