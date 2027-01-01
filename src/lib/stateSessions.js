// State legislative session status as of 2027-01-01.
//
// 2027 convene and scheduled-adjournment dates come from MultiState's 2027
// Legislative Session Dates chart (last updated January 1, 2027). Ballotpedia's
// "Dates of 2027 state legislative sessions" lists the same dates for all 50
// states, and Florida, Louisiana and New Mexico match their legislatures' own
// published calendars. The 2026 adjournment dates are the ones already
// recorded here from the NCSL 2026 Legislative Session Calendar.
//
// Adjournment dates for 2027 are SCHEDULED, not confirmed: sessions run long,
// end early and get extended. getStateSession() words a passed one as "was
// scheduled to adjourn", never as a confirmed sine die.
//
// Year-round legislatures (IL, MA, MI, NJ, NY, OH, WI) have no adjournment
// date recorded: they can act at any time, so showing no note beats asserting
// a session has ended.
//
// The data drives the State tab on Results: states not "in_session" get a
// note instead of bills.
//
// Row fields:
//   status               what was true on DATA_AS_OF:
//     in_session         meeting; bills may be active
//     adjourned          the last regular session ended sine die on adjournedOn
//     biennial_off_year  the state only meets in odd years
//   convenes             first day of the next (or current) regular session
//   scheduledAdjournment its scheduled last day
//
// A row with `convenes` advances itself: getStateSession() reports the stored
// status before that date, in_session from it until scheduledAdjournment, and
// adjourned afterwards. So the table stays right through the year without
// edits, and a row time has overtaken degrades into "we're not sure" rather
// than into a confident falsehood. Refresh DATA_AS_OF and the rows together
// when the next year's calendar is published.
export const DATA_AS_OF = '2027-01-01'

export const STATE_SESSIONS = {
  AL: { status: 'adjourned', adjournedOn: '2026-04-27', convenes: '2027-02-02', scheduledAdjournment: '2027-05-13' },
  AK: { status: 'adjourned', adjournedOn: '2026-05-20', convenes: '2027-01-19', scheduledAdjournment: '2027-05-19' },
  AZ: { status: 'adjourned', adjournedOn: '2026-04-25', convenes: '2027-01-11', scheduledAdjournment: '2027-05-21' },
  AR: { status: 'adjourned', adjournedOn: '2026-05-07', convenes: '2027-01-11', scheduledAdjournment: '2027-04-28', note: 'Fiscal session' },
  CA: { status: 'in_session', convenes: '2026-12-07', scheduledAdjournment: '2027-09-10' },
  CO: { status: 'adjourned', adjournedOn: '2026-05-13', convenes: '2027-01-11', scheduledAdjournment: '2027-05-10' },
  CT: { status: 'adjourned', adjournedOn: '2026-05-06', convenes: '2027-01-06', scheduledAdjournment: '2027-06-09' },
  DE: { status: 'adjourned', adjournedOn: '2026-06-30', convenes: '2027-01-12', scheduledAdjournment: '2027-06-30' },
  FL: { status: 'adjourned', adjournedOn: '2026-03-13', convenes: '2027-03-02', scheduledAdjournment: '2027-04-30' },
  GA: { status: 'adjourned', adjournedOn: '2026-04-06', convenes: '2027-01-11', scheduledAdjournment: '2027-03-31' },
  HI: { status: 'adjourned', adjournedOn: '2026-05-08', convenes: '2027-01-20', scheduledAdjournment: '2027-05-07' },
  ID: { status: 'adjourned', adjournedOn: '2026-04-10', convenes: '2027-01-11', scheduledAdjournment: '2027-03-26' },
  IL: { status: 'in_session', yearRound: true },
  IN: { status: 'adjourned', adjournedOn: '2026-02-27', convenes: '2027-01-11', scheduledAdjournment: '2027-04-29' },
  IA: { status: 'adjourned', adjournedOn: '2026-04-21', convenes: '2027-01-11', scheduledAdjournment: '2027-04-30' },
  KS: { status: 'adjourned', adjournedOn: '2026-04-10', convenes: '2027-01-11', scheduledAdjournment: '2027-05-07' },
  KY: { status: 'adjourned', adjournedOn: '2026-04-15', convenes: '2027-01-05', scheduledAdjournment: '2027-03-30' },
  LA: { status: 'adjourned', adjournedOn: '2026-06-01', convenes: '2027-04-12', scheduledAdjournment: '2027-06-10' },
  ME: { status: 'in_session', convenes: '2026-12-02', scheduledAdjournment: '2027-06-16' },
  MD: { status: 'adjourned', adjournedOn: '2026-04-13', convenes: '2027-01-13', scheduledAdjournment: '2027-04-12' },
  MA: { status: 'in_session', yearRound: true },
  MI: { status: 'in_session', yearRound: true },
  MN: { status: 'adjourned', adjournedOn: '2026-05-18', convenes: '2027-01-12', scheduledAdjournment: '2027-05-17' },
  MS: { status: 'adjourned', adjournedOn: '2026-04-05', convenes: '2027-01-05', scheduledAdjournment: '2027-05-10' },
  MO: { status: 'adjourned', adjournedOn: '2026-05-15', convenes: '2027-01-06', scheduledAdjournment: '2027-05-14' },
  MT: { status: 'biennial_off_year', convenes: '2027-01-04', scheduledAdjournment: '2027-04-30' },
  NE: { status: 'adjourned', adjournedOn: '2026-04-17', convenes: '2027-01-06', scheduledAdjournment: '2027-06-04' },
  NV: { status: 'biennial_off_year', convenes: '2027-02-01', scheduledAdjournment: '2027-05-31' },
  NH: { status: 'adjourned', adjournedOn: '2026-06-30', convenes: '2027-01-06', scheduledAdjournment: '2027-06-30' },
  NJ: { status: 'in_session', yearRound: true },
  NM: { status: 'adjourned', adjournedOn: '2026-02-19', convenes: '2027-01-19', scheduledAdjournment: '2027-03-20' },
  NY: { status: 'in_session', yearRound: true },
  // 2026 was a short session; a resolution set limited reconvening dates through
  // December for budget/veto business only. Jan. 13 is the organizational day.
  NC: { status: 'adjourned', adjournedOn: '2026-07-31', convenes: '2027-01-13', scheduledAdjournment: '2027-07-30', note: 'Short session' },
  ND: { status: 'biennial_off_year', convenes: '2027-01-05', scheduledAdjournment: '2027-04-30' },
  OH: { status: 'in_session', yearRound: true },
  OK: { status: 'adjourned', adjournedOn: '2026-05-29', convenes: '2027-02-01', scheduledAdjournment: '2027-05-28' },
  OR: { status: 'adjourned', adjournedOn: '2026-03-06', convenes: '2027-01-11', scheduledAdjournment: '2027-06-19' },
  PA: { status: 'adjourned', adjournedOn: '2026-11-30', convenes: '2027-01-05', scheduledAdjournment: '2027-12-31' },
  RI: { status: 'adjourned', adjournedOn: '2026-06-30', convenes: '2027-01-05', scheduledAdjournment: '2027-06-30' },
  SC: { status: 'adjourned', adjournedOn: '2026-05-07', convenes: '2027-01-12', scheduledAdjournment: '2027-05-13' },
  SD: { status: 'adjourned', adjournedOn: '2026-03-30', convenes: '2027-01-12', scheduledAdjournment: '2027-03-31' },
  TN: { status: 'adjourned', adjournedOn: '2026-04-24', convenes: '2027-01-12', scheduledAdjournment: '2027-04-22' },
  TX: { status: 'biennial_off_year', convenes: '2027-01-12', scheduledAdjournment: '2027-05-31' },
  UT: { status: 'adjourned', adjournedOn: '2026-03-06', convenes: '2027-01-19', scheduledAdjournment: '2027-03-05' },
  VT: { status: 'adjourned', adjournedOn: '2026-05-08', convenes: '2027-01-06', scheduledAdjournment: '2027-05-14' },
  VA: { status: 'adjourned', adjournedOn: '2026-03-14', convenes: '2027-01-13', scheduledAdjournment: '2027-02-27' },
  WA: { status: 'adjourned', adjournedOn: '2026-03-12', convenes: '2027-01-11', scheduledAdjournment: '2027-04-26' },
  WV: { status: 'adjourned', adjournedOn: '2026-03-14', convenes: '2027-01-13', scheduledAdjournment: '2027-03-13' },
  WI: { status: 'in_session', yearRound: true },
  WY: { status: 'adjourned', adjournedOn: '2026-03-11', convenes: '2027-01-12', scheduledAdjournment: '2027-03-08' },
}

export const STATE_NAMES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California',
  CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia',
  HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire',
  NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina',
  ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee',
  TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
}

function todayIso(now = new Date()) {
  return now.toISOString().slice(0, 10)
}

/**
 * Session info for a table row on a given day (ISO date).
 *
 * A row with `convenes` advances itself: before that day it keeps its stored
 * status (with `nextConvenes` filled in), and from that day on it is
 * in_session.
 *
 * A row that is in_session and whose scheduled adjournment has passed is
 * reported as adjourned, with `derived: true` so callers can word the note
 * without a confirmed sine die or a reconvene date we don't actually have.
 *
 * An adjourned or off-year row that time has overtaken is reported as
 * 'unknown' (also `derived: true`): its reconvene date has arrived, or it has
 * none and it adjourned in an earlier year. We don't know that the state is in
 * session, only that the stored status can't be trusted.
 */
export function resolveSession(row, today) {
  if (!row) return null
  let info = row

  if (info.convenes && info.status !== 'in_session') {
    if (today < info.convenes) {
      info = { ...info, nextConvenes: info.convenes }
    } else {
      // The dates on the row now describe the session under way; the stored
      // adjournedOn belonged to the one before it.
      const { adjournedOn: _previous, ...rest } = info
      info = { ...rest, status: 'in_session' }
    }
  }

  if (
    info.status === 'in_session' &&
    info.scheduledAdjournment &&
    info.scheduledAdjournment < today
  ) {
    info = {
      ...info,
      status: 'adjourned',
      adjournedOn: info.scheduledAdjournment,
      // The stored date was the SCHEDULED adjournment, not a confirmed sine
      // die, and we have no reconvene date for these.
      derived: true,
    }
  }

  if (info.status === 'adjourned' || info.status === 'biennial_off_year') {
    // nextConvenes is a full date or, on hand-written rows, just a month.
    const stale = info.nextConvenes
      ? info.nextConvenes <= today.slice(0, info.nextConvenes.length)
      : info.adjournedOn?.slice(0, 4) < today.slice(0, 4)
    if (stale) return { ...info, status: 'unknown', derived: true }
  }
  return info
}

export function getStateSession(state, now = new Date()) {
  if (!state) return null
  return resolveSession(STATE_SESSIONS[state.toUpperCase()], todayIso(now))
}

// True when the table is old enough that its "in session" rows should not be
// trusted. Surfaced by scripts/check-session-freshness.mjs in CI.
export function sessionDataAgeInDays(now = new Date()) {
  const asOf = new Date(`${DATA_AS_OF}T00:00:00Z`)
  return Math.floor((now - asOf) / 86400000)
}

export function isStateInSession(state, now = new Date()) {
  return getStateSession(state, now)?.status === 'in_session'
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
                'July', 'August', 'September', 'October', 'November', 'December']

function formatMonthDay(iso) {
  if (!iso) return ''
  const [y, m, d] = iso.split('-').map(Number)
  return `${MONTHS[m - 1]} ${d}, ${y}`
}

function formatMonthYear(isoPrefix) {
  if (!isoPrefix) return ''
  const [y, m] = isoPrefix.split('-').map(Number)
  return `${MONTHS[m - 1]} ${y}`
}

// "on January 11, 2027" when we know the day, "in January 2027" when we don't.
function formatConvenes(iso, { bare = false } = {}) {
  if (!iso) return ''
  if (iso.length > 7) return bare ? formatMonthDay(iso) : `on ${formatMonthDay(iso)}`
  return bare ? formatMonthYear(iso) : `in ${formatMonthYear(iso)}`
}

// Returns a user-facing explanation for why no state bills appear, or null if
// the state is in session or its status is unknown (caller should show bills
// normally).
export function getSessionNote(state, now = new Date()) {
  const info = getStateSession(state, now)
  if (!info || info.status === 'in_session') return null
  const name = STATE_NAMES[state.toUpperCase()] || state
  if (info.status === 'biennial_off_year') {
    return {
      title: `The ${name} Legislature only meets in odd-numbered years.`,
      body: `${name} holds regular legislative sessions every other year. The next session convenes ${formatConvenes(info.nextConvenes, { bare: true })}. Until then, no new bills are being introduced.`,
    }
  }
  if (info.status === 'adjourned') {
    // Derived from a passed scheduled-adjournment date: we know the session is
    // over but not the exact sine die date, and we have no reconvene date.
    // Say less rather than saying something wrong.
    const year = info.adjournedOn.slice(0, 4)
    if (info.derived) {
      return {
        title: `${name}'s ${year} legislative session has ended.`,
        body: `The legislature was scheduled to adjourn on ${formatMonthDay(info.adjournedOn)}. No new bills are being introduced until its next session begins.`,
      }
    }
    const reconvenes = info.nextConvenes
      ? ` and reconvenes ${formatConvenes(info.nextConvenes)}`
      : ''
    return {
      title: `${name}'s ${year} legislative session has ended.`,
      body: `The legislature adjourned sine die on ${formatMonthDay(info.adjournedOn)}${reconvenes}. No new bills are being introduced until then.`,
    }
  }
  return null
}
