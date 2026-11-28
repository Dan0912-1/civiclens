// Progress-bar dates for federal bills, from the Congress.gov actions list.
//
// State bills get dated dots from LegiScan's `progress` array. Most federal
// rows have no LegiScan id, so their progress was [] and the bar showed bare
// labels (QA, HR 2347: "PASSED BOTH" with no date on mobile, though the House
// passed it 2026-04-27 and the Senate 2026-11-19). This turns the actions
// into the same shape: { date, event } with LegiScan event codes, which the
// page already maps to dots (1 introduced, 9 committee, 2 passed one
// chamber, 3 passed both, 8 signed, 5 vetoed).

const EVENT = { introduced: 1, committee: 9, passedOne: 2, passedBoth: 3, vetoed: 5, signed: 8 }

function isoDate(d) {
  const m = String(d || '').match(/^(\d{4}-\d{2}-\d{2})/)
  return m ? m[1] : ''
}

function chamberOf(action) {
  const src = `${action?.sourceSystem?.name || ''} ${action?.chamber || ''}`.toLowerCase()
  if (src.includes('house')) return 'House'
  if (src.includes('senate')) return 'Senate'
  const text = String(action?.text || '')
  if (/\bin (?:the )?House\b/i.test(text)) return 'House'
  if (/\bin (?:the )?Senate\b/i.test(text)) return 'Senate'
  return ''
}

// "Passed/agreed to in House: On passage Passed by recorded vote" (8000),
// "Passed/agreed to in Senate: Passed Senate with an amendment" (17000),
// and the floor systems' own lines for the same vote.
function passageChamber(action) {
  const code = String(action?.actionCode || '')
  const text = String(action?.text || '')
  if (code === '8000') return 'House'
  if (code === '17000') return 'Senate'
  const named = text.match(/^Passed(?:\/agreed to in)? (House|Senate)\b/i)
  if (named) return /house/i.test(named[1]) ? 'House' : 'Senate'
  if (/^On (?:motion to suspend the rules and )?pass(?:age|ed)?\b.*\b(?:Passed|Agreed to)\b/i.test(text) && !/\bFailed\b/i.test(text)) {
    return chamberOf(action) || null
  }
  return null
}

// One chamber taking up the other's version of the bill ("Resolving
// differences -- House actions: On motion that the House agree to the
// Senate amendment Agreed to"). That is when the same text has cleared both.
function isFinalAgreement(action) {
  const text = String(action?.text || '')
  if (/\bFailed\b|\bNot Agreed\b/i.test(text)) return false
  return /agree(?:d)? to the (?:House|Senate) amendment\b.*\bAgreed to\b|\b(?:House|Senate) agreed to (?:the )?(?:House|Senate) amendment\b|\bconference report\b.*\bAgreed to\b/i.test(text)
}

export function deriveFederalProgress(actions) {
  const list = (Array.isArray(actions) ? actions : [])
    .map((a, i) => ({ ...a, _date: isoDate(a?.actionDate), _i: i }))
    .filter(a => a._date)
    // Congress.gov lists newest first; ties keep their reverse order.
    .sort((a, b) => a._date.localeCompare(b._date) || b._i - a._i)
  if (!list.length) return []

  const out = []
  const add = (event, date) => { if (date && !out.some(p => p.event === event)) out.push({ date, event }) }

  const intro = list.find(a => String(a.actionCode) === '1000' || /^Intro-[HS]$/i.test(String(a.actionCode || '')) || /^Introduced in (?:the )?(?:House|Senate)\b/i.test(String(a.text || '')))
  add(EVENT.introduced, intro?._date || list[0]._date)

  const referral = list.find(a => /\breferred to (?:the )?(?:House |Senate )?(?:Committee|Subcommittee)\b|\bReferred to the (?:Committee|Subcommittee)\b/i.test(String(a.text || '')))
  if (referral) add(EVENT.committee, referral._date)

  const passed = {}
  for (const a of list) {
    const c = passageChamber(a)
    if (c && !passed[c]) passed[c] = a._date
  }
  const chambers = Object.entries(passed).sort((x, y) => x[1].localeCompare(y[1]))
  if (chambers.length) add(EVENT.passedOne, chambers[0][1])
  if (chambers.length === 2) {
    const final = list.filter(a => a._date >= chambers[1][1] && isFinalAgreement(a)).pop()
    add(EVENT.passedBoth, final?._date || chambers[1][1])
  }

  const law = list.find(a => a.type === 'BecameLaw' || /^Became Public Law\b|^Signed by President\b/i.test(String(a.text || '')))
  const veto = list.find(a => a.type === 'Veto' || /^Vetoed by (?:the )?President\b/i.test(String(a.text || '')))
  if (law) add(EVENT.signed, law._date)
  else if (veto) add(EVENT.vetoed, veto._date)

  return out.sort((a, b) => a.date.localeCompare(b.date))
}
