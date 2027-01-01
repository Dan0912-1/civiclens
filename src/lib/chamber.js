// Chamber rules shared by the app and api/billSearch.js.

export const UNICAMERAL_LEVELS = new Set(['NE', 'DC'])

/**
 * Does a search result stay under the House / Senate chip? Nebraska and DC have
 * one chamber, so the chip doesn't apply; a bill whose chamber we can't tell
 * (ME's LD, NH's CACR) shows under both rather than neither.
 */
export function shownUnderChamber(bill, chamber) {
  if (chamber === 'All' || UNICAMERAL_LEVELS.has(bill.state)) return true
  return !bill.originChamber || bill.originChamber === chamber
}
