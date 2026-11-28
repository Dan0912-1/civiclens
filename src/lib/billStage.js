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
export function stageLabels(stage, originChamber) {
  const n = normalizeStage(stage)
  const labels = DEFAULT_LABELS.slice()
  if (n && PAST_ONE_CHAMBER.has(n)) {
    const chamber = chamberOf(originChamber)
    labels[2] = chamber ? `Passed ${chamber}` : 'Passed 1 chamber'
    labels[3] = 'Passed both'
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
export function outcomeLabels(stage) {
  const n = normalizeStage(stage)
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
