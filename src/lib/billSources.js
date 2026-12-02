// Where a bill's official record lives, named by the site it is on.
//
// The bill page gets two URLs from the detail API: `url` (the bill's page)
// and `textUrl` (a page that opens on the text). Which site each points at
// depends on the source: Congress.gov federally; for a state bill either the
// legislature's own site (LegiScan's state_link) or a data provider's page
// (LegiScan, Open States). This names each by its host, so a provider page is
// never labelled as the legislature and no URL is ever made up here: a link
// exists only when the API (or the existing congress.gov builder) supplied it.

import { STATE_NAMES } from './stateSessions'

// Data providers: they collect the record, they don't publish it.
const PROVIDERS = {
  'legiscan.com': 'LegiScan',
  'openstates.org': 'Open States',
}

function hostOf(url) {
  try {
    const { protocol, hostname } = new URL(url)
    if (protocol !== 'https:' && protocol !== 'http:') return ''
    return hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

/**
 * Name one URL by where it points.
 * @returns {{ kind: 'official' | 'provider', label: string, href: string } | null}
 */
export function describeSource(url, { stateCode } = {}) {
  const host = hostOf(url)
  if (!host) return null
  // API endpoints aren't pages a student can read.
  if (host.startsWith('api.')) return null
  if (host === 'congress.gov') return { kind: 'official', label: 'Congress.gov', href: url }
  if (PROVIDERS[host]) return { kind: 'provider', label: PROVIDERS[host], href: url }
  // Any other host on a state bill is the state's own copy (the API's
  // textUrl is the legislature's state_link). Federally, anything else is
  // left unnamed rather than guessed at.
  const code = String(stateCode || '').toUpperCase()
  if (code && code !== 'US') {
    const name = STATE_NAMES[code]
    return { kind: 'official', label: name ? `${name} Legislature` : `${code} Legislature`, href: url }
  }
  return null
}

/**
 * The official sources for a bill, official sites first, one entry per URL.
 * @param {string[]} urls  candidate URLs, most specific first
 */
export function billSources(urls, { stateCode } = {}) {
  const seen = new Set()
  const out = []
  for (const url of urls) {
    if (!url || seen.has(url)) continue
    const source = describeSource(url, { stateCode })
    if (!source) continue
    // One link per site: the bill page and its /text tab are the same source.
    if (out.some(s => s.label === source.label)) continue
    seen.add(url)
    out.push(source)
  }
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'official' ? -1 : 1))
}
