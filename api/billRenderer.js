// Dynamic rendering for crawlers and social unfurlers.
//
// The app is a client-rendered SPA, so a bot fetching /bill/119/hr/2847 gets an
// empty shell: no per-bill <title>, no description, and the generic homepage OG
// card. Search snippets are weak and every shared link unfurls as the homepage.
// This module serves bots an equivalent, server-rendered HTML page with real
// per-bill meta tags, JSON-LD, and the bill's official summary.
//
// Humans never reach this: a Vercel rewrite (see vercel.json) routes only bot
// user-agents to /render/bill/*, so the human hot path stays the untouched
// static SPA. Serving crawlers content equivalent to the public bill view is
// "dynamic rendering," which Google supports; it is not cloaking because the
// text matches what a logged-out visitor sees.
//
// Two bill families are served:
//   • Federal: /render/bill/:congress/:type/:number, keyed by congress_bill_id
//     ("119-hr-2847").
//   • State:   /render/states/:state/:session/:type/:number, resolved from the
//     bills table by jurisdiction+type+number (+ session slug). The description
//     names the state, e.g. "California Assembly Bill 1234, 2025-2026 session...".
//
// Status codes:
//   200  the bill exists
//   404  the bill is confirmed not to exist: a state bill our database looked
//        up and doesn't have, or a federal one Congress.gov also says is missing
//   503  we couldn't tell (database or Congress.gov trouble), with Retry-After.
//        Never a 404: that would drop a real bill from search results.

import { ordinal } from '../src/lib/ordinal.js'
import { SITE_URL } from './seoConfig.js'
import { cleanSummaryText } from '../src/lib/billSummary.js'
import { deriveStage } from './billStatus.js'
import { stageDisplayLabel, endedCongressStatus, amendedStage, amendedStageSentence } from '../src/lib/billStage.js'
import { resolveSummary } from './crsFreshness.js'
import { classifyActionDate, describeLatestAction } from '../src/lib/actionDate.js'
import {
  resolveStateBillRow, slugifySession, stateName, stateBillTypeLabel, sessionPhrase,
} from './stateBills.js'

const RENDER_TTL = 1000 * 60 * 60 * 6 // 6h — bill metadata changes slowly

const BILL_TYPE_LABELS = {
  hr: 'H.R.', s: 'S.',
  hjres: 'H.J.Res.', sjres: 'S.J.Res.',
  hconres: 'H.Con.Res.', sconres: 'S.Con.Res.',
  hres: 'H.Res.', sres: 'S.Res.',
}

const STAGE_LABELS = {
  introduced: 'Introduced',
  in_committee: 'In committee',
  passed_one: 'Passed one chamber',
  passed_both: 'Passed both chambers',
  enacted: 'Signed into law',
  vetoed: 'Vetoed',
}

// The Status line: STAGE_LABELS, except a bill whose chambers passed
// different versions ("Senate amendment pending in the House", HR 2347),
// which also gets the long sentence, and a federal bill whose Congress ended
// without it becoming law (state callers pass no `federal`).
function statusLines(stage, row, federal = null) {
  const ended = federal && endedCongressStatus({ ...federal, stage, textVersion: row?.text_version, latestAction: row?.latest_action })
  if (ended) return { label: ended.label, note: null }
  const versions = { textVersion: row?.text_version, latestAction: row?.latest_action }
  const label = stageDisplayLabel(stage, versions, STAGE_LABELS) || ''
  const note = stage === 'passed_both' ? amendedStageSentence(amendedStage(versions.textVersion, versions.latestAction)) : null
  return { label, note }
}

function htmlEscape(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// Collapse whitespace and truncate on a word boundary with an ellipsis.
function clamp(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  if (t.length <= n) return t
  return t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…'
}

// A future latest_action_date is an effective date or a scheduled event, not
// the last thing that happened, so it gets its own heading.
function latestActionHtml(action, actionDate) {
  const d = describeLatestAction(clamp(action, 300), actionDate)
  const heading = d.kind === 'past' ? 'Latest action' : d.label
  const when = d.date ? ` (${htmlEscape(d.date)})` : ''
  return `<h2>${heading}</h2>\n<p>${htmlEscape(d.text)}${when}</p>`
}

// legislationDate only for dates that have already happened.
function pastActionDate(action, actionDate) {
  const { kind, date } = classifyActionDate(action, actionDate)
  return kind === 'past' ? date : ''
}

function billLabel(type, number) {
  const t = BILL_TYPE_LABELS[String(type).toLowerCase()] || String(type).toUpperCase()
  return `${t} ${number}`
}

function congressOrdinal(congress) {
  const n = parseInt(congress, 10)
  return Number.isInteger(n) && n > 0 ? `${ordinal(n)} Congress` : ''
}

// Build the bot-facing HTML for one bill. `bill` may be null (unknown bill).
// `legiscanId` is set for a LegiScan-only link (/bill/0/...?legiscan_id=): the
// address without the id opens nothing, so there is no canonical to give.
export function renderBillHtml({ congress, type, number, bill, legiscanId = null }) {
  const lcType = String(type).toLowerCase()
  const legacy = legiscanId !== null
  const canonical = `${SITE_URL}/bill/${congress}/${lcType}/${number}${legiscanId ? `?legiscan_id=${legiscanId}` : ''}`
  // A bill that isn't in our table: the app can't open it the way it opens
  // ours, so search engines are asked to leave the page out.
  const robots = legacy || bill?.outsideTable ? '<meta name="robots" content="noindex" />\n' : ''
  const label = billLabel(type, number)
  const ordinal = congressOrdinal(congress)
  const rawTitle = (bill?.title || '').trim()

  const titleText = rawTitle
    ? `${label}: ${clamp(rawTitle, 70)}`
    : `${label}${ordinal ? ` (${ordinal})` : ''}`
  const pageTitle = `${titleText} | CapitolKey`

  // `summary` is set by lookupFederalBill: never a CRS summary of replaced
  // text (api/crsFreshness.js). Rows built without it fall back to the check.
  const summary = cleanSummaryText(bill?.summary ?? resolveSummary({ crsSummary: bill?.crs_summary, description: bill?.description, text: bill?.full_text, billType: type }).summary)
  // Same stage as the app shows (api/billStatus.js), not the raw stored one.
  // Outside our table there is no stored stage, so with no latest action
  // either, nothing is known: defaulting to "introduced" would call an old law
  // dead.
  const { label: stageLabel, note: stageNote } = bill && (!bill.outsideTable || bill.latest_action)
    ? statusLines(deriveStage({ storedStage: bill.status_stage, lastAction: bill.latest_action, originChamber: bill.origin_chamber || type }), bill, { congress, type })
    : { label: '', note: null }
  const metaDesc = summary
    ? clamp(summary, 155)
    : `${label}${ordinal ? `, ${ordinal},` : ''} explained in plain language: what it does, where it stands, and how it could affect you. Nonpartisan and free to read.`

  const ogImage = legacy ? `${SITE_URL}/og-image.png` : `${SITE_URL}/og/bill/${congress}/${lcType}/${number}`

  const legislation = {
    '@type': 'Legislation',
    name: rawTitle || label,
    legislationIdentifier: label,
    legislationType: 'Bill',
    ...(legacy ? {} : { legislationJurisdiction: 'United States' }),
    url: canonical,
  }
  const legislationDate = pastActionDate(bill?.latest_action, bill?.latest_action_date)
  if (legislationDate) legislation.legislationDate = legislationDate
  if (summary) legislation.description = clamp(summary, 300)

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      legislation,
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'CapitolKey', item: SITE_URL },
          { '@type': 'ListItem', position: 2, name: 'Bills', item: `${SITE_URL}/search` },
          { '@type': 'ListItem', position: 3, name: label, item: canonical },
        ],
      },
    ],
  }

  const body = []
  body.push(`<h1>${htmlEscape(rawTitle ? `${label}: ${rawTitle}` : label)}</h1>`)
  if (ordinal) body.push(`<p><strong>${htmlEscape(ordinal)}</strong></p>`)
  if (stageLabel) body.push(`<p>Status: ${htmlEscape(stageLabel)}</p>`)
  if (stageNote) body.push(`<p>${htmlEscape(stageNote)}</p>`)
  if (summary) body.push(`<h2>What it does</h2>\n<p>${htmlEscape(clamp(summary, 1200))}</p>`)
  if (bill?.latest_action) body.push(latestActionHtml(bill.latest_action, bill.latest_action_date))
  body.push(`<p><a href="${canonical}">See how ${htmlEscape(label)} affects you on CapitolKey</a></p>`)
  body.push(`<p><a href="${SITE_URL}/search">Browse more bills</a> &middot; <a href="${SITE_URL}/">CapitolKey home</a></p>`)

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${htmlEscape(pageTitle)}</title>
<meta name="description" content="${htmlEscape(metaDesc)}" />
${robots}${legacy ? '' : `<link rel="canonical" href="${canonical}" />\n`}<meta property="og:type" content="article" />
<meta property="og:site_name" content="CapitolKey" />
<meta property="og:title" content="${htmlEscape(titleText)}" />
<meta property="og:description" content="${htmlEscape(metaDesc)}" />
<meta property="og:url" content="${canonical}" />
<meta property="og:image" content="${ogImage}" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${htmlEscape(titleText)}" />
<meta name="twitter:description" content="${htmlEscape(metaDesc)}" />
<meta name="twitter:image" content="${ogImage}" />
<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
</head>
<body>
${body.join('\n')}
</body>
</html>
`
}

// `resolveSummary` (injected from server.js, api/crsFreshness.js) checks the
// stored CRS against the current text and refreshes it from Congress.gov when
// it describes replaced text. Without it, a stale CRS is still left out.
//
// Returns the row, or null when the database answered and has no such bill.
// Throws when it couldn't answer.
async function lookupFederalBill(supabase, congress, type, number, resolveFederalSummary = null) {
  if (!supabase) throw new Error('storage unavailable')
  const lcType = String(type).toLowerCase()
  const congressBillId = `${congress}-${lcType}-${number}`
  const { data, error } = await supabase
    .from('bills')
    .select('bill_type, title, description, crs_summary, status_stage, latest_action, latest_action_date, origin_chamber, text_version')
    .eq('congress_bill_id', congressBillId)
    .maybeSingle()
  if (error) throw new Error(`bill lookup failed: ${error.message}`)
  if (!data) return null
  if (resolveFederalSummary) {
    try {
      const { summary } = await resolveFederalSummary(data, { congress, type: lcType, number })
      return { ...data, summary }
    } catch (err) {
      console.error('[render] summary check error:', err.message)
    }
  }
  return data
}

const CONFIRM_TTL = 1000 * 60 * 60 // 1h: a bill can be introduced any day
const CONFIRM_MAX_PER_HOUR = 300   // Congress.gov allows 5,000/h, shared with the sync

/**
 * Asks Congress.gov whether a federal bill our database lacks exists.
 * Resolves to { exists: true, title, latestAction, actionDate } |
 * { exists: false } | { exists: null },
 * null being "couldn't tell" (no key, a timeout, rate limiting, any answer
 * that isn't Congress.gov's own "no such bill").
 */
export function createFederalBillCheck({ apiKey, getCache, setCache, fetchImpl = fetch }) {
  let windowStart = 0
  let used = 0
  return async function confirmFederalBill(congress, type, number) {
    const lcType = String(type).toLowerCase()
    const cacheKey = `cg-exists-${congress}-${lcType}-${number}`
    const hit = getCache(cacheKey)
    if (hit) return hit
    if (!apiKey) return { exists: null }
    if (Date.now() - windowStart > CONFIRM_TTL) { windowStart = Date.now(); used = 0 }
    if (++used > CONFIRM_MAX_PER_HOUR) return { exists: null }
    try {
      const resp = await fetchImpl(
        `https://api.congress.gov/v3/bill/${congress}/${lcType}/${number}?format=json&api_key=${apiKey}`,
        { signal: AbortSignal.timeout(6000) },
      )
      let answer = { exists: null }
      if (resp.ok) {
        const bill = (await resp.json())?.bill
        if (bill) {
          const { text = '', actionDate = '' } = bill.latestAction || {}
          answer = { exists: true, title: bill.title || '', latestAction: text, actionDate }
        }
      } else if (resp.status === 404) {
        // Only Congress.gov's own wording counts, not any proxy's 404.
        const { error } = await resp.json().catch(() => ({}))
        if (/no bill matches/i.test(String(error || ''))) answer = { exists: false }
      }
      if (answer.exists !== null) setCache(cacheKey, answer, CONFIRM_TTL)
      return answer
    } catch (err) {
      console.error('[render] congress.gov check error:', err.message)
      return { exists: null }
    }
  }
}

function renderBillMissingHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Bill not found | CapitolKey</title>
<meta name="robots" content="noindex" />
</head>
<body>
<h1>Bill not found</h1>
<p>There is no bill at this address. The number may be mistyped.</p>
<p><a href="${SITE_URL}/search">Search bills</a> &middot; <a href="${SITE_URL}/">CapitolKey home</a></p>
</body>
</html>
`
}

function sendMissing(res) {
  res.set('Cache-Control', 'public, max-age=600, s-maxage=600')
  res.status(404).send(renderBillMissingHtml())
}

function sendTryLater(res, html) {
  res.set({ 'Cache-Control': 'no-store', 'Retry-After': '300' })
  res.status(503).send(html)
}

// Build the bot-facing HTML for one state bill. `row` may be null (unknown bill).
// Mirrors renderBillHtml but keys off jurisdiction/session and names the state in
// the title + description (e.g. "California Assembly Bill 1234, 2025-2026 session").
export function renderStateBillHtml({ state, session, type, number, row }) {
  const code = String(row?.jurisdiction || state || '').toUpperCase()
  const lcState = code.toLowerCase()
  const lcType = String(row?.bill_type || type || '').toLowerCase()
  const num = row?.bill_number ?? number
  const sessionSlug = slugifySession(row?.session || session)
  const canonical = `${SITE_URL}/states/${lcState}/${sessionSlug}/${lcType}/${num}`

  const stName = stateName(code)                       // "California"
  const typeLabel = stateBillTypeLabel(lcType)         // "Assembly Bill"
  const shortLabel = `${lcType.toUpperCase()} ${num}`  // "AB 1234"
  const longLabel = `${stName} ${typeLabel} ${num}`    // "California Assembly Bill 1234"
  const sessionTxt = sessionPhrase(row?.session || session) // "2025-2026 session"

  const rawTitle = (row?.title || '').trim()
  const titleText = rawTitle ? `${longLabel}: ${clamp(rawTitle, 60)}` : longLabel
  const pageTitle = `${titleText} | CapitolKey`

  const summary = cleanSummaryText(row?.crs_summary || row?.description)
  const { label: stageLabel, note: stageNote } = row
    ? statusLines(deriveStage({ storedStage: row.status_stage, lastAction: row.latest_action, originChamber: row.origin_chamber || type, state: code }), row)
    : { label: '', note: null }
  const metaDesc = summary
    ? clamp(summary, 155)
    : `${longLabel}${sessionTxt ? `, ${sessionTxt},` : ''} explained in plain language: what it does, where it stands, and how it could affect you. Nonpartisan and free to read.`

  const ogImage = `${SITE_URL}/og-image.png`

  const legislation = {
    '@type': 'Legislation',
    name: rawTitle || longLabel,
    legislationIdentifier: shortLabel,
    legislationType: 'Bill',
    legislationJurisdiction: stName,
    url: canonical,
  }
  const legislationDate = pastActionDate(row?.latest_action, row?.latest_action_date)
  if (legislationDate) legislation.legislationDate = legislationDate
  if (summary) legislation.description = clamp(summary, 300)

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      legislation,
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'CapitolKey', item: SITE_URL },
          { '@type': 'ListItem', position: 2, name: 'Bills', item: `${SITE_URL}/search` },
          { '@type': 'ListItem', position: 3, name: longLabel, item: canonical },
        ],
      },
    ],
  }

  const body = []
  body.push(`<h1>${htmlEscape(rawTitle ? `${longLabel}: ${rawTitle}` : longLabel)}</h1>`)
  const subline = [stName, sessionTxt].filter(Boolean).join(' · ')
  if (subline) body.push(`<p><strong>${htmlEscape(subline)}</strong></p>`)
  if (stageLabel) body.push(`<p>Status: ${htmlEscape(stageLabel)}</p>`)
  if (stageNote) body.push(`<p>${htmlEscape(stageNote)}</p>`)
  if (summary) body.push(`<h2>What it does</h2>\n<p>${htmlEscape(clamp(summary, 1200))}</p>`)
  if (row?.latest_action) body.push(latestActionHtml(row.latest_action, row.latest_action_date))
  body.push(`<p><a href="${canonical}">See how ${htmlEscape(shortLabel)} affects you on CapitolKey</a></p>`)
  body.push(`<p><a href="${SITE_URL}/search">Browse more bills</a> &middot; <a href="${SITE_URL}/">CapitolKey home</a></p>`)

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${htmlEscape(pageTitle)}</title>
<meta name="description" content="${htmlEscape(metaDesc)}" />
<link rel="canonical" href="${canonical}" />
<meta property="og:type" content="article" />
<meta property="og:site_name" content="CapitolKey" />
<meta property="og:title" content="${htmlEscape(titleText)}" />
<meta property="og:description" content="${htmlEscape(metaDesc)}" />
<meta property="og:url" content="${canonical}" />
<meta property="og:image" content="${ogImage}" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${htmlEscape(titleText)}" />
<meta name="twitter:description" content="${htmlEscape(metaDesc)}" />
<meta name="twitter:image" content="${ogImage}" />
<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
</head>
<body>
${body.join('\n')}
</body>
</html>
`
}

// Registers GET /render/bill/:congress/:type/:number and its state twin.
// Dependencies injected so this stays decoupled from server.js internals:
//   confirmFederalBill    createFederalBillCheck() above
//   cachedStateDescription(legiscanId) → the description from a LegiScan
//                         detail we already hold, or ''. It must never call
//                         LegiScan: crawlers visit far more bills than the
//                         monthly quota allows.
//   cachedStateTitle(legiscanId)  the title from the same held copy
export function registerBillRenderRoutes(app, {
  supabase, getCache, setCache, resolveFederalSummary = null,
  confirmFederalBill = async () => ({ exists: null }),
  cachedStateDescription = async () => '',
  cachedStateTitle = async () => '',
}) {
  if (!app) return

  app.get('/render/bill/:congress/:type/:number', async (req, res) => {
    const { congress, type, number } = req.params
    res.set('Content-Type', 'text/html; charset=utf-8')

    // LegiScan-only bills live at /bill/0/<type>/<n>?legiscan_id=... and are in
    // neither our table nor Congress.gov, so nothing here can say they're
    // missing. A federal link can carry an id too; Congress.gov knows those.
    const legacyId = congress === '0'
      || Boolean(req.query.legiscan_id && !BILL_TYPE_LABELS[type.toLowerCase()])

    // Shape guard: never query Supabase on garbage params.
    if (!/^\d+$/.test(congress) || !/^[a-z]+$/i.test(type) || !/^\d+$/.test(number)
      || (!legacyId && !BILL_TYPE_LABELS[type.toLowerCase()])) {
      return sendMissing(res)
    }

    // '' for a LegiScan-only link without a usable id.
    const asked = String(req.query.legiscan_id || '')
    const legiscanId = legacyId ? (/^\d+$/.test(asked) ? asked : '') : null
    const cacheKey = `render-bill-${congress}-${type.toLowerCase()}-${number}${legiscanId ? `-ls${legiscanId}` : ''}`
    try {
      let html = getCache(cacheKey)
      if (!html) {
        let bill = await lookupFederalBill(supabase, congress, type, number, resolveFederalSummary)
        if (!bill && !legacyId) {
          const { exists, title, latestAction, actionDate } = await confirmFederalBill(congress, type, number)
          if (exists === false) return sendMissing(res)
          if (exists !== true) return sendTryLater(res, renderBillHtml({ congress, type, number, bill: null }))
          bill = { title, latest_action: latestAction, latest_action_date: actionDate, outsideTable: true }
        }
        if (!bill && legiscanId) {
          const title = await cachedStateTitle(legiscanId).catch(() => '')
          if (title) bill = { title, outsideTable: true }
        }
        html = renderBillHtml({ congress, type, number, bill, legiscanId })
        // A title we don't hold yet can arrive once someone opens the bill.
        setCache(cacheKey, html, legiscanId && !bill ? CONFIRM_TTL : RENDER_TTL)
      }
      res.set('Cache-Control', 'public, max-age=3600, s-maxage=21600')
      res.send(html)
    } catch (e) {
      console.error('[render] error:', e.message)
      sendTryLater(res, renderBillHtml({ congress, type, number, bill: null, legiscanId }))
    }
  })

  app.get('/render/states/:state/:session/:type/:number', async (req, res) => {
    const { state, session, type, number } = req.params
    res.set('Content-Type', 'text/html; charset=utf-8')

    // Shape guard: never query Supabase on garbage params.
    if (!/^[a-z]{2}$/i.test(state) || !/^[a-z]+$/i.test(type) || !/^\d+$/.test(number)) {
      return sendMissing(res)
    }

    const cacheKey = `render-state-${state.toLowerCase()}-${slugifySession(session)}-${type.toLowerCase()}-${number}`
    try {
      let html = getCache(cacheKey)
      if (!html) {
        if (!supabase) throw new Error('storage unavailable')
        let row = await resolveStateBillRow(supabase, { state, type, number, sessionSlug: session })
        // Every state page on the site is one of our rows, so a clean "no
        // rows" is a real 404.
        if (!row) return sendMissing(res)
        if (!row.crs_summary && !row.description && row.legiscan_bill_id) {
          const description = await cachedStateDescription(row.legiscan_bill_id).catch(() => '')
          row = { ...row, description }
        }
        html = renderStateBillHtml({ state, session, type, number, row })
        setCache(cacheKey, html, RENDER_TTL)
      }
      res.set('Cache-Control', 'public, max-age=3600, s-maxage=21600')
      res.send(html)
    } catch (e) {
      console.error('[render-state] error:', e.message)
      sendTryLater(res, renderStateBillHtml({ state, session, type, number, row: null }))
    }
  })
}
