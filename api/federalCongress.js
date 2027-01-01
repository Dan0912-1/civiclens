// Which Congress is it, and which Congress does a bill belong to. Pure date and
// URL math, kept out of server.js so tests can import it without booting
// Express.
//
// The Nth Congress runs from Jan 3 of (1789 + 2*(N-1)) through Jan 3 two years
// later, so `floor((year - 1787) / 2)` gives the number for a calendar year.

// Days after a new Congress convenes during which the previous one is still
// synced: the President can sign its bills after it has adjourned.
export const PREVIOUS_CONGRESS_SYNC_DAYS = 60

function congressForYear(year) {
  return Math.floor((year - 1787) / 2)
}

// Replaces the previously hardcoded `119` which would silently mislabel
// federal bills once the 120th Congress begins on 2027-01-03.
export function currentFederalCongress(now = new Date()) {
  // A new Congress begins at noon on Jan 3 of every odd year. From Jan 1-2
  // of an odd year, the calendar year already advanced but the previous
  // Congress is still in session. Subtract one in that two-day window.
  let year = now.getFullYear()
  if (year % 2 === 1 && now.getMonth() === 0 && now.getDate() < 3) {
    year -= 1
  }
  return congressForYear(year)
}

// The previous Congress while it should still be synced, else null.
export function previousCongressToSync(now = new Date()) {
  const congress = currentFederalCongress(now)
  const startYear = 1789 + 2 * (congress - 1)
  // Same local calendar date as currentFederalCongress; Date.UTC only keeps
  // daylight-saving shifts out of the day count.
  const days = (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(startYear, 0, 3)) / 86400000
  return days < PREVIOUS_CONGRESS_SYNC_DAYS ? congress - 1 : null
}

// Congress for a session's start (or end) year, or null if unusable.
function congressFromSessionYear(value) {
  const year = Number(value)
  return Number.isInteger(year) && year >= 1789 ? congressForYear(year) : null
}

// A federal LegiScan search hit has no session field, but its url ends in the
// session's start year: https://legiscan.com/US/bill/HB11491/2025
export function congressFromLegiscanUrl(url, fallback = currentFederalCongress()) {
  const match = String(url || '').match(/\/bill\/[^/?#]+\/(\d{4})\/?(?:[?#]|$)/i)
  return congressFromSessionYear(match?.[1]) ?? fallback
}

// Congress of a federal bill page reached by LegiScan id: the bill's own
// session, else the /bill/:congress/ route param, else today's.
export function federalBillCongress(bill, routeCongress, fallback = currentFederalCongress()) {
  const fromSession = congressFromSessionYear(bill?.session?.year_start)
  if (fromSession) return fromSession
  const param = String(routeCongress ?? '')
  if (/^\d+$/.test(param) && Number(param) > 0) return Number(param)
  return fallback
}
