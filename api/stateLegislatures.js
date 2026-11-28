// Official legislature home pages, used as the "learn more" link under a
// general civics answer in Ask CapitolKey ("How does a bill become a law in
// Connecticut?"). Each URL was checked to load on 2026-11-28, in a browser
// where the site blocks scripted requests. New Mexico and West Virginia are
// left out because their sites wouldn't load that day; a missing entry just
// means no link, which beats a dead one.
//
// Where a state has no joint site, the link is to one chamber's site.

import { US_STATE_NAMES } from './stateBills.js'

export const FEDERAL_LAWMAKING_URL = 'https://www.usa.gov/how-laws-are-made'

export const STATE_LEGISLATURE_SITES = Object.freeze({
  AL: 'https://alison.legislature.state.al.us/',
  AK: 'https://akleg.gov/',
  AZ: 'https://www.azleg.gov/',
  AR: 'https://www.arkleg.state.ar.us/',
  CA: 'https://leginfo.legislature.ca.gov/',
  CO: 'https://leg.colorado.gov/',
  CT: 'https://www.cga.ct.gov/',
  DE: 'https://legis.delaware.gov/',
  FL: 'https://www.flsenate.gov/',
  GA: 'https://www.legis.ga.gov/',
  HI: 'https://www.capitol.hawaii.gov/',
  ID: 'https://legislature.idaho.gov/',
  IL: 'https://www.ilga.gov/',
  IN: 'https://iga.in.gov/',
  IA: 'https://www.legis.iowa.gov/',
  KS: 'https://www.kslegislature.gov/',
  KY: 'https://legislature.ky.gov/',
  LA: 'https://legis.la.gov/',
  ME: 'https://legislature.maine.gov/',
  MD: 'https://mgaleg.maryland.gov/',
  MA: 'https://malegislature.gov/',
  MI: 'https://www.legislature.mi.gov/',
  MN: 'https://www.leg.mn.gov/',
  MS: 'https://www.legislature.ms.gov/',
  MO: 'https://house.mo.gov/',
  MT: 'https://www.legmt.gov/',
  NE: 'https://nebraskalegislature.gov/',
  NV: 'https://www.leg.state.nv.us/',
  NH: 'https://gc.nh.gov/',
  NJ: 'https://www.njleg.state.nj.us/',
  NY: 'https://www.nysenate.gov/',
  NC: 'https://www.ncleg.gov/',
  ND: 'https://ndlegis.gov/',
  OH: 'https://www.legislature.ohio.gov/',
  OK: 'https://www.oklegislature.gov/',
  OR: 'https://www.oregonlegislature.gov/',
  PA: 'https://www.palegis.us/',
  RI: 'https://www.rilegislature.gov/',
  SC: 'https://www.scstatehouse.gov/',
  SD: 'https://sdlegislature.gov/',
  TN: 'https://www.capitol.tn.gov/',
  TX: 'https://capitol.texas.gov/',
  UT: 'https://le.utah.gov/',
  VT: 'https://legislature.vermont.gov/',
  VA: 'https://vga.virginia.gov/',
  WA: 'https://leg.wa.gov/',
  WI: 'https://legis.wisconsin.gov/',
  WY: 'https://www.wyoleg.gov/',
  DC: 'https://dccouncil.gov/',
})

// Longest names first so "West Virginia" wins over "Virginia" and "New
// Mexico" can't be read as anything shorter.
const NAME_TO_CODE = Object.entries(US_STATE_NAMES)
  .map(([code, name]) => [name.toLowerCase(), code])
  .sort((a, b) => b[0].length - a[0].length)

// The state a question names in full ("in Connecticut"), or null. Two-letter
// codes are ignored: "IN", "OR" and "ME" are ordinary words.
export function stateNamedIn(text) {
  const t = ` ${String(text || '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ')} `
  if (/\b(?:washington\s+d\s*c|district of columbia)\b/.test(t)) return 'DC'
  for (const [name, code] of NAME_TO_CODE) {
    if (t.includes(` ${name} `)) return code
  }
  return null
}

// { url, label } for a civics answer: the state the question names, else the
// bill's own state, else how federal laws are made.
export function civicsLinkFor({ question, bill }) {
  const named = stateNamedIn(question)
  const code = named || (bill?.isStateBill ? String(bill.state || '').toUpperCase() : null)
  if (code) {
    const url = STATE_LEGISLATURE_SITES[code]
    const name = US_STATE_NAMES[code]
    if (!url || !name) return null
    return { url, label: code === 'DC' ? 'Council of the District of Columbia' : `${name} legislature's official site` }
  }
  return { url: FEDERAL_LAWMAKING_URL, label: 'How federal laws are made (USA.gov)' }
}
