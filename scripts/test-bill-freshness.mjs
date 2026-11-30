#!/usr/bin/env node
// Stale CRS summaries and stale status on the bill page and the bot
// prerender (QA 2026-11-30):
//   • HR 2347 (119th): the Senate passed a whole substitute, but the page's
//     description and the prerender's "What it does" still quoted the CRS of
//     the replaced tax bill, and its status read a bare "Passed both
//     chambers" though the House had yet to agree.
//   • FL SB 1134 (2026): "Chapter No. 2026-43" rendered "Status: Introduced".
//
// No network, no database: Congress.gov and Supabase are stubbed.
// Plain node + assert to match the other scripts/test-*.mjs checks.

import assert from 'node:assert/strict'
import {
  resolveSummary, latestCongressSummary, mayHaveReplacedText, createCrsResolver, cleanSummaryText,
} from '../api/crsFreshness.js'
import { renderBillHtml, renderStateBillHtml } from '../api/billRenderer.js'
import { amendedStageLine } from '../api/billQuestions.js'

let passed = 0
async function check(name, fn) {
  await fn()
  passed++
  console.log(`  ok  ${name}`)
}

// Shaped like the stored rows (abridged text).
const OLD_CRS = 'Survivor Justice Tax Prevention Act This bill excludes from gross income certain damages received on account of claims of sexual abuse or sexual harassment, and related attorney fees.'
const NEW_CRS = '<p><strong>Bipartisan American Affordability and Jobs Act of 2026</strong></p><p>This bill overhauls federal permitting and environmental review for energy, transmission, and infrastructure projects, and sets deadlines for agency decisions on affordable housing and jobs projects.</p>'
const SUBSTITUTE_TEXT = [
  'In the Senate of the United States, November 19, 2026.',
  'Resolved, That the bill from the House of Representatives (H.R. 2347) entitled "An Act to amend the Internal Revenue Code of 1986..." do pass with the following',
  'AMENDMENT: Strike out all after the enacting clause and insert the following:',
  'SECTION 1. SHORT TITLE; TABLE OF CONTENTS. (a) Short Title.--This Act may be cited as the ``Bipartisan American Affordability and Jobs Act of 2026\'\'.',
  'TITLE I--PERMITTING. Sec. 101. Environmental review deadlines for energy and transmission projects.',
].join('\n')
const HR2347 = {
  bill_type: 'hr',
  title: 'Bipartisan American Affordability and Jobs Act of 2026',
  description: null,
  crs_summary: OLD_CRS,
  status_stage: 'passed_both',
  latest_action: 'Message on Senate action sent to the House.',
  latest_action_date: '2026-11-24',
  origin_chamber: 'House',
  text_version: 'Engrossed Amendment Senate',
}

// Minimal Supabase stub: select(...).eq(...).maybeSingle() and
// update(...).eq(...), recording writes.
function fakeSupabase({ fullText }) {
  const writes = []
  return {
    writes,
    from(table) {
      assert.equal(table, 'bills')
      return {
        select() { return { eq() { return { maybeSingle: async () => ({ data: { full_text: fullText }, error: null }) } } } },
        update(values) { return { eq: async (column, value) => { writes.push({ values, column, value }); return { error: null } } } },
      }
    },
  }
}
function fakeCache() {
  const m = new Map()
  return { getCache: k => m.get(k) ?? null, setCache: (k, v) => m.set(k, v), m }
}
const flush = () => new Promise(r => setTimeout(r, 10))
const quiet = { log() {}, error() {} }

await check('resolveSummary: a CRS of replaced text is never shown', () => {
  const r = resolveSummary({ crsSummary: OLD_CRS, description: null, text: SUBSTITUTE_TEXT, billType: 'hr' })
  assert.deepEqual(r, { summary: '', stale: true })
  // The same stale summary copied into description doesn't sneak back in.
  assert.equal(resolveSummary({ crsSummary: OLD_CRS, description: OLD_CRS, text: SUBSTITUTE_TEXT, billType: 'hr' }).summary, '')
  // A current CRS is shown as is.
  const fresh = cleanSummaryText(NEW_CRS)
  assert.deepEqual(resolveSummary({ crsSummary: fresh, text: SUBSTITUTE_TEXT, billType: 'hr' }), { summary: fresh, stale: false })
  // No text to check against: unchanged behavior.
  assert.deepEqual(resolveSummary({ crsSummary: OLD_CRS, text: null, billType: 'hr' }), { summary: OLD_CRS, stale: false })
  // Resolutions are never treated as substitutes.
  assert.equal(resolveSummary({ crsSummary: OLD_CRS, text: SUBSTITUTE_TEXT, billType: 'hres' }).stale, false)
})

await check('mayHaveReplacedText: introduced text never loads the full text', () => {
  assert.equal(mayHaveReplacedText(HR2347, 'hr'), true)
  assert.equal(mayHaveReplacedText({ ...HR2347, text_version: 'Introduced in House' }, 'hr'), false)
  assert.equal(mayHaveReplacedText({ ...HR2347, crs_summary: null }, 'hr'), false)
  assert.equal(mayHaveReplacedText(HR2347, 'hres'), false)
  assert.equal(mayHaveReplacedText({ ...HR2347, text_version: null }, 'hr'), false)
})

await check('latestCongressSummary: the newest summary, by action date then update date', () => {
  const s = latestCongressSummary([
    { actionDate: '2026-11-20', actionDesc: 'Passed Senate', updateDate: '2026-11-26T10:00:00Z', text: NEW_CRS, versionCode: '55' },
    { actionDate: '2025-03-25', actionDesc: 'Introduced in House', updateDate: '2025-04-10T10:00:00Z', text: `<p>${OLD_CRS}</p>`, versionCode: '00' },
  ])
  assert.equal(s.actionDesc, 'Passed Senate')
  assert.match(s.text, /^Bipartisan American Affordability and Jobs Act of 2026 This bill overhauls federal permitting/)
  assert.equal(latestCongressSummary([]), null)
  assert.equal(latestCongressSummary(null), null)
})

await check('createCrsResolver: stale CRS → Congress.gov\'s newer summary, written back without waiting', async () => {
  const supabase = fakeSupabase({ fullText: SUBSTITUTE_TEXT })
  const { getCache, setCache } = fakeCache()
  const refreshed = []
  let fetched = 0
  const fetchImpl = async (url, opts) => {
    fetched++
    assert.match(url, /\/bill\/119\/hr\/2347\/summaries\?format=json$/)
    assert.equal(opts.headers['X-Api-Key'], 'test-key')
    return { ok: true, json: async () => ({ summaries: [
      { actionDate: '2025-03-25', actionDesc: 'Introduced in House', text: `<p>${OLD_CRS}</p>` },
      { actionDate: '2026-11-20', actionDesc: 'Passed Senate', text: NEW_CRS },
    ] }) }
  }
  const resolve = createCrsResolver({ supabase, apiKey: 'test-key', getCache, setCache, fetchImpl, log: quiet, onRefreshed: id => refreshed.push(id) })
  const r = await resolve(HR2347, { congress: '119', type: 'hr', number: '2347' })
  assert.equal(r.stale, true)
  assert.equal(r.refreshed, true)
  assert.match(r.summary, /overhauls federal permitting/)
  assert.doesNotMatch(r.summary, /Survivor Justice|gross income/)
  assert.equal(fetched, 1)
  await flush()
  assert.equal(supabase.writes.length, 1)
  assert.deepEqual(supabase.writes[0], { values: { crs_summary: r.summary }, column: 'congress_bill_id', value: '119-hr-2347' })
  assert.deepEqual(refreshed, ['119-hr-2347'])
})

await check('createCrsResolver: no newer summary → the blurb is left out, and Congress.gov isn\'t asked again', async () => {
  const supabase = fakeSupabase({ fullText: SUBSTITUTE_TEXT })
  const { getCache, setCache } = fakeCache()
  let fetched = 0
  const fetchImpl = async () => { fetched++; return { ok: true, json: async () => ({ summaries: [{ actionDate: '2025-03-25', text: `<p>${OLD_CRS}</p>` }] }) } }
  const resolve = createCrsResolver({ supabase, apiKey: 'test-key', getCache, setCache, fetchImpl, log: quiet })
  const ids = { congress: '119', type: 'hr', number: '2347' }
  assert.deepEqual(await resolve(HR2347, ids), { summary: '', stale: true, refreshed: false })
  assert.deepEqual(await resolve(HR2347, ids), { summary: '', stale: true, refreshed: false })
  assert.equal(fetched, 1, 'a miss is remembered')
  await flush()
  assert.equal(supabase.writes.length, 0)
})

await check('createCrsResolver: Congress.gov down, or no key → still omits, never throws', async () => {
  for (const fetchImpl of [async () => { throw new Error('ECONNRESET') }, async () => ({ ok: false, status: 503 })]) {
    const { getCache, setCache } = fakeCache()
    const resolve = createCrsResolver({ supabase: fakeSupabase({ fullText: SUBSTITUTE_TEXT }), apiKey: 'k', getCache, setCache, fetchImpl, log: quiet })
    assert.equal((await resolve(HR2347, { congress: '119', type: 'hr', number: '2347' })).summary, '')
  }
  const { getCache, setCache } = fakeCache()
  const noKey = createCrsResolver({ supabase: fakeSupabase({ fullText: SUBSTITUTE_TEXT }), apiKey: '', getCache, setCache, fetchImpl: async () => { throw new Error('should not fetch') }, log: quiet })
  assert.equal((await noKey(HR2347, { congress: '119', type: 'hr', number: '2347' })).summary, '')
})

await check('createCrsResolver: an ordinary bill costs no text read and no fetch', async () => {
  const supabase = { from() { throw new Error('should not read') } }
  const resolve = createCrsResolver({ supabase, apiKey: 'k', fetchImpl: async () => { throw new Error('should not fetch') }, log: quiet })
  const row = { ...HR2347, text_version: 'Introduced in House' }
  assert.deepEqual(await resolve(row, { congress: '119', type: 'hr', number: '2347' }), { summary: OLD_CRS, stale: false, refreshed: false })
})

await check('prerender HR 2347: no bare "Passed both chambers", no old tax CRS', () => {
  // As lookupFederalBill returns it once the resolver dropped the stale CRS.
  const html = renderBillHtml({ congress: '119', type: 'hr', number: '2347', bill: { ...HR2347, summary: '' } })
  assert.match(html, /<p>Status: Senate amendment pending in the House<\/p>/)
  assert.match(html, /the Senate passed its own amended version\. Next, the House must agree to that version/)
  assert.doesNotMatch(html, /Status: Passed both chambers/)
  assert.doesNotMatch(html, /Survivor Justice|gross income/)
  assert.doesNotMatch(html, /What it does/)
  // With a refreshed summary, that's what it shows.
  const refreshed = renderBillHtml({ congress: '119', type: 'hr', number: '2347', bill: { ...HR2347, summary: cleanSummaryText(NEW_CRS) } })
  assert.match(refreshed, /<h2>What it does<\/h2>\n<p>Bipartisan American Affordability and Jobs Act of 2026 This bill overhauls/)
  assert.match(refreshed, /<meta name="description" content="Bipartisan American Affordability/)
  // A row without the resolver's `summary` still runs the check itself.
  const raw = renderBillHtml({ congress: '119', type: 'hr', number: '2347', bill: { ...HR2347, full_text: SUBSTITUTE_TEXT } })
  assert.doesNotMatch(raw, /Survivor Justice|gross income/)
})

await check('prerender: an enrolled bill still reads "Passed both chambers"', () => {
  const html = renderBillHtml({ congress: '119', type: 'hr', number: '1', bill: { ...HR2347, crs_summary: 'A bill.', text_version: 'Enrolled Bill', latest_action: 'Presented to President.', summary: 'A bill.' } })
  assert.match(html, /<p>Status: Passed both chambers<\/p>/)
  assert.doesNotMatch(html, /different versions/)
})

await check('prerender FL SB 1134: "Chapter No. 2026-43" is Signed into law', () => {
  const row = {
    jurisdiction: 'FL', session: '2026', bill_type: 'sb', bill_number: 1134,
    title: 'Official Actions of Local Governments', description: 'Official Actions of Local Governments',
    status_stage: 'introduced', latest_action: 'Chapter No. 2026-43', latest_action_date: '2026-04-23', origin_chamber: 'Senate',
  }
  const html = renderStateBillHtml({ state: 'fl', session: '2026', type: 'sb', number: '1134', row })
  assert.match(html, /<p>Status: Signed into law<\/p>/)
  assert.doesNotMatch(html, /Status: Introduced/)
  const companion = renderStateBillHtml({ state: 'fl', session: '2026', type: 'sb', number: '1180', row: { ...row, status_stage: 'passed_one', latest_action: 'Chapter No. 2026-18; Companion bill(s) passed, see CS/CS/HB 1159 (Ch. 2026-20)' } })
  assert.match(companion, /<p>Status: Signed into law<\/p>/)
})

await check('prerender FL: died and companion-law bills say so', () => {
  const base = { jurisdiction: 'FL', session: '2026', bill_type: 'sb', title: 'A Florida bill', origin_chamber: 'Senate' }
  const died = renderStateBillHtml({ state: 'fl', session: '2026', type: 'hb', number: '1249', row: { ...base, bill_type: 'hb', bill_number: 1249, status_stage: 'in_committee', latest_action: 'Died in Criminal Justice Subcommittee', latest_action_date: '2026-03-13' } })
  assert.match(died, /<p>Status: Failed<\/p>/)
  const tabled = renderStateBillHtml({ state: 'fl', session: '2026', type: 'sb', number: '990', row: { ...base, bill_number: 990, status_stage: 'passed_one', latest_action: 'Laid on Table, companion bill(s) passed, see CS/CS/HB 883 (Ch. 2026-72)', latest_action_date: '2026-03-04' } })
  assert.match(tabled, /<p>Status: Companion bill became law<\/p>/)
  assert.match(tabled, /<p>This bill stopped here because a matching companion bill, CS\/CS\/HB 883, passed instead and became law \(Chapter 2026-72\)\.<\/p>/)
  assert.doesNotMatch(tabled, /Passed one chamber/)
})

await check('Ask prompt line: unchanged wording, now from the shared helper', () => {
  assert.equal(
    amendedStageLine('Engrossed Amendment Senate', 'Message on Senate action sent to the House.'),
    'Passed both chambers, but in different versions: the Senate passed its own amended version. Next, the House must agree to that version, or the two chambers must settle their differences, before it can go to the President.',
  )
  assert.equal(amendedStageLine('Engrossed Amendment Senate', 'Presented to President.'), null)
})

console.log(`\n${passed} bill-freshness checks passed`)
