/**
 * Bill Sync Module — Populates local bills table from three sources:
 *   1. Congress.gov (federal, free, unlimited)
 *   2. Open States / Plural (state, 1000/day, 40/min)
 *   3. LegiScan (daily getMasterList catalog + change_hash detection;
 *      10K queries/month and ~2 req/s from 2026-10-01 — every call goes
 *      through the shared queue in ./legiscanClient.js)
 *
 * Designed to run as a daily cron. After initial backfill, only fetches
 * bills that changed since last sync.
 */

import { extractStructuredExcerpt, computeSectionTopicScores, crsSummaryIsStale } from './billExcerpt.js'
import { latestCongressSummary, cleanSummaryText } from './crsFreshness.js'
import { loadPDFParse } from './pdfLoader.js'
import { legiscanFetch, legiscanBackgroundAllowed } from './legiscanClient.js'
import { federalBillUrl } from './civicLinks.js'
import { shouldPollStateTonight } from './legiscanBudget.js'
import { normalizeStatus, laterStage, stageFromLegiScanStatus } from './billStatus.js'

// Safety cap: a handful of state bills publish 50+ MB PDFs (full code
// rewrites). Parsing those eats memory and rarely produces useful excerpts.
const MAX_PDF_BYTES = 15 * 1024 * 1024
// Web pages are read on the server's own thread, so every visitor waits.
const MAX_HTML_BYTES = 3 * 1024 * 1024

// Browser-like User-Agent for state legislature fetches.
//
// Some states (Indiana's iga.in.gov is a confirmed case) serve a React SPA
// shell to non-browser UAs and the actual PDF to browser UAs — the same
// URL returns a 691-byte JS loader to `CapitolKey/1.0` and a 4.2 MB PDF to
// Chrome. This is a common bot-filter pattern on state gov sites, so we
// send a realistic Chrome UA for every text-fetch request.
//
// Scope: only legislature HTML/PDF fetches inside billSync.js. The rest of
// the backend keeps its honest UA. This is consistent with how browsers
// access the same public documents — no auth, no personal data, just
// reading bill text that's intended to be publicly readable.
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

// Thrown when Open States returns 429 (daily quota exhausted). Separated
// from generic errors so backfillStateTexts can break out of its loop
// immediately instead of burning through the remaining queue — and so the
// offending bill doesn't get a false "strike" that would shelf it for 14
// days. See the block comment on backfillStateTexts for context.
class OpenStatesRateLimitError extends Error {
  constructor(status) {
    super(`Open States rate limited (HTTP ${status})`)
    this.name = 'OpenStatesRateLimitError'
    this.status = status
  }
}

// Legacy-TLS fallback for state legislature sites.
//
// Several state legislatures (CT cga.ct.gov, MS billstatus.ls.state.ms.us)
// serve certificates with incomplete intermediate chains. Node's bundled
// CA store can't verify them even though curl and browsers (which use the
// OS CA store) have no problem. We fall back to http.get with
// rejectUnauthorized: false AFTER the strict-TLS fetch fails on a
// verification error.
//
// This is safe for our use case:
//   1. Scope: only this helper; the rest of the backend stays strict.
//   2. Content: publicly-published bill text, not secrets.
//   3. No credentials, cookies, or auth headers on these requests.
import { get as httpsGet } from 'node:https'
import { get as httpGet } from 'node:http'
import { chamberFromBillType } from './billSearch.js'

function fetchInsecure(url, { timeoutMs = 20000, userAgent = BROWSER_UA } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url)
    const opts = {
      headers: {
        'User-Agent': userAgent,
        'Accept': '*/*',
      },
      rejectUnauthorized: false, // SCOPED: gov-PDF fetch only; see block comment above
    }
    const getter = parsed.protocol === 'http:' ? httpGet : httpsGet
    const req = getter(url, opts, (res) => {
      // Follow one level of redirect manually (common on ViewDocument-style URLs)
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume()
        const next = new URL(res.headers.location, url).toString()
        fetchInsecure(next, { timeoutMs, userAgent }).then(resolve, reject)
        return
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume()
        return reject(new Error(`HTTP ${res.statusCode}`))
      }
      const chunks = []
      let total = 0
      res.on('data', (c) => {
        total += c.length
        if (total > MAX_PDF_BYTES) {
          req.destroy()
          return reject(new Error('response too large'))
        }
        chunks.push(c)
      })
      res.on('end', () => resolve({
        status: res.statusCode,
        contentType: res.headers['content-type'] || '',
        body: Buffer.concat(chunks),
      }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('timeout'))
    })
  })
}

// Detects TLS verification errors from global fetch (undici wraps them as
// TypeError with a cause.code of UNABLE_TO_VERIFY_LEAF_SIGNATURE or similar).
function isCertError(err) {
  const code = err?.cause?.code || err?.code
  return code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
         code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
         code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
         code === 'CERT_HAS_EXPIRED' ||
         code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'
}

// ─── Topic classification ──────────────────────────────────────────────────
// Maps raw subjects from Congress.gov and Open States to our app interest keys.
// Congress.gov uses "policyArea" (single string) and "subjects" (array).
// Open States uses "subject" (array of strings, varies by state).

const SUBJECT_TO_TOPIC = {
  // Congress.gov policyAreas → app topics
  'Education': 'education',
  'Higher Education': 'education',
  'Elementary and Secondary Education': 'education',
  'Environmental Protection': 'environment',
  'Energy': 'environment',
  'Public Lands and Natural Resources': 'environment',
  'Water Resources Development': 'environment',
  'Economics and Public Finance': 'economy',
  'Finance and Financial Sector': 'economy',
  'Taxation': 'economy',
  'Commerce': 'economy',
  'Labor and Employment': 'economy',
  'Health': 'healthcare',
  'Science, Technology, Communications': 'technology',
  'Housing and Community Development': 'housing',
  'Immigration': 'immigration',
  'Civil Rights and Liberties, Minority Issues': 'civil_rights',
  'Crime and Law Enforcement': 'civil_rights',
  'Social Welfare': 'community',
  'Agriculture and Food': 'community',

  // Open States common subjects → app topics
  'education': 'education',
  'higher education': 'education',
  'K-12 education': 'education',
  'schools': 'education',
  'teachers': 'education',
  'universities': 'education',
  'environment': 'environment',
  'climate': 'environment',
  'energy': 'environment',
  'natural resources': 'environment',
  'pollution': 'environment',
  'water': 'environment',
  'economy': 'economy',
  'business': 'economy',
  'labor': 'economy',
  'employment': 'economy',
  'taxes': 'economy',
  'taxation': 'economy',
  'wages': 'economy',
  'workforce': 'economy',
  'health': 'healthcare',
  'healthcare': 'healthcare',
  'mental health': 'healthcare',
  'medicaid': 'healthcare',
  'public health': 'healthcare',
  'technology': 'technology',
  'internet': 'technology',
  'data privacy': 'technology',
  'cybersecurity': 'technology',
  'artificial intelligence': 'technology',
  'telecommunications': 'technology',
  'housing': 'housing',
  'homelessness': 'housing',
  'rent': 'housing',
  'zoning': 'housing',
  'immigration': 'immigration',
  'refugees': 'immigration',
  'civil rights': 'civil_rights',
  'voting': 'civil_rights',
  'discrimination': 'civil_rights',
  'police': 'civil_rights',
  'criminal justice': 'civil_rights',
  'guns': 'civil_rights',
  'firearms': 'civil_rights',
  'community development': 'community',
  'agriculture': 'community',
  'food': 'community',
  'nonprofit': 'community',
  'social services': 'community',
}

// Keyword-based fallback: if subject mapping doesn't match, scan title
// AND the first 800 words of full_text (which carries far more signal than
// titles alone — many real bills have bland "Protecting Americans Act"-style
// titles but their text reveals the actual policy area).
//
// A keyword matches whole words only (plus a plural s/es), in any case, so
// "rent" is not found in "parent" nor "fema" in "female". Within a keyword:
//   a|b   spellings of one idea; together they count as one hit
//   abc*  a stem: matches any word that starts with it
// A RegExp is used as it is, on the original capitals.
const TITLE_KEYWORDS_TO_TOPIC = [
  // STEM in capitals: "stem cell", "brain stem" and "stem the flow" aren't education.
  { keywords: ['student', 'school*|preschool*|homeschool*|afterschool', 'education*', 'teacher', 'college', 'university', 'tuition', 'pell grant', 'scholarship', 'curriculum', 'classroom', 'literacy', /\bSTEM\b(?!\s+[Cc](?:ell|ELL))/, 'k-12', 'kindergarten*|prekindergarten', 'academic*'], topic: 'education' },
  { keywords: ['climate', 'environment*', 'clean energy', 'carbon', 'pollution', 'renewable', 'electric vehicle', 'wildlife', 'energy', 'solar', 'wind power', 'emission', 'greenhouse', 'conservation', 'forest*|reforestation|deforestation', 'endangered', 'national park', 'epa', 'toxic', 'clean water', 'clean air', 'coal', 'oil|oilfield', 'natural gas', 'offshore drilling'], topic: 'environment' },
  { keywords: ['minimum wage', 'workforce', 'small business', 'unemployment', 'tax|taxation|taxable|taxing|taxed|taxpayer|surtax', 'cost of living', 'wage', 'inflation', 'trade', 'tariff', 'banking', 'consumer protection', 'bankruptcy', 'credit card', 'economic*|socioeconomic', 'fiscal', 'budget*', 'deficit', 'commerce', 'retirement', 'social security', 'pension|pensioner', 'labor union', 'industry'], topic: 'economy' },
  { keywords: ['health*', 'mental*', 'medicaid', 'drug', 'insurance|reinsurance', 'telehealth', 'substance', 'medicare', 'hospital|hospitaliz*', 'physician', 'prescription', 'pharmaceutical', 'opioid', 'fentanyl', 'addiction', 'disease', 'cancer', 'diabetes', 'abortion', 'reproductive', 'medical*|biomedical', 'nursing', 'hospice', 'vaccine', 'epidemic', 'pandemic', 'stem cell'], topic: 'healthcare' },
  { keywords: ['artificial intelligence', 'data privacy', 'broadband', 'social media', 'cyber*', 'algorithm*', 'internet', 'ai', 'machine learning', 'deepfake', 'digital*', 'software', 'technology|biotechnology|nanotechnology', 'semiconductor', 'quantum', 'spectrum', 'telecom*', '5g', 'blockchain', 'cryptocurrency'], topic: 'technology' },
  { keywords: ['housing', 'rent|rental|renter|renting|rented', 'homeless*', 'mortgage*', 'tenant|subtenant', 'zoning|rezoning', 'affordable housing', 'section 8', 'public housing', 'eviction', 'real estate', 'landlord', 'home loan', 'first-time buyer'], topic: 'housing' },
  // ICE in capitals, and not in an all-capitals title, where "ICE" may be ice.
  // "Immigration and Customs Enforcement" is found through "immigration".
  { keywords: ['immigration', 'daca', 'visa', 'asylum', 'citizenship|noncitizen|non-citizen', 'border', 'refugee', 'deportat*', 'naturalization', 'dreamer', 'undocumented', 'migrant', /^(?=.*[a-z]).*\bICE\b/s, 'immigrant|nonimmigrant', 'green card', 'guest worker', 'customs'], topic: 'immigration' },
  { keywords: ['voting', 'civil rights', 'discrimination|nondiscrimination|antidiscrimination', 'police', 'racial*', 'disability', 'lgbtq*', 'equal pay', 'criminal justice', 'gun|handgun|shotgun', 'firearm', 'second amendment', 'incarceration', 'prison|prisoner|imprisonment', 'parole|parolee', 'death penalty', 'hate crime', 'free speech', 'privacy rights', 'voting rights', 'elections', 'census', 'ballot', 'veteran benefits'], topic: 'civil_rights' },
  { keywords: ['americorps', 'volunteer*', 'nonprofit', 'community', 'food assistance', 'library', 'rural', 'snap', 'food stamp', 'wic', 'disaster relief', 'fema', 'agriculture', 'farm|farmer|farming|farmland|farmworker|farmstead', 'rural development', 'public service', 'charity', 'philanthropy', 'senior center', 'childcare'], topic: 'community' },
]

// Built once: the sync classifies hundreds of thousands of rows a night.
const keywordRegex = (kw) => kw instanceof RegExp ? kw : new RegExp(
  `\\b(?:${kw.split('|').map(k => k.endsWith('*') ? k.slice(0, -1) : `${k}(?:s|es)?\\b`).join('|')})`, 'i')
const TOPIC_KEYWORD_REGEXES = TITLE_KEYWORDS_TO_TOPIC.map(({ keywords, topic }) => ({ topic, regexes: keywords.map(keywordRegex) }))

// Subject tags are matched loosely below ("Environmental", "Telehealth"), but
// these two keys also sit inside "Parents" and "Laboratories".
const WHOLE_WORD_SUBJECTS = { rent: keywordRegex('rent|rental|renter'), labor: keywordRegex('labor') }

function classifyTopics(subjects, title, fullText = null) {
  const topics = new Set()

  // 1. Map known subjects
  for (const subj of subjects) {
    const lower = subj.trim().toLowerCase()
    if (!lower) continue
    // Try exact match first
    if (SUBJECT_TO_TOPIC[subj]) topics.add(SUBJECT_TO_TOPIC[subj])
    // Then case-insensitive
    else if (SUBJECT_TO_TOPIC[lower]) topics.add(SUBJECT_TO_TOPIC[lower])
    // Then partial match: the tag contains a key, or begins one of its words
    else {
      for (const [key, topic] of Object.entries(SUBJECT_TO_TOPIC)) {
        const inTag = WHOLE_WORD_SUBJECTS[key] ? WHOLE_WORD_SUBJECTS[key].test(lower) : lower.includes(key.toLowerCase())
        if (inTag || ` ${key.toLowerCase()}`.includes(` ${lower}`)) {
          topics.add(topic)
          break
        }
      }
    }
  }

  // 2. Keyword scan from title + first 800 words of full_text if provided.
  // We always run this (not just when subjects fail) so full-text signal can
  // add topics that subject tags missed. Multi-topic bills score better.
  const titleText = title || ''
  const corpus = fullText ? `${titleText} ${fullText.split(/\s+/).slice(0, 800).join(' ')}` : ''
  if (titleText.trim() || corpus.trim()) {
    for (const { topic, regexes } of TOPIC_KEYWORD_REGEXES) {
      // Require at least 2 keyword hits if classifying from full_text to avoid
      // single-mention false positives. Title alone needs only 1.
      if (regexes.some(re => re.test(titleText))) { topics.add(topic); continue }
      if (corpus) {
        let hits = 0
        for (const re of regexes) {
          if (re.test(corpus)) hits++
          if (hits >= 2) { topics.add(topic); break }
        }
      }
    }
  }

  return [...topics]
}

// ─── Status normalization ──────────────────────────────────────────────────
// Lives in ./billStatus.js so the sync, the API responses and the homepage
// badges all derive a bill's stage the same way. Re-exported below for the
// scripts that import it from here.

// ─── Congress.gov sync ─────────────────────────────────────────────────────
// Free API, rate limit ~80/min. We pace at 1 req/sec to be safe.

// When the last daily_sync that finished began, in ms. NaN when there is none
// or job_runs can't say.
async function lastGoodSync(supabase) {
  try {
    const { data, error } = await supabase
      .from('job_runs')
      .select('started_at')
      .eq('job_name', 'daily_sync')
      .eq('status', 'ok')
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (error) throw new Error(error.message)
    return Date.parse(data?.started_at)
  } catch (err) {
    console.warn("[sync] Can't read the last good run, listing as far back as allowed:", err.message)
    return NaN
  }
}

// The date the nightly federal list starts from: a day before the last
// daily_sync that finished, so a failed or interrupted night is made up by the
// next good one. 14 days at most, and when job_runs can't say.
const CONGRESS_CATCH_UP_DAYS = 14
async function congressSyncSince(supabase, now = Date.now()) {
  const earliest = now - CONGRESS_CATCH_UP_DAYS * 86400000
  const lastOk = await lastGoodSync(supabase)
  return new Date(Math.max(earliest, (lastOk || 0) - 86400000)).toISOString().slice(0, 10)
}

// The topics/subjects part of a federal metadata upsert. The bill list carries
// no subject tags, so it can only offer topics guessed from the title. Once a
// bill has text, its stored topics may come from that text ("SAVE Act" says
// nothing by itself), so they are kept: {} leaves both columns alone. A row
// without text has only ever had title topics, so those are worked out again.
// stored is undefined for a new bill, null when the stored rows couldn't be
// read; then nothing is risked, and a new bill gets topics with its text.
function congressTopicColumns(bill, stored) {
  if (stored === null || (stored?.topics?.length && stored.text_word_count)) return {}
  const subjects = bill.subjects?.legislativeSubjects?.map(s => s.name) || []
  return {
    subjects,
    topics: classifyTopics([bill.policyArea?.name, ...subjects].filter(Boolean), bill.title),
  }
}

// The same for Open States, from the day of the last good run itself: on a
// normal night that is yesterday. 3 days at most, because every extra day
// costs pages of its daily quota.
const OPENSTATES_CATCH_UP_DAYS = 3
async function openStatesSyncSince(supabase, now = Date.now()) {
  const earliest = now - OPENSTATES_CATCH_UP_DAYS * 86400000
  const lastOk = await lastGoodSync(supabase)
  // Yesterday at the latest, however recent the last good run is.
  return new Date(Math.min(now - 86400000, Math.max(earliest, lastOk || 0))).toISOString().slice(0, 10)
}

// Throws when a list page fails, after the text and summary phases have run.
async function syncCongressGov(supabase, congressApiKey, options = {}) {
  const { since, congress = 119, onProgress, metadataOnly = false } = options
  const BASE = 'https://api.congress.gov/v3'
  const headers = { 'X-Api-Key': congressApiKey }
  let totalSynced = 0
  let totalCalls = 0

  const sinceDate = since || new Date(Date.now() - 86400000).toISOString().slice(0, 10)
  console.log(`[sync:congress] Starting federal sync since ${sinceDate}, congress=${congress}`)

  // Fetch recently updated bills (paginate until we hit bills older than sinceDate)
  let offset = 0
  const limit = 250
  let done = false
  let listError = null

  while (!done) {
    const url = `${BASE}/bill/${congress}?offset=${offset}&limit=${limit}&sort=updateDate+desc&format=json`
    const resp = await fetch(url, { headers })
    totalCalls++

    if (!resp.ok) {
      listError = new Error(`Congress.gov bill list: HTTP ${resp.status} at offset ${offset} (congress ${congress})`)
      console.error(`[sync:congress] ${listError.message}`)
      break
    }

    const data = await resp.json()
    const bills = data.bills || []

    if (!bills.length) break

    // Stages already stored for this page, so a procedural latest action
    // ("Held at the desk") can't drag a bill back from "passed" to
    // "introduced", and topics, so better ones aren't replaced by a guess
    // from the title. One read per page of 250; on error, stages sync as
    // before and topics are left alone.
    let stored = new Map()
    try {
      const ids = bills.map(b => `${congress}-${b.type?.toLowerCase() || ''}-${b.number}`)
      const { data: existing, error } = await supabase
        .from('bills')
        .select('congress_bill_id, status_stage, topics, text_word_count')
        .in('congress_bill_id', ids)
      if (error) throw new Error(error.message)
      for (const r of existing || []) stored.set(r.congress_bill_id, r)
    } catch (err) {
      stored = null
      console.warn('[sync:congress] stored-row lookup failed, stages may regress this run:', err.message)
    }

    for (const bill of bills) {
      // Stop if we've gone past our since date
      if (bill.updateDate && bill.updateDate < sinceDate) {
        done = true
        break
      }

      const billType = bill.type?.toLowerCase() || ''
      const billNumber = bill.number
      const congressBillId = `${congress}-${billType}-${billNumber}`

      // Upsert bill metadata
      const row = {
        congress_bill_id: congressBillId,
        jurisdiction: 'US',
        session: String(congress),
        bill_type: billType,
        bill_number: billNumber,
        title: bill.title || '',
        status: bill.latestAction?.text || '',
        // Never moves backward (see laterStage); origin chamber lets "Passed
        // Senate" count as the second chamber for a House bill.
        status_stage: laterStage(stored?.get(congressBillId)?.status_stage, normalizeStatus('', bill.latestAction?.text, bill.originChamber || billType)),
        latest_action: bill.latestAction?.text || null,
        latest_action_date: bill.latestAction?.actionDate || null,
        origin_chamber: bill.originChamber || null,
        url: bill.url || federalBillUrl(congress, billType, billNumber),
        // Rows may differ in shape here because each is its own request.
        ...congressTopicColumns(bill, stored && stored.get(congressBillId)),
        source: 'congress_gov',
        updated_at: bill.updateDate || new Date().toISOString(),
        synced_at: new Date().toISOString(),
      }

      const { error } = await supabase
        .from('bills')
        .upsert(row, { onConflict: 'congress_bill_id' })

      if (error) {
        console.error(`[sync:congress] Upsert error for ${congressBillId}:`, error.message)
      } else {
        totalSynced++
      }
    }

    offset += limit
    if (onProgress) onProgress({ phase: 'congress_gov', synced: totalSynced, calls: totalCalls })

    // Rate limit: 1 req/sec
    await sleep(1000)
  }

  // Text and summary phases below aren't scoped to one Congress, so a second
  // pass in the same run only needs the list above.
  if (metadataOnly && listError) throw listError
  if (metadataOnly) return { synced: totalSynced, calls: totalCalls }

  // Phase 2: Fetch text for bills that don't have it yet
  const { data: needText } = await supabase
    .from('bills')
    .select('id, congress_bill_id, bill_type, bill_number, session, title, subjects, topics')
    .eq('jurisdiction', 'US')
    .is('full_text', null)
    .order('updated_at', { ascending: false })
    .limit(500) // Congress.gov is unlimited — pull aggressively per run

  if (needText?.length) {
    console.log(`[sync:congress] Fetching text for ${needText.length} bills`)
    for (const bill of needText) {
      try {
        const textUrl = `${BASE}/bill/${bill.session}/${bill.bill_type}/${bill.bill_number}/text?format=json`
        const textResp = await fetch(textUrl, { headers })
        totalCalls++

        if (textResp.ok) {
          const textData = await textResp.json()
          const versions = textData.textVersions || []
          // Get the latest version
          const latest = versions[0]
          if (latest) {
            // Congress.gov provides formatted text URL — fetch plain text
            const txtFormat = latest.formats?.find(f => f.type === 'Formatted Text')
            let fullText = null
            let wordCount = 0

            if (txtFormat?.url) {
              const txtResp = await fetch(txtFormat.url, { headers })
              totalCalls++
              if (txtResp.ok) {
                fullText = await txtResp.text()
                // Strip HTML tags if present
                fullText = fullText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
                wordCount = fullText.split(/\s+/).length
              }
              await sleep(1000)
            }

            await supabase
              .from('bills')
              .update({
                full_text: fullText,
                text_word_count: wordCount,
                text_version: latest.type || 'Unknown',
                structured_excerpt: fullText ? extractStructuredExcerpt(fullText) : null,
                section_topic_scores: fullText ? computeSectionTopicScores(fullText) : null,
                ...(fullText ? topicsOnTextLanded(bill, fullText) : {}),
                synced_at: new Date().toISOString(),
                // Just checked, so refreshHotBillTexts needn't tonight.
                ...(fullText ? { text_refreshed_at: new Date().toISOString() } : {}),
              })
              .eq('id', bill.id)
          }
        }
        await sleep(1000) // Rate limit
      } catch (err) {
        console.error(`[sync:congress] Text fetch error for ${bill.congress_bill_id}:`, err.message)
      }
    }
  }

  // Phase 3: CRS summaries. Missing ones, and stored ones Congress.gov may
  // have replaced since.
  //
  // This used to fill NULLs only, so a summary was written once and never
  // revisited. HR 2347 kept the CRS of its introduced text (a tax exclusion)
  // after the Senate passed a whole substitute and CRS published a "Passed
  // Senate" summary of the new bill. Now a stored summary is re-checked when
  // the bill is likely to have a newer one:
  //   • its stored text is a chamber's amendment ("Engrossed Amendment
  //     Senate/House"), the whole-substitute case, or
  //   • it moved in the last 7 days (updated_at is Congress.gov's updateDate)
  //     and its text is past the introduced version.
  // A summary is written only when Congress.gov's newest one differs and
  // doesn't itself describe text the bill replaced (crsSummaryIsStale).
  const { data: needSummary } = await supabase
    .from('bills')
    .select('id, congress_bill_id, bill_type, bill_number, session')
    .eq('jurisdiction', 'US')
    .is('crs_summary', null)
    .not('full_text', 'is', null) // Only for bills we already have text for
    .order('updated_at', { ascending: false })
    .limit(200)

  const refreshCols = 'id, congress_bill_id, bill_type, bill_number, session, crs_summary, text_version'
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString()
  const [{ data: amended }, { data: recent }] = await Promise.all([
    supabase.from('bills').select(refreshCols)
      .eq('jurisdiction', 'US')
      .not('crs_summary', 'is', null)
      .ilike('text_version', 'engrossed amendment%')
      .order('updated_at', { ascending: false })
      .limit(50),
    supabase.from('bills').select(refreshCols)
      .eq('jurisdiction', 'US')
      .not('crs_summary', 'is', null)
      .not('text_version', 'is', null)
      .not('text_version', 'ilike', 'introduced%')
      .gte('updated_at', weekAgo)
      .order('updated_at', { ascending: false })
      .limit(100),
  ])
  const refreshById = new Map()
  for (const b of [...(amended || []), ...(recent || [])]) refreshById.set(b.id, b)
  const summaryJobs = [
    ...(needSummary || []).map(b => ({ ...b, refresh: false })),
    ...[...refreshById.values()].map(b => ({ ...b, refresh: true })),
  ]

  if (summaryJobs.length) {
    console.log(`[sync:congress] Fetching summaries for ${needSummary?.length || 0} missing + ${refreshById.size} to re-check`)
    let refreshed = 0
    for (const bill of summaryJobs) {
      try {
        const sumUrl = `${BASE}/bill/${bill.session}/${bill.bill_type}/${bill.bill_number}/summaries?format=json`
        const sumResp = await fetch(sumUrl, { headers })
        totalCalls++

        if (sumResp.ok) {
          const sumData = await sumResp.json()
          const latest = latestCongressSummary(sumData.summaries)
          if (latest?.text && (!bill.refresh || latest.text !== cleanSummaryText(bill.crs_summary))) {
            let write = true
            if (bill.refresh) {
              // Only the re-check pass pays for the text read, and only when
              // there is a different summary to consider.
              const { data: t } = await supabase.from('bills').select('full_text').eq('id', bill.id).maybeSingle()
              write = !crsSummaryIsStale({ crsSummary: latest.text, text: t?.full_text, billType: bill.bill_type })
            }
            if (write) {
              await supabase
                .from('bills')
                .update({ crs_summary: latest.text, synced_at: new Date().toISOString() })
                .eq('id', bill.id)
              if (bill.refresh) {
                refreshed++
                console.log(`[sync:congress] ${bill.congress_bill_id}: CRS summary replaced with the ${latest.actionDesc || 'latest'} version (${latest.actionDate || 'undated'})`)
              }
            }
          }
        }
        await sleep(1000)
      } catch (err) {
        console.error(`[sync:congress] Summary fetch error for ${bill.congress_bill_id}:`, err.message)
      }
    }
    if (refreshById.size) console.log(`[sync:congress] ${refreshed} stored CRS summaries replaced`)
  }

  console.log(`[sync:congress] Done: ${totalSynced} bills synced, ${totalCalls} API calls`)
  if (listError) throw listError
  return { synced: totalSynced, calls: totalCalls }
}

// ─── Open States sync ──────────────────────────────────────────────────────
// 1,000 calls/day, 40/min. REST API v3 — paginated GET /bills endpoint.

const OPENSTATES_BASE = 'https://v3.openstates.org'

// Map of state codes to state names (Open States v3 uses full names for jurisdiction param)
const STATE_NAMES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas',
  CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho',
  IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas',
  KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma',
  OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
  SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia',
  WI: 'Wisconsin', WY: 'Wyoming', DC: 'District of Columbia',
}

// Every stored row with a type and number on this page of Open States results,
// in one read. On error, none: the page syncs as if nothing was stored.
async function readStoredStateRows(supabase, state, bills) {
  const ids = bills.map(b => b.identifier?.match(/^([A-Z]+)\s*(\d+)$/i)).filter(Boolean)
  if (!ids.length) return []
  const { data, error } = await supabase
    .from('bills')
    .select('id, openstates_id, legiscan_bill_id, source, session, title, bill_type, bill_number, status_stage')
    .eq('jurisdiction', state)
    .in('bill_type', [...new Set(ids.map(m => m[1].toLowerCase()))])
    .in('bill_number', [...new Set(ids.map(m => parseInt(m[2], 10)))])
  if (error) console.warn(`[sync:openstates] ${state}: stored-row lookup failed, duplicates possible this page:`, error.message)
  return data || []
}

async function syncOpenStates(supabase, apiKey, options = {}) {
  const { since, states, onProgress } = options
  const sinceDate = since || new Date(Date.now() - 86400000).toISOString().slice(0, 10)
  const statesToSync = states || Object.keys(STATE_NAMES)
  let totalSynced = 0
  let totalCalls = 0
  // State → why its list stopped early (spent quota, API error, timeout).
  const failedStates = {}

  console.log(`[sync:openstates] Starting state sync for ${statesToSync.length} states since ${sinceDate}`)

  for (const stateCode of statesToSync) {
    const stateName = STATE_NAMES[stateCode]
    if (!stateName) continue

    try {
      let page = 1
      let hasMore = true

      while (hasMore) {
        // include=versions is free on the list endpoint and lets us skip bills
        // that have no text URLs at all — preventing tens of thousands of
        // metadata-only state-bill rows that the feed can never surface.
        // URLSearchParams can't express repeated keys via the object form, so
        // we append twice.
        const params = new URLSearchParams({
          jurisdiction: stateName,
          updated_since: sinceDate,
          per_page: '20',
          page: String(page),
          apikey: apiKey,
        })
        params.append('include', 'sponsorships')
        params.append('include', 'versions')

        const resp = await fetch(`${OPENSTATES_BASE}/bills?${params}`)
        totalCalls++

        if (!resp.ok) {
          const errText = await resp.text()
          console.error(`[sync:openstates] API error for ${stateCode}: ${resp.status} ${errText.slice(0, 200)}`)
          failedStates[stateCode] = `HTTP ${resp.status}`
          break
        }

        const data = await resp.json()
        const bills = data.results || []
        const pagination = data.pagination || {}
        let pageSkipped = 0
        const stored = await readStoredStateRows(supabase, stateCode, bills)

        for (const bill of bills) {
          // Parse bill identifier (e.g., "HB 1234", "SB 42", "AB 2447")
          const match = bill.identifier?.match(/^([A-Z]+)\s*(\d+)$/i)
          if (!match) continue

          // Skip bills with no text versions at all. These can't ever become
          // feed-eligible (the ranker requires full_text), so ingesting them
          // just wastes DB rows and backfill quota. When Open States later
          // attaches a version, updated_at will bump and we'll re-encounter
          // the bill on the next sync.
          const versions = bill.versions || []
          const hasAnyLink = versions.some(v => (v.links || []).some(l => l.url))
          if (!hasAnyLink) {
            pageSkipped++
            continue
          }

          const billType = match[1].toLowerCase()
          const billNumber = parseInt(match[2], 10)
          const session = bill.session || ''
          const subjects = bill.subject || []
          const sponsors = (bill.sponsorships || []).map(s => s.name)

          const row = {
            openstates_id: bill.id,
            jurisdiction: stateCode,
            session,
            bill_type: billType,
            bill_number: billNumber,
            title: bill.title || '',
            status: bill.latest_action_description || '',
            status_stage: normalizeStatus(bill.classification?.[0] || '', bill.latest_action_description, null, stateCode),
            latest_action: bill.latest_action_description || null,
            latest_action_date: bill.latest_action_date || null,
            origin_chamber: bill.from_organization?.classification === 'upper' ? 'Senate' : 'House',
            url: bill.openstates_url || null,
            subjects,
            topics: classifyTopics(subjects, bill.title),
            sponsors,
            source: 'openstates',
            updated_at: bill.updated_at || new Date().toISOString(),
            synced_at: new Date().toISOString(),
          }

          // LegiScan may have stored this bill first, under another wording of
          // the session ("2027 Regular Session" for "2027"). Update that row
          // instead of adding a second one.
          const own = stored.find(r => r.openstates_id === bill.id)
          const twins = own ? [] : stored.filter(r => r.openstates_id == null &&
            r.bill_type === billType && Number(r.bill_number) === billNumber && isSameStateBill(row, r))
          const twin = twins.length === 1 ? twins[0] : null
          const shared = twin || (own?.legiscan_bill_id != null ? own : null)
          if (shared) {
            // A row LegiScan also feeds keeps its session, which is part of the
            // bill page's address, and whatever Open States has no better value for.
            row.session = shared.session || session
            row.status_stage = laterStage(shared.status_stage, row.status_stage)
            if (!row.topics.length) delete row.topics
          }

          const { error } = twin
            ? await supabase.from('bills').update(row).eq('id', twin.id)
            : await supabase.from('bills').upsert(row, { onConflict: 'openstates_id' })
          if (twin && !error) twin.openstates_id = bill.id

          if (error) {
            if (error.code === '23505' && !twin) {
              await supabase
                .from('bills')
                .update(row)
                .eq('jurisdiction', stateCode)
                .eq('session', session)
                .eq('bill_type', billType)
                .eq('bill_number', billNumber)
            } else {
              console.error(`[sync:openstates] Upsert error for ${stateCode} ${bill.identifier}:`, error.message)
            }
          } else {
            totalSynced++
          }
        }

        if (pageSkipped) {
          console.log(`[sync:openstates] ${stateCode} p${page}: skipped ${pageSkipped} bills with no version links`)
        }

        hasMore = page < pagination.max_page
        page++

        // Rate limit: stay well under 40/min (1.5s between calls)
        await sleep(1500)
      }

      if (onProgress) onProgress({ phase: 'openstates', state: stateCode, synced: totalSynced, calls: totalCalls })

    } catch (err) {
      console.error(`[sync:openstates] Error syncing ${stateCode}:`, err.message)
      failedStates[stateCode] = String(err.message).slice(0, 200)
    }
  }

  const failed = Object.keys(failedStates)
  console.log(`[sync:openstates] Done: ${totalSynced} bills synced across ${statesToSync.length} states, ${totalCalls} API calls${failed.length ? `, incomplete: ${failed.join(', ')}` : ''}`)
  return { synced: totalSynced, calls: totalCalls, failedStates }
}

// ─── LegiScan bulk catalog sync ─────────────────────────────────────────────
// Ingests the full bill catalog for a session via one getMasterList call per
// state. Our Open States sync uses updated_since=yesterday and misses bills
// that haven't had recent activity — leaving MA at 284/8,424 (3%) coverage
// until this was added. LegiScan returns the entire session's bill list in
// one call (~1MB JSON for MA, ~30 fields per bill inc. bill_id, number,
// title, status, latest_action, change_hash). No auth beyond the API key,
// and the free tier's 30k queries/month covers all 50 states daily at a
// negligible 1,500/month.
//
// Dedup strategy: see createCatalogMatcher. Bill numbers restart every session,
// so type + number alone never identifies a bill. An existing row's enrichment
// (full_text, openstates_id, topics, subjects, sponsors) is preserved —
// updates only touch the LegiScan-sourced fields.

// Some states store session in a format our synthesizers expect (MA:"194th",
// TN:"114"). LegiScan's session_name is richer ("194th General Court"); we
// normalize to match existing rows + keep synthesizers working.
const LEGISCAN_SESSION_NORMALIZERS = {
  MA: (info) => info.session_name?.match(/^(\d+(?:st|nd|rd|th))/)?.[1] || info.session_name,
  IL: (info) => info.session_name?.match(/^(\d+(?:st|nd|rd|th))/)?.[1] || info.session_name,
  TN: (info) => String(info.session_name?.match(/^(\d+)/)?.[1] || info.year_start),
  NE: (info) => String(info.session_name?.match(/^(\d+)/)?.[1] || info.year_start),
  IA: (info) => `${info.year_start}-${info.year_end}`,
  NY: (info) => `${info.year_start}-${info.year_end}`,
  WI: (info) => String(info.year_start),
  CT: (info) => String(info.year_end || info.year_start),
  RI: (info) => String(info.year_end || info.year_start),
}

function normalizeLegiScanSession(sessionInfo, state) {
  const fn = LEGISCAN_SESSION_NORMALIZERS[state]
  if (fn) return fn(sessionInfo)
  return sessionInfo.session_title || sessionInfo.session_name || String(sessionInfo.session_id)
}

function parseLegiScanBillNumber(number) {
  const s = String(number || '').trim()
  // Standard: "HB1", "AB 74", "ACR200" — common 46-state format.
  const m = s.match(/^([A-Z]+)\s*(\d+)$/)
  if (m) return { type: m[1].toLowerCase(), number: parseInt(m[2], 10) }
  // DC: "B26-0001" — type + 2-digit council + hyphen + 4-digit number.
  // Drop the council prefix; our session column carries that info already.
  const dc = s.match(/^([A-Z]+)\d{2}-(\d+)$/)
  if (dc) return { type: dc[1].toLowerCase(), number: parseInt(dc[2], 10) }
  // Amendment/variant suffix ("LB13A", "AB74A"): letter-suffixed duplicates
  // of base bills. Silently skip — the base bill is already in the catalog
  // and ingesting duplicates would trigger UNIQUE(bill_type, bill_number).
  return { type: null, number: null }
}

// LegiScan occasionally emits "0000-00-00" for unset dates (seen in TX
// masterlist). Postgres rejects that as out-of-range; treat it as null.
function sanitizeLegiScanDate(d) {
  if (!d || d === '0000-00-00') return null
  return d
}

// States whose session strings count legislatures ("194th", "114", "89R")
// instead of naming years: the number of the two-year legislature that began
// in 2025 (New Jersey: 2026).
const LEGISLATURE_BEGUN_2025 = {
  AK: 34, AZ: 57, DC: 26, DE: 153, IL: 104, MA: 194, ME: 132, ND: 69,
  NE: 109, NV: 83, OH: 136, TN: 114, TX: 89, NJ: 222,
}
const SPECIAL_WORDS = '(?:special|extraordinary|called)'
const ORDINAL_WORDS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth']

// "1st Special Session", "Special Session 1", "First Extraordinary" → 1
function specialSessionNumber(text) {
  const digits = text.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)\\s+${SPECIAL_WORDS}`))
    || text.match(new RegExp(`${SPECIAL_WORDS}(?:\\s+session)?\\s+(\\d{1,2})\\b`))
  if (digits) return Number(digits[1])
  const word = text.match(new RegExp(`\\b(${ORDINAL_WORDS.join('|')})\\s+${SPECIAL_WORDS}`))
  return word ? ORDINAL_WORDS.indexOf(word[1]) + 1 : null
}

/**
 * Read a stored bills.session string, in either source's format, as
 * { start, end, special, specialNumber }. Returns null for any string it
 * can't fully account for; callers must treat null as "unknown".
 */
function parseSessionString(session, state) {
  const s = String(session ?? '').toLowerCase().trim()
  let start, end, rest
  const pair = s.match(/^((?:19|20)\d{2})[-_/ ]?(\d{4}|\d{2})(?!\d)/)
  const pairEnd = pair && (pair[2].length === 2 ? Number(pair[1].slice(0, 2) + pair[2]) : Number(pair[2]))
  const single = s.match(/^(?:19|20)\d{2}/)
  if (pair && pairEnd === Number(pair[1]) + 1) {
    start = Number(pair[1])
    end = pairEnd
    rest = s.slice(pair[0].length)
  } else if (single) {
    start = end = Number(single[0])
    rest = s.slice(4)
  } else {
    const base = LEGISLATURE_BEGUN_2025[state]
    // Texas appends the called session: "892" is the 89th's 2nd, not the 892nd.
    const m = base && s.match(state === 'TX' ? /^(\d{2})(?:st|nd|rd|th)?/ : /^(\d{2,3})(?:st|nd|rd|th)?(?!\d)/)
    if (!m) return null
    start = (state === 'NJ' ? 2026 : 2025) + 2 * (Number(m[1]) - base)
    end = start + 1
    if (start < 1990 || start > 2100) return null
    rest = s.slice(m[0].length)
    if (state === 'TX' && /^\d$/.test(rest)) return { start, end, special: true, specialNumber: Number(rest) }
    const az = state === 'AZ' && rest.match(/^-([12])(?:st|nd)-regular$/)
    if (az) return { start: start + Number(az[1]) - 1, end: start + Number(az[1]) - 1, special: false, specialNumber: null }
  }
  rest = rest.replace(/[^a-z0-9]+/g, ' ').trim()

  // Compact codes: "2025S1", "20261E", "2026SS", "114S1".
  const code = rest.match(/^(\d?)(?:ss|es|s|e|x)(\d?)$/)
  if (code) return { start, end, special: true, specialNumber: Number(code[1] || code[2]) || null }
  // Florida letters its special sessions: "2026A" to "2026F".
  if (state === 'FL' && /^[a-l]$/.test(rest)) return { start, end, special: true, specialNumber: null }
  if (new RegExp(`\\b${SPECIAL_WORDS}\\b`).test(rest)) {
    return { start, end, special: true, specialNumber: specialSessionNumber(rest) }
  }
  const regular = rest.split(' ').every(w =>
    /^(?:|r|rs|r1|regular|session|legislature|legislative|general|assembly|court|council|period|\d(?:st|nd))$/.test(w)
    || (state === 'CO' && w === 'a')
    || (state === 'AR' && /^(?:f|fiscal)$/.test(w))
    || (state === 'WY' && w === 'budget')) // its regular session in even years
  return regular ? { start, end, special: false, specialNumber: null } : null
}

// A LegiScan session object in the same shape as parseSessionString.
function describeLegiScanSession(info) {
  const names = `${info.session_title || ''} | ${info.session_name || ''}`.toLowerCase()
  const start = Number(info.year_start)
  return {
    start,
    end: Number(info.year_end) || start,
    special: Number(info.special) === 1 || new RegExp(`\\b${SPECIAL_WORDS}\\b`).test(names),
    specialNumber: specialSessionNumber(names),
  }
}

/**
 * True only when a stored session string clearly names this LegiScan session
 * (see sessionsMatch).
 */
function isSameSession(storedSession, sessionInfo, state) {
  return sessionsMatch(parseSessionString(storedSession, state), describeLegiScanSession(sessionInfo))
}

// Two parsed sessions are one when one's years contain the other's (sources
// disagree on "2025" vs "2025-2026") and both are regular, or both are the same
// numbered special session. An unreadable session matches nothing.
function sessionsMatch(a, b) {
  if (!a || !b?.start) return false
  const contained = (a.start >= b.start && a.end <= b.end) || (b.start >= a.start && b.end <= a.end)
  if (!contained || a.special !== b.special) return false
  return !a.special || (a.specialNumber != null && a.specialNumber === b.specialNumber)
}

/**
 * Decides which stored row, if any, a masterlist bill belongs to. No I/O.
 * `existing` must be every stored row for the state. Returns
 * match(type, number, legiscanBillId) → { action, row }:
 *
 *   reuse   update `row`. Either it already carries this legiscan_bill_id
 *           (whatever its session string says), or it has no LegiScan id yet
 *           (Open States-only) and its session is this one, by exact string or
 *           by isSameSession ("194th" vs "194th General Court").
 *   insert  no stored row is this bill.
 *   skip    the natural key (state, session, type, number) is held by a
 *           different bill, so neither writing over it nor inserting is safe.
 *
 * A LegiScan bill_id is one bill in one session, so a row carrying a different
 * id is never reused. Each id and each type+number is handed out once per
 * matcher, so a batch can't collide with itself either.
 */
function createCatalogMatcher(existing, { session, sessionInfo, state }) {
  const byLegiscanId = new Map()
  const byNumber = new Map()
  for (const row of existing) {
    if (row.legiscan_bill_id != null) byLegiscanId.set(Number(row.legiscan_bill_id), row)
    const nat = `${row.bill_type}-${row.bill_number}`
    if (!byNumber.has(nat)) byNumber.set(nat, [])
    byNumber.get(nat).push(row)
  }
  const seenIds = new Set()
  const seenNumbers = new Set()

  return (type, number, legiscanBillId) => {
    const id = Number(legiscanBillId)
    const nat = `${type}-${number}`
    if (seenIds.has(id)) return { action: 'skip', row: null }
    seenIds.add(id)
    const repeated = seenNumbers.has(nat)
    seenNumbers.add(nat)

    // Includes rows the old number-only match overwrote, which hold this id
    // under last session's string: a second row with the id can't exist, so
    // they stay the bill's row until scripts/repair-session-overwrites.mjs.
    const own = byLegiscanId.get(id)
    if (own) return { action: 'reuse', row: own }
    if (repeated) return { action: 'skip', row: null }

    const candidates = byNumber.get(nat) || []
    const exact = candidates.find(r => r.session === session)
    if (exact) {
      // Some normalizers drop the "special" part ("114th 1st Extraordinary" →
      // "114"), so the same string can still be the regular session's bill.
      const lossy = describeLegiScanSession(sessionInfo).special
        && parseSessionString(exact.session, state)?.special === false
      return { action: exact.legiscan_bill_id == null && !lossy ? 'reuse' : 'skip', row: exact }
    }
    const sameSession = candidates.find(r => r.legiscan_bill_id == null && isSameSession(r.session, sessionInfo, state))
    return sameSession ? { action: 'reuse', row: sameSession } : { action: 'insert', row: null }
  }
}

// Rows grouped so that every row in a group has exactly the same columns.
function groupBySameColumns(rows) {
  const groups = new Map()
  for (const row of rows) {
    const shape = Object.keys(row).sort().join(',')
    if (!groups.has(shape)) groups.set(shape, [])
    groups.get(shape).push(row)
  }
  return [...groups.values()]
}

// A row whose bill changed after its text was fetched keeps that text, and
// text_fetch_last_error starts with this and the date of the first change. The
// other syncs leave that column alone and storing new text clears it.
const OUTDATED_TEXT = 'outdated since '
const OUTDATED_TEXT_MAX_DAYS = 14
const isTextOutdated = row => !!row.text_fetch_last_error?.startsWith(OUTDATED_TEXT)
const outdatedMark = (time = Date.now()) => OUTDATED_TEXT + new Date(time).toISOString().slice(0, 10)

// Rows without text need no mark, and one already marked keeps its first date.
async function markTextOutdated(supabase, ids) {
  for (let i = 0; i < ids.length; i += 100) {
    const { error } = await supabase
      .from('bills')
      .update({ text_fetch_last_error: outdatedMark() })
      .in('id', ids.slice(i, i + 100))
      .not('full_text', 'is', null)
      .or(`text_fetch_last_error.is.null,text_fetch_last_error.not.like."${OUTDATED_TEXT}%"`)
    if (error) throw new Error(`marking outdated text failed: ${error.message}`)
  }
}

// Old text isn't served for good: after `maxAttempts` failed fetches, or
// OUTDATED_TEXT_MAX_DAYS after the change, it is cleared and the bill waits
// with the other textless ones.
async function clearExpiredText(supabase, maxAttempts) {
  const expired = [
    q => q.gte('text_fetch_attempts', maxAttempts),
    q => q.lt('text_fetch_last_error', outdatedMark(Date.now() - OUTDATED_TEXT_MAX_DAYS * 86400000)),
  ]
  for (const where of expired) {
    const { error } = await where(supabase
      .from('bills')
      .update({ full_text: null, text_fetch_last_error: 'outdated text cleared' })
      .like('text_fetch_last_error', `${OUTDATED_TEXT}%`))
    if (error) console.error('[backfill:text] Clearing expired text failed:', error.message)
  }
}

async function syncLegiScanCatalog(supabase, apiKey, options = {}) {
  const { states = [] } = options
  if (!apiKey) {
    console.warn('[legiscan-catalog] No LEGISCAN_API_KEY configured')
    return { totalNew: 0, totalUpdated: 0, totalTextInvalidated: 0 }
  }

  let totalNew = 0
  let totalUpdated = 0
  let totalTextInvalidated = 0

  for (const state of states) {
    try {
      console.log(`[legiscan-catalog] ${state}: fetching getMasterList`)
      const url = `https://api.legiscan.com/?key=${apiKey}&op=getMasterList&state=${state}`
      const resp = await legiscanFetch(url, { timeoutMs: 30000 })
      if (!resp.ok) {
        console.error(`[legiscan-catalog] ${state}: HTTP ${resp.status}`)
        continue
      }
      const json = await resp.json()
      if (json.status !== 'OK' || !json.masterlist) {
        console.error(`[legiscan-catalog] ${state}: ${JSON.stringify(json).slice(0,200)}`)
        continue
      }

      const sessionInfo = json.masterlist.session
      // Stale-session safeguard. getMasterList with no session param returns
      // what LegiScan calls "current", which for biennial states between
      // regular sessions is the most-recently-adjourned one. Without this
      // guard, an 2026-04-20 run imports 12k+ TX bills from the 2025 session
      // that ended in June — real bills, but not fresh, and we'd re-import
      // them every day forever.
      //
      // Skip if the session ended before last year. One that LegiScan flags as
      // adjourned sine die gets the shorter quiet limit below: governors sign
      // bills for weeks after adjournment, and this response has the results.
      const nowYear = new Date().getUTCFullYear()
      if (sessionInfo.year_end && sessionInfo.year_end < nowYear - 1) {
        console.log(`[legiscan-catalog] ${state}: skipping — session "${sessionInfo.session_name}" is closed (sine_die=${sessionInfo.sine_die}, year_end=${sessionInfo.year_end})`)
        continue
      }
      const session = normalizeLegiScanSession(sessionInfo, state)
      const lsBills = Object.entries(json.masterlist)
        .filter(([k]) => k !== 'session')
        .map(([, b]) => b)
        .filter(b => b && b.bill_id)

      // Second staleness guard: biennial states (TX, ND, MT) keep sine_die=0
      // through the off-year, so the flag alone lets adjourned sessions
      // through. Check the newest last_action_date in the masterlist — if
      // every bill has been quiet for 90+ days, the session is effectively
      // closed even if LegiScan hasn't flipped the flag yet. Active
      // legislatures show action within a couple weeks; TX/ND last acted
      // 300+ days ago when this guard was added.
      //
      // After sine die the limit is 30 days, and only actions up to today
      // count: a law's future effective date isn't activity.
      const adjourned = Number(sessionInfo.sine_die) === 1
      const STALE_DAYS = adjourned ? 30 : 90
      const todayIso = new Date().toISOString().slice(0, 10)
      const actionDates = lsBills
        .map(b => b.last_action_date)
        .filter(d => d && d !== '0000-00-00' && !(adjourned && d > todayIso))
        .sort()
      const newestAction = actionDates[actionDates.length - 1]
      if (adjourned && !newestAction) {
        console.log(`[legiscan-catalog] ${state}: skipping — session "${sessionInfo.session_name}" is closed (sine_die=1, no dated actions)`)
        continue
      }
      if (newestAction) {
        const daysSince = Math.floor((Date.now() - new Date(newestAction).getTime()) / 86400000)
        if (daysSince > STALE_DAYS) {
          console.log(`[legiscan-catalog] ${state}: skipping — session "${sessionInfo.session_name}" has no activity in ${daysSince}d (newest action ${newestAction}, sine_die=${sessionInfo.sine_die})`)
          continue
        }
      }

      // Read every stored row for the state to dedupe against. Supabase caps
      // single SELECTs at 1000 rows silently, so paginate; the order keeps
      // pages from overlapping or dropping rows. A partial read would look
      // like missing bills and insert duplicates, so it aborts the state.
      const existing = []
      const PAGE = 1000
      for (let from = 0; ; from += PAGE) {
        const { data: page = [], error } = await supabase
          .from('bills')
          .select('id, bill_type, bill_number, session, legiscan_bill_id, change_hash, source, origin_chamber, status_stage')
          .eq('jurisdiction', state)
          .order('id')
          .range(from, from + PAGE - 1)
        if (error) throw new Error(`existing-rows read failed: ${error.message}`)
        existing.push(...page)
        if (page.length < PAGE) break
      }
      const matchRow = createCatalogMatcher(existing, { session, sessionInfo, state })

      const toInsert = []
      const toUpdate = []
      const outdatedIds = []
      let textChanges = 0
      let skipped = 0
      const nowIso = new Date().toISOString()

      for (const ls of lsBills) {
        const { type, number } = parseLegiScanBillNumber(ls.number)
        if (!type || !number) continue
        const { action, row: prev } = matchRow(type, number, ls.bill_id)
        const originChamber = prev?.origin_chamber || chamberFromBillType(type, state)
        const stage = stageFromLegiScanStatus({ status: ls.status, lastAction: ls.last_action, billType: type, originChamber, state })

        if (action === 'skip') {
          skipped++
        } else if (action === 'insert') {
          toInsert.push({
            legiscan_bill_id: ls.bill_id,
            jurisdiction: state,
            session,
            bill_type: type,
            bill_number: number,
            origin_chamber: chamberFromBillType(type, state),
            title: ls.title || '',
            description: ls.description || null,
            // Title-only for now; fetchBillText upgrades this with full-text
            // signal when text lands. Without it every LegiScan-sourced row
            // (all of NC and DC) failed the ranker's topic requirement.
            topics: classifyTopics([], ls.title || ''),
            status: ls.status != null ? String(ls.status) : null,
            status_stage: stage,
            latest_action: ls.last_action || null,
            latest_action_date: sanitizeLegiScanDate(ls.last_action_date),
            url: ls.url || null,
            change_hash: ls.change_hash || null,
            source: 'legiscan',
            synced_at: nowIso,
            updated_at: nowIso,
          })
        } else if (prev.change_hash !== ls.change_hash || !prev.legiscan_bill_id) {
          // Existing row — refresh LegiScan-sourced fields only.
          // Don't touch openstates_id, topics, subjects, sponsors.
          // Postgres' ON CONFLICT DO UPDATE still type-checks the proposed
          // INSERT row, so NOT NULL columns (jurisdiction, bill_type,
          // bill_number) must be present even for a pure update.
          //
          // Refetch policy: when change_hash differs, the stored text may be
          // an old version (amendments, substitutes, enrollment). Where the
          // nightly text step can fetch it again, the row keeps its text and
          // is marked outdated (see OUTDATED_TEXT); elsewhere (a LegiScan-only
          // row in a state with no URL synthesizer) nothing would ever replace
          // it, so it is cleared. Hash match means text is unchanged. First
          // attach (no prior change_hash) also preserves text since the null
          // isn't a real version-change signal.
          const textChanged = prev.change_hash && ls.change_hash && prev.change_hash !== ls.change_hash
          const update = {
            id: prev.id,
            jurisdiction: state,
            bill_type: prev.bill_type,
            bill_number: prev.bill_number,
            // Preserve the existing source tag so Open States-sourced rows
            // keep source='openstates' and retain hybrid-fallback access to
            // their openstates_id. LegiScan ID is additive, not a replacement.
            source: prev.source || 'legiscan',
            // On every row: a batch upsert writes NULL for a column that only
            // some of its rows carry, which would wipe stored chambers.
            origin_chamber: prev.origin_chamber || chamberFromBillType(prev.bill_type, state),
            legiscan_bill_id: ls.bill_id,
            title: ls.title || '',
            status: ls.status != null ? String(ls.status) : null,
            // Never moves backward, but LegiScan can correct a stored outcome.
            status_stage: laterStage(prev.status_stage, stage),
            latest_action: ls.last_action || null,
            latest_action_date: sanitizeLegiScanDate(ls.last_action_date),
            url: ls.url || null,
            change_hash: ls.change_hash || null,
            updated_at: nowIso,
          }
          if (textChanged) {
            textChanges++
            if (prev.source === 'openstates' || URL_SYNTHESIZERS[state]) {
              outdatedIds.push(prev.id)
            } else {
              update.full_text = null
              update.synced_at = null
            }
          }
          toUpdate.push(update)
        }
      }

      // Batch inserts
      for (let i = 0; i < toInsert.length; i += 500) {
        const chunk = toInsert.slice(i, i + 500)
        const { error } = await supabase.from('bills').insert(chunk)
        if (error) console.error(`[legiscan-catalog] ${state} insert err:`, error.message)
      }

      // Before the new hashes are stored: a mark that failed after them would
      // leave old text that nothing looks at again. A failure aborts the state,
      // and the next poll sees the same changes.
      await markTextOutdated(supabase, outdatedIds)

      // Batch updates — upsert by id preserves untouched columns, but only
      // columns NO row in the request carries: supabase-js sends the union of
      // the batch's keys and fills the gaps with NULL. Rows that reset
      // full_text must not share a request with rows that keep theirs.
      for (const rows of groupBySameColumns(toUpdate)) {
        for (let i = 0; i < rows.length; i += 500) {
          const chunk = rows.slice(i, i + 500)
          const { error } = await supabase.from('bills').upsert(chunk, { onConflict: 'id' })
          if (error) console.error(`[legiscan-catalog] ${state} update err:`, error.message)
        }
      }

      console.log(`[legiscan-catalog] ${state}: +${toInsert.length} new, ${toUpdate.length} refreshed, ${textChanges} text-invalidated, ${skipped} skipped as number conflicts (session=${session}, ${lsBills.length} LS total)`)
      totalNew += toInsert.length
      totalUpdated += toUpdate.length
      totalTextInvalidated += textChanges

      // Polite pacing: 1 LegiScan call per state per second
      await new Promise(r => setTimeout(r, 1000))
    } catch (err) {
      console.error(`[legiscan-catalog] ${state} fatal:`, err.message)
    }
  }

  return { totalNew, totalUpdated, totalTextInvalidated }
}

// ─── LegiScan text gap-fill ────────────────────────────────────────────────
// Only used for bills missing full_text after Congress.gov and Open States.
// Pace: 8/min to stay well under limits.

async function syncLegiScanTexts(supabase, apiKey, options = {}) {
  const { limit: maxBills = 80 } = options
  let totalSynced = 0
  let totalCalls = 0

  // Find bills that have no text and haven't been tried recently
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() // Don't retry within 24h
  const { data: needText } = await supabase
    .from('bills')
    .select('id, jurisdiction, bill_type, bill_number, session, legiscan_bill_id, title')
    .is('full_text', null)
    .lt('synced_at', cutoff)
    .order('updated_at', { ascending: false })
    .limit(maxBills)

  if (!needText?.length) {
    console.log('[sync:legiscan] No bills need text gap-fill')
    return { synced: 0, calls: 0 }
  }

  console.log(`[sync:legiscan] Filling text for ${needText.length} bills`)

  for (const bill of needText) {
    try {
      let billData = null

      if (bill.legiscan_bill_id) {
        // Direct fetch by LegiScan ID
        const url = `https://api.legiscan.com/?key=${apiKey}&op=getBill&id=${bill.legiscan_bill_id}`
        const resp = await legiscanFetch(url)
        totalCalls++
        if (resp.ok) {
          const data = await resp.json()
          billData = data.bill
        }
      } else {
        // Search for it
        const state = bill.jurisdiction === 'US' ? 'US' : bill.jurisdiction
        const searchTerm = `${bill.bill_type.toUpperCase()} ${bill.bill_number}`
        const url = `https://api.legiscan.com/?key=${apiKey}&op=search&state=${state}&query=${encodeURIComponent(searchTerm)}`
        const resp = await legiscanFetch(url)
        totalCalls++
        if (resp.ok) {
          const data = await resp.json()
          const results = data.searchresult ? Object.values(data.searchresult).filter(r => r.bill_id) : []
          const match = results.find(r =>
            r.bill_number?.replace(/\s/g, '').toLowerCase() === `${bill.bill_type}${bill.bill_number}`
          )
          if (match) {
            // Fetch full bill
            const billUrl = `https://api.legiscan.com/?key=${apiKey}&op=getBill&id=${match.bill_id}`
            const billResp = await legiscanFetch(billUrl)
            totalCalls++
            if (billResp.ok) {
              const billResult = await billResp.json()
              billData = billResult.bill

              // Save the LegiScan ID for future syncs
              await supabase
                .from('bills')
                .update({ legiscan_bill_id: match.bill_id })
                .eq('id', bill.id)
            }
            await sleep(7500) // Extra pause for double-call
          }
        }
      }

      if (billData?.texts?.length) {
        // Get the latest text document
        const latestText = billData.texts[billData.texts.length - 1]
        if (latestText.doc_id) {
          const textUrl = `https://api.legiscan.com/?key=${apiKey}&op=getBillText&id=${latestText.doc_id}`
          const textResp = await legiscanFetch(textUrl)
          totalCalls++
          if (textResp.ok) {
            const textData = await textResp.json()
            const doc = textData.text?.doc
            if (doc) {
              // LegiScan returns base64-encoded text
              const decoded = Buffer.from(doc, 'base64').toString('utf-8')
              // Strip HTML if present
              const cleanText = decoded.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
              const wordCount = cleanText.split(/\s+/).length

              await supabase
                .from('bills')
                .update({
                  full_text: cleanText,
                  text_word_count: wordCount,
                  text_version: latestText.type || 'Unknown',
                  structured_excerpt: extractStructuredExcerpt(cleanText),
                  section_topic_scores: computeSectionTopicScores(cleanText),
                  synced_at: new Date().toISOString(),
                })
                .eq('id', bill.id)

              totalSynced++
            }
          }
        }
      } else {
        // Mark as tried so we don't retry tomorrow
        await supabase
          .from('bills')
          .update({ synced_at: new Date().toISOString() })
          .eq('id', bill.id)
      }

      // Rate limit: 8/min = 7.5s between calls
      await sleep(7500)
    } catch (err) {
      console.error(`[sync:legiscan] Error for bill ${bill.id}:`, err.message)
    }
  }

  console.log(`[sync:legiscan] Done: ${totalSynced} texts filled, ${totalCalls} API calls`)
  return { synced: totalSynced, calls: totalCalls }
}

// ─── Main sync orchestrator ────────────────────────────────────────────────

async function runDailySync(supabase, config) {
  // LegiScan budget (10K/month) is split between:
  //   1. Daily catalog sync (one getMasterList call per state polled: nightly
  //      in session, weekly otherwise, see shouldPollStateTonight) to detect
  //      change_hash diffs on state bills — marks their text outdated so
  //      our scrapers re-run on the next backfillStateTexts pass.
  //   2. Runtime fetch when a student clicks Personalize on a search result.
  //   3. On-demand text backfill when a teacher pins a bill to a classroom.
  // See api/server.js — fetchBillTextFromLegiScan and pinBillForAssignment.
  //
  // congress: server.js passes currentFederalCongress(). Without it,
  // syncCongressGov falls back to its hard-coded default, which goes stale
  // when the 120th Congress convenes on 2027-01-03.
  const { congressApiKey, openStatesApiKey, legiscanApiKey, states, congress, previousCongress, alsoPollLegiscanStates = [] } = config
  const startTime = Date.now()
  const results = { phaseMs: {} }
  // Records how long each phase took (also when it throws), under its result key.
  const timed = async (phase, work) => {
    const phaseStart = Date.now()
    try { return await work } finally { results.phaseMs[phase] = Date.now() - phaseStart }
  }

  console.log('[sync] ═══════════════════════════════════════════════')
  console.log('[sync] Daily bill sync starting at', new Date().toISOString())
  console.log('[sync] ═══════════════════════════════════════════════')

  // Phase 1: Federal metadata + text (Congress.gov — unlimited)
  // A failed list page leaves { error } here; server.js then records the run as
  // an error, so the next night starts from before it.
  if (congressApiKey) {
    const since = await congressSyncSince(supabase)
    try {
      results.congress = await timed('congress', syncCongressGov(supabase, congressApiKey, congress ? { since, congress } : { since }))
    } catch (err) {
      console.error('[sync] Congress.gov sync failed:', err.message)
      results.congress = { error: err.message }
    }

    // Early in a new Congress the last one's bills still change (signatures),
    // and listing only the new Congress would never revisit them.
    if (previousCongress) {
      try {
        results.previousCongress = await timed('previousCongress', syncCongressGov(supabase, congressApiKey, { since, congress: previousCongress, metadataOnly: true }))
      } catch (err) {
        console.error('[sync] Previous-Congress sync failed:', err.message)
        results.previousCongress = { error: err.message }
      }
    }
  }

  // Phase 2: State metadata (Open States)
  if (openStatesApiKey) {
    try {
      results.openstates = await timed('openstates', syncOpenStates(supabase, openStatesApiKey, { states, since: await openStatesSyncSince(supabase) }))
    } catch (err) {
      console.error('[sync] Open States sync failed:', err.message)
      results.openstates = { error: err.message }
    }

    // Phase 3 (state metadata historical backfill) was removed on 2026-04-16.
    // It was a one-time bootstrap helper that re-crawled 30 days of bills for
    // every state that looked "empty" — but the emptiness check at
    // runStateBackfill (see below) used `.limit(1)` which only ever captured a
    // single state's jurisdiction, so it re-ran 50 states daily even when
    // they already had years of history. Net effect: ~800 Open States calls
    // per day re-writing bills we already had. With Phase 2's updated_since=
    // yesterday incremental catching every new bill plus the new
    // include=versions ingestion filter, the bootstrap path isn't needed in
    // steady state. The function is still exported for one-off use when
    // seeding a brand-new jurisdiction.
  }

  // Phase 3.5: LegiScan change-hash detection.
  // getMasterList per state polled tonight returns every bill's current
  // change_hash. When it differs from what we stored, syncLegiScanCatalog
  // marks the row's text outdated so Phase 4 below re-runs our scrapers on it.
  // Without this, state bills that already have text are never checked for
  // amendments/substitutes — our scrapers only run on first fetch.
  //
  // Runs whenever LEGISCAN_API_KEY is set. It used to be nested inside the
  // Open States block, so a missing/expired Open States key silently stopped
  // change detection as well.
  if (legiscanApiKey) {
    try {
      let lsStates = states
      if (!lsStates) {
        const all = Object.keys(STATE_NAMES)
        const now = new Date()
        const backgroundAllowed = await legiscanBackgroundAllowed()
        lsStates = all.filter(s => alsoPollLegiscanStates.includes(s) || shouldPollStateTonight(s, now, { backgroundAllowed }))
        console.log(`[legiscan-catalog] Polling ${lsStates.length} of ${all.length} jurisdictions tonight${backgroundAllowed ? '' : ' (budget guard on: in-session states only)'}`)
      }
      results.legiscanCatalog = await timed('legiscanCatalog', syncLegiScanCatalog(supabase, legiscanApiKey, { states: lsStates }))
    } catch (err) {
      console.error('[sync] LegiScan catalog sync failed:', err.message)
      results.legiscanCatalog = { error: err.message }
    }
  }

  // Phase 4 needs Open States for the version links it scrapes from.
  if (openStatesApiKey) {
    // Phase 4: State text via Open States → legislature PDF/HTML.
    // Runs after Phase 3.5 so any bill whose change_hash just flipped (and
    // whose text is therefore outdated) gets re-scraped on this same run.
    // We ask for 3000 attempts but the backfill drops Open States rows the
    // moment it returns 429 (see OpenStatesRateLimitError handling) — so
    // on light-Phase-2 days we capture the extra headroom, and on heavy
    // days we stop cleanly without scoring false strikes against bills.
    // The 2-hour budget keeps slow legislature sites from holding up the
    // steps that run after this sync.
    try {
      results.stateTexts = await timed('stateTexts', backfillStateTexts(supabase, openStatesApiKey, { limit: 3000, maxMs: 2 * 60 * 60 * 1000 }))
    } catch (err) {
      console.error('[sync] State text backfill failed:', err.message)
      results.stateTexts = { error: err.message }
    }
  }

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
  console.log('[sync] ═══════════════════════════════════════════════')
  console.log(`[sync] Complete in ${elapsed}s:`, JSON.stringify(results))
  console.log('[sync] ═══════════════════════════════════════════════')

  return results
}

// ─── Initial backfill ──────────────────────────────────────────────────────
// Runs once when the bills table is empty. Fetches historical bills.
// Takes several days due to Open States daily limit.

async function runBackfill(supabase, config) {
  const { congressApiKey, openStatesApiKey, legiscanApiKey, states } = config

  // Check if backfill is needed
  const { count } = await supabase
    .from('bills')
    .select('id', { count: 'exact', head: true })

  if (count > 100) {
    console.log(`[backfill] Bills table has ${count} rows, skipping backfill`)
    return
  }

  console.log('[backfill] Bills table is empty/near-empty, running initial backfill')

  // Backfill federal bills (last 6 months)
  if (congressApiKey) {
    const sixMonthsAgo = new Date(Date.now() - 180 * 86400000).toISOString().slice(0, 10)
    await syncCongressGov(supabase, congressApiKey, { since: sixMonthsAgo, ...(config.congress ? { congress: config.congress } : {}) })
      .catch(err => console.error('[backfill] Congress.gov list incomplete:', err.message))
  }

  // Backfill state bills (last 30 days — limited by daily quota)
  if (openStatesApiKey) {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 19)
    await syncOpenStates(supabase, openStatesApiKey, { since: thirtyDaysAgo, states })
  }
}

// ─── On-demand bill text fetching (Open States → legislature PDF/HTML) ────
// For state bills missing full_text. Fetches version links from Open States,
// then pulls the actual text from the linked legislature document.
//
// PDF-FIRST strategy: most state legislatures publish PDF as the canonical
// format. Many (AL, GA, MD, FL, CT, LA, CO, MS) are PDF-only. Others
// (IL, HI) have both, but the "HTML" link is often a JS-rendered nav page
// that doesn't contain the bill text. PDFs are the single format that works
// consistently across states, so we try them first and fall back to HTML.
//
// Side effect: updates bills.text_fetch_attempts / text_fetch_last_at so
// backfillStateTexts can shelf bills that have failed repeatedly instead of
// retrying dead URLs every day.

// Query Open States GraphQL for a bill's versions. Returns:
//   { versions: [...] }    — normal response (may be empty array)
//   { rateLimited: true }  — 429 (daily GraphQL quota of 3000 hit)
//   { error: '...' }       — other HTTP / GraphQL error
// Never throws. Caller decides whether to fall back.
async function fetchVersionsGraphQL(openstatesId, apiKey) {
  const query = `query { bill(id: "${openstatesId}") { versions { note links { url mediaType } } } }`
  let json
  try {
    const resp = await fetch('https://openstates.org/graphql', {
      method: 'POST',
      headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(20000),
    })
    if (resp.status === 429) return { rateLimited: true }
    if (!resp.ok) return { error: `graphql ${resp.status}` }
    json = await resp.json()
  } catch (err) {
    return { error: `graphql ${err.cause?.code || err.name}` }
  }
  if (json.errors?.length) return { error: `graphql: ${(json.errors[0]?.message || 'unknown').slice(0, 100)}` }
  return { versions: json.data?.bill?.versions || [] }
}

// Query Open States REST /bills/{id}?include=versions. Same return shape as
// fetchVersionsGraphQL. REST has a separate (smaller, ~500/day) daily quota,
// but returns correct media_type + full links arrays for every state — so
// we use it as the source of truth when GraphQL comes back degraded.
async function fetchVersionsREST(openstatesId, apiKey) {
  const url = `${OPENSTATES_BASE}/bills/${encodeURIComponent(openstatesId)}?include=versions&apikey=${apiKey}`
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(20000) })
    if (resp.status === 429) return { rateLimited: true }
    if (!resp.ok) return { error: `rest ${resp.status}` }
    const json = await resp.json()
    return { versions: json.versions || [] }
  } catch (err) {
    return { error: `rest ${err.cause?.code || err.name}` }
  }
}

// Walk a versions[] array newest-first (OS returns them newest at index 0),
// try PDF link then HTML for each version, return first extracted text that
// clears the 100-char minimum. Returns { text, format, url } or null.
async function walkVersionsAndExtract(versions, label, diag = null, run = null) {
  for (let i = versions.length - 1; i >= 0; i--) {
    const links = versions[i].links || []
    const pdfLink = links.find(l => l.mediaType === 'application/pdf' || l.media_type === 'application/pdf' || /\.pdf(\?|$)/i.test(l.url || ''))
    const htmlLink = links.find(l => l.mediaType === 'text/html' || l.media_type === 'text/html' || (l.url && !/\.pdf(\?|$)/i.test(l.url) && !l.mediaType?.includes('pdf') && !l.media_type?.includes('pdf')))

    for (const attempt of [
      pdfLink ? { url: pdfLink.url, format: 'pdf' } : null,
      htmlLink ? { url: htmlLink.url, format: 'html' } : null,
    ]) {
      if (!attempt) continue
      const text = await fetchAndExtract(attempt.url, attempt.format, diag, run)
      if (text && text.length >= 100) return { text, format: attempt.format, url: attempt.url }
    }
  }
  return null
}

// Per-state URL synthesizers: construct legislature PDF URLs directly from
// the bill metadata we already store, skipping Open States entirely. Saves
// OS quota for states where the pattern is deterministic and stable.
// Each synthesizer returns an array of candidate URLs tried in order; the
// first one that yields a real PDF wins.
// Colorado, Kentucky, Louisiana, North Dakota and the Missouri House have none:
// their bill files are named by document ids we don't store, and the pages we
// can link to (status page, staff summary, public testimony) are not the bill.
const URL_SYNTHESIZERS = {
  // Federal: www.govinfo.gov/content/pkg/BILLS-{congress}{type}{num}{version}/pdf/BILLS-{congress}{type}{num}{version}.pdf
  // Static URLs, much faster than Congress.gov's 2-API-call-per-bill text fetch.
  // Version codes picked by chamber:
  //   House (hr/hres/hjres/hconres): ih (intro) → eh (engrossed) → rh (reported)
  //   Senate (s/sres/sjres/sconres): is (intro) → es (engrossed) → rs (reported)
  // Try intro first (universal); enrolled/engrossed as fresher-version fallbacks.
  // session stored as congress number string ("119").
  US: (b) => {
    const type = (b.bill_type || '').toLowerCase()
    const congress = b.session || '119'
    if (!type) return []
    const num = b.bill_number
    const isSenate = type === 's' || type.startsWith('s')
    const versions = isSenate ? ['is', 'es', 'rs', 'enr'] : ['ih', 'eh', 'rh', 'enr']
    return versions.map(v =>
      `https://www.govinfo.gov/content/pkg/BILLS-${congress}${type}${num}${v}/pdf/BILLS-${congress}${type}${num}${v}.pdf`
    )
  },

  // Connecticut: www.cga.ct.gov/{year}/TOB/{chamber}/pdf/{year}{TYPE}-{5-digit}-R00-{SUFFIX}.pdf
  // R00 is the first-introduced version. Amended bills republish under R01/R02,
  // but every bill has an R00 available once introduced. If R00 404s we fall
  // through to the OS hybrid which will find whatever later version exists.
  //
  // The filename suffix is always SB or HB, determined by chamber — even for
  // resolutions (SR → suffix SB, HR → suffix HB). Took a dry-run miss to notice.
  CT: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type) return []
    const isSenate = type.startsWith('S')
    const chamber = isSenate ? 'S' : 'H'
    const suffix = isSenate ? 'SB' : 'HB'
    const num = String(b.bill_number).padStart(5, '0')
    return [`https://www.cga.ct.gov/${b.session}/TOB/${chamber}/pdf/${b.session}${type}-${num}-R00-${suffix}.pdf`]
  },

  // Tennessee: capitol.tn.gov/Bills/{session}/Bill/{TYPE}{number}.pdf
  // Session stored as the GA number (e.g. "114"), which matches the URL slug
  // directly. The number is zero-padded to 4 digits (HB0052); without that the
  // site answers 200 with a "Page Not Found" page. No version suffix.
  TN: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    return [`https://capitol.tn.gov/Bills/${b.session}/Bill/${type}${String(b.bill_number).padStart(4, '0')}.pdf`]
  },

  // Massachusetts: malegislature.gov/Bills/{GA-number}/{TYPE}{number}.pdf
  // Our DB stores session as "194th" (with ordinal suffix), URL wants "194".
  // Strip the suffix before interpolating.
  MA: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const ga = String(b.session).replace(/(?:st|nd|rd|th)$/i, '')
    return [`https://malegislature.gov/Bills/${ga}/${type}${b.bill_number}.pdf`]
  },

  // Iowa: www.legis.iowa.gov/docs/publications/LGI/{GA-number}/{TYPE}{number}.pdf
  // Our DB stores session as year-pair ("2025-2026"); URL wants the General
  // Assembly number (91 for 2025-2026). GA = floor((firstYear - 1843) / 2).
  IA: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const m = String(b.session).match(/^(\d{4})/)
    if (!m) return []
    const ga = Math.floor((parseInt(m[1], 10) - 1843) / 2)
    return [`https://www.legis.iowa.gov/docs/publications/LGI/${ga}/${type}${b.bill_number}.pdf`]
  },

  // Illinois: ilga.gov/documents/legislation/{GA}/{TYPE}/PDF/{GA}00{TYPE}{4-digit}.pdf
  // Session stored as "104th"; strip ordinal suffix. Bill number zero-padded
  // to 4 digits. HJR (joint resolutions) live under a different path — synth
  // will 404 for those and cleanly fall through to OS.
  IL: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const ga = String(b.session).replace(/(?:st|nd|rd|th)$/i, '')
    const num = String(b.bill_number).padStart(4, '0')
    // Directory uses the full bill_type, but the filename uses an abbreviated
    // 2-letter document code for joint resolutions. Non-joint types (HB/SB/
    // HR/SR) keep their type as-is. Confirmed live on ilga.gov for the 104th
    // GA: HJR→HJ, SJR→SJ, HJRCA→HC, SJRCA→SC.
    const FILE_CODE = { HJR: 'HJ', SJR: 'SJ', HJRCA: 'HC', SJRCA: 'SC' }
    const filecode = FILE_CODE[type] || type
    // Some bills are only published as the "latest version" (post-amendment)
    // with an "lv" suffix; try plain introduced first, fall back to lv.
    return [
      `https://www.ilga.gov/documents/legislation/${ga}/${type}/PDF/${ga}00${filecode}${num}.pdf`,
      `https://www.ilga.gov/documents/legislation/${ga}/${type}/PDF/${ga}00${filecode}${num}lv.pdf`,
    ]
  },

  // Nebraska: nebraskalegislature.gov/FloorDocs/{GA}/PDF/{Intro|Final}/{TYPE}{num}.pdf
  // Every bill has an Intro version; Final exists only for passed bills.
  // Try Intro first (universal), Final as a freshness upgrade.
  NE: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const base = `https://nebraskalegislature.gov/FloorDocs/${b.session}/PDF`
    return [`${base}/Intro/${type}${b.bill_number}.pdf`, `${base}/Final/${type}${b.bill_number}.pdf`]
  },

  // Rhode Island: webserver.rilegislature.gov/BillText/BillText{YY}/{Chamber}Text{YY}/{Letter}{num}.pdf
  // Session stored as 4-digit year ("2026"); URL uses 2-digit suffix ("26").
  // Filename uses just the chamber letter + number (S2757.pdf, not SB2757.pdf).
  // Plain http, not https — existing fetchAndExtract handles both.
  RI: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yy = String(b.session).slice(-2)
    const chamber = type.startsWith('S') ? 'Senate' : 'House'
    const letter = type.startsWith('S') ? 'S' : 'H'
    return [`http://webserver.rilegislature.gov/BillText/BillText${yy}/${chamber}Text${yy}/${letter}${b.bill_number}.pdf`]
  },

  // Wisconsin: docs.legis.wisconsin.gov/document/proposaltext/{year}/REG/{TYPE}{number}.pdf
  // Session stored as "2025" or "2025-2026"; take the first year.
  WI: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    return [`https://docs.legis.wisconsin.gov/document/proposaltext/${yr}/REG/${type}${b.bill_number}.pdf`]
  },

  // New York: assembly.state.ny.us print view serves bill text in HTML for
  // both Senate (S/J/K) and Assembly (A/E) prefixes. We previously used
  // legislation.nysenate.gov/pdf/bills/{year}/... — that endpoint works in
  // the open internet but Railway's egress IPs cannot complete a TCP connect
  // to it (UND_ERR_CONNECT_TIMEOUT on every attempt), so the synth never
  // returned text in prod. The Assembly print URL lives on different infra
  // and is the same URL Open States returns in its text/html version links.
  // Session stored as "2025-2026"; the term parameter is the start year.
  NY: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session || !b.bill_number) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    return [`https://assembly.state.ny.us/leg/?sh=printbill&bn=${type}${b.bill_number}&term=${yr}&Text=Y`]
  },

  // Texas: capitol.texas.gov/tlodocs/{session-code}/billtext/pdf/{TYPE}{num:05}I.pdf
  // Session codes: "89R" = 89th Legislature Regular, "891" = 89th 1st Called.
  // OS stores sessions as legislature+code ("892" = 89th 2nd Called); LegiScan
  // stores year-based ("2025 Regular Session"). Handle both.
  TX: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const s = String(b.session)
    let code
    const osMatch = s.match(/^(\d{2})(R|\d)$/i) // "89R", "892"
    if (osMatch) code = `${osMatch[1]}${osMatch[2].toUpperCase()}`
    else {
      const yr = parseSessionString(s, 'TX')?.start // also "90th Legislature Regular Session"
      if (!yr) return []
      code = `${Math.floor((yr - 1847) / 2)}R`
    }
    // Joint and concurrent resolutions are filed under two-letter codes: HJ00005I.pdf.
    const filecode = { HJR: 'HJ', SJR: 'SJ', HCR: 'HC', SCR: 'SC' }[type] || type
    const num = String(b.bill_number).padStart(5, '0')
    return [`https://capitol.texas.gov/tlodocs/${code}/billtext/pdf/${filecode}${num}I.pdf`]
  },

  // Florida: www.flsenate.gov/Session/Bill/{year}/{num}/BillText/Filed/PDF
  // Year-only session. Bill number unpadded. Works for SB/HB/SR/HR etc.
  FL: (b) => {
    if (!b.bill_type || !b.session) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    return [`https://www.flsenate.gov/Session/Bill/${yr}/${b.bill_number}/BillText/Filed/PDF`]
  },

  // Idaho: legislature.idaho.gov/wp-content/uploads/sessioninfo/{year}/legislation/{TYPE}{num:04}.pdf
  // Bill numbers are 3-4 digits; pad to 4. Types h/s (LegiScan) work for
  // chamber-agnostic URLs. Joint resolutions (hjr/sjr) 404 — fall through.
  ID: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    const num = String(b.bill_number).padStart(4, '0')
    return [`https://legislature.idaho.gov/wp-content/uploads/sessioninfo/${yr}/legislation/${type}${num}.pdf`]
  },

  // Maryland: mgaleg.maryland.gov/{year}RS/bills/{type|lower}/{type|lower}{num:04}F.pdf
  // F-suffix = First Reading (introduced). Works for HB, SB, HJ, SJ.
  MD: (b) => {
    const type = (b.bill_type || '').toLowerCase()
    if (!type || !b.session) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    const num = String(b.bill_number).padStart(4, '0')
    return [`https://mgaleg.maryland.gov/${yr}RS/bills/${type}/${type}${num}F.pdf`]
  },

  // North Carolina: www.ncleg.gov/Sessions/{yr}/Bills/{ChamberLong}/PDF/{TYPE}{num}v{ver}.pdf
  // Session "2025-2026 Regular Session" → first year. v0 = first filed
  // version. ncleg.gov files every measure under a bare H/S prefix
  // (H1147v0.pdf), so collapse Open States types (hb/sb/hjr/sr...) to the
  // chamber letter; LegiScan rows already use h/s. "HB1147v0.pdf" 404s.
  NC: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session || !b.bill_number) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    const prefix = type.startsWith('S') ? 'S' : type.startsWith('H') ? 'H' : null
    if (!prefix) return []
    const chamber = prefix === 'S' ? 'Senate' : 'House'
    return [`https://www.ncleg.gov/Sessions/${yr}/Bills/${chamber}/PDF/${prefix}${b.bill_number}v0.pdf`]
  },

  // Washington: lawfilesext.leg.wa.gov/biennium/{yr1}-{yr2_2}/Pdf/Bills/{House|Senate} Bills/{num}.pdf
  // Biennium format e.g. "2025-26" (two-digit second year).
  // Concurrent resolutions: .../Htm/Bills/{House|Senate} Concurrent Resolutions/{num}.htm
  // Memorials' file names end in a description we don't store, and where the
  // other types (appointments, joint resolutions) live is unconfirmed.
  WA: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const m = String(b.session).match(/^(\d{4})(?:-(\d{4}))?/)
    if (!m) return []
    const yr1 = m[1]
    const yr2 = String(parseInt(m[2] || String(parseInt(yr1, 10) + 1), 10)).slice(-2)
    const chamber = type.startsWith('S') ? 'Senate' : 'House'
    const base = `https://lawfilesext.leg.wa.gov/biennium/${yr1}-${yr2}`
    if (/^[HS]B$/.test(type)) return [`${base}/Pdf/Bills/${chamber}%20Bills/${b.bill_number}.pdf`]
    if (/^[HS]CR$/.test(type)) return [`${base}/Htm/Bills/${chamber}%20Concurrent%20Resolutions/${b.bill_number}.htm`]
    return []
  },

  // Wyoming: wyoleg.gov/{year}/Introduced/{TYPE}{num:04}.pdf
  WY: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    const num = String(b.bill_number).padStart(4, '0')
    return [`https://www.wyoleg.gov/${yr}/Introduced/${type}${num}.pdf`]
  },

  // Oregon: olis.oregonlegislature.gov/liz/{yyyy}R1/Downloads/MeasureDocument/{TYPE}{num}/Introduced
  // Session slug = "{year}R1" for Regular. No .pdf extension but served as PDF.
  OR: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    return [`https://olis.oregonlegislature.gov/liz/${yr}R1/Downloads/MeasureDocument/${type}${b.bill_number}/Introduced`]
  },

  // Alaska: akleg.gov/PDF/{leg}/Bills/{TYPE}{num:04}A.PDF
  // A = initial version. Session is the legislature's number ("35") or a year;
  // the 35th began in 2027.
  AK: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yr = parseSessionString(b.session, 'AK')?.start
    if (!yr) return []
    const leg = 34 + Math.floor((yr - 2025) / 2)
    const num = String(b.bill_number).padStart(4, '0')
    return [`https://www.akleg.gov/PDF/${leg}/Bills/${type}${num}A.PDF`]
  },

  // Arkansas: www.arkleg.state.ar.us/Bills/FTPDocument?path=/Bills/{session}/Public/{TYPE}{num}.pdf
  // Session codes like "2026F" are used directly in the path; "2027 Regular
  // Session" is 2027R (regular sessions meet in odd years only) and "2026
  // Fiscal Session" is 2026F.
  AR: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    let code = String(b.session).match(/^\d{4}[a-z]\d?$/i)?.[0].toUpperCase()
    if (!code) {
      const s = parseSessionString(b.session, 'AR')
      if (!s || s.special) return []
      if (/fiscal/i.test(b.session)) code = `${s.start}F`
      else if (s.start % 2 === 1) code = `${s.start}R`
      else return []
    }
    return [`https://www.arkleg.state.ar.us/Bills/FTPDocument?path=%2FBills%2F${code}%2FPublic%2F${type}${b.bill_number}.pdf`]
  },

  // Hawaii: data.capitol.hawaii.gov/sessions/session{year}/bills/{TYPE}{num}_.PDF
  // Note: www.capitol.hawaii.gov 403s the same path — PDFs live on the data
  // subdomain. Trailing underscore + .PDF (uppercase) is literal.
  HI: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    return [`https://data.capitol.hawaii.gov/sessions/session${yr}/bills/${type}${b.bill_number}_.PDF`]
  },

  // New Jersey: pub.njleg.gov/bills/{year}/{FOLDER}/{num}_I1.PDF
  // FOLDER = chamber letter + bucket padded to 4 digits. Bucket is the UPPER
  // bound of a 500-bill range: ceil(num/500)*500. So bill 499 → S0500,
  // 501 → S1000, 1985 → S2000, 2500 → S2500. Only A/S chambers have this
  // layout; resolutions (AR/SR/ACR/SCR) use other paths and fall through.
  // Session "2026-2027 Regular Session" or "222" → year=2026 (first year).
  NJ: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yr = parseSessionString(b.session, 'NJ')?.start
    if (!yr) return []
    const n = b.bill_number
    // A/S regular bills use a 500-bucket subdirectory: bills/{yr}/A0500/95_I1.PDF.
    // Resolutions (AJR/SJR/AR/SR/ACR/SCR) live directly under the type:
    // bills/{yr}/SJR/95_I1.PDF. Confirmed both with 200s on pub.njleg.gov.
    if (type === 'A' || type === 'S') {
      const bucket = String(Math.ceil(n / 500) * 500).padStart(4, '0')
      return [`https://pub.njleg.gov/bills/${yr}/${type}${bucket}/${n}_I1.PDF`]
    }
    if (/^(AJR|SJR|AR|SR|ACR|SCR)$/.test(type)) {
      return [`https://pub.njleg.gov/bills/${yr}/${type}/${n}_I1.PDF`]
    }
    return []
  },

  // Minnesota: revisor.mn.gov/bin/bldbill.php?bill={CHAMBER}{num:04}.0.html&session=ls{leg}
  // MN is HTML not PDF — extractFromHTML handles it. Legislature number:
  // 94th = 2025-2026, leg = (firstYear - 1837) / 2.
  // Bill types: HF/SF (file) use chamber letter; resolutions (HR/SR) also work.
  MN: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    if (!type.startsWith('H') && !type.startsWith('S')) return []
    const m = String(b.session).match(/^(\d{4})/)
    if (!m) return []
    const leg = Math.floor((parseInt(m[1], 10) - 1837) / 2)
    const chamber = type[0] // H or S
    const num = String(b.bill_number).padStart(4, '0')
    return [`https://www.revisor.mn.gov/bin/bldbill.php?bill=${chamber}${num}.0.html&session=ls${leg}`]
  },

  // Oklahoma: bills vs. resolutions use different subpaths + case conventions.
  //   Bills (HB/SB):
  //     cf_pdf/{yyyy}-{yy+1}%20INT/{TYPE}/{TYPE}{num}%20INT.PDF   (caps)
  //   Resolutions (HR/SR/HJR/SJR/HCR/SCR):
  //     cf_pdf/{yyyy}-{yy+1}%20int/{h|s}res/{TYPE}{num}%20int.pdf (lowercase,
  //     shared hres/sres subdirs regardless of simple/joint/concurrent kind)
  // Session "2026 Regular Session" → 2025-26 (4-digit first year, 2-digit
  // second). OK biennium starts odd years; 2026 reg session maps to 2025-26.
  OK: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const m = String(b.session).match(/^(\d{4})/)
    if (!m) return []
    const yr = parseInt(m[1], 10)
    const yr1 = yr % 2 === 1 ? yr : yr - 1
    const yy2 = String((yr1 + 1) % 100).padStart(2, '0')
    if (type === 'HB' || type === 'SB') {
      return [`https://www.oklegislature.gov/cf_pdf/${yr1}-${yy2}%20INT/${type}/${type}${b.bill_number}%20INT.PDF`]
    }
    if (/^(HR|SR|HJR|SJR|HCR|SCR)$/.test(type)) {
      const sub = type.startsWith('S') ? 'sres' : 'hres'
      return [`https://www.oklegislature.gov/cf_pdf/${yr1}-${yy2}%20int/${sub}/${type}${b.bill_number}%20int.pdf`]
    }
    return []
  },

  // Arizona: azleg.gov/legtext/{NN}leg/{S}R/bills/{TYPE}{num}P.pdf
  // Session "57th-2nd-regular" or "2026 Regular Session" → 57leg/2R. Numbers
  // restart every year, so a session naming both years isn't enough to go on.
  // Trailing P = passed/printed.
  AZ: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const s = parseSessionString(b.session, 'AZ')
    if (!s || s.special || s.start !== s.end) return []
    const leg = 57 + Math.floor((s.start - 2025) / 2)
    const ss = s.start % 2 === 1 ? 1 : 2
    return [`https://www.azleg.gov/legtext/${leg}leg/${ss}R/bills/${type}${b.bill_number}P.pdf`]
  },

  // Nevada: leg.state.nv.us/Session/{NNrd/th}{year}/Bills/{TYPE}/{TYPE}{num}.pdf
  // Session "2025 Regular Session" or "83" → 83rd2025. 83rd = (2025-1861)/2 + 1.
  NV: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yr = parseSessionString(b.session, 'NV')?.start
    if (!yr) return []
    const n = Math.floor((yr - 1861) / 2) + 1
    const suffix = n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'
    const chamber = type === 'AB' || type === 'AR' || type === 'ACR' || type === 'AJR' ? 'AB' : 'SB'
    // Chamber folder uses same prefix as type; e.g. AB goes in /AB/, AR in /AR/, etc.
    return [`https://www.leg.state.nv.us/Session/${n}${suffix}${yr}/Bills/${type}/${type}${b.bill_number}.pdf`]
  },

  // Kansas: kslegislature.org/li/b{yy1}_{yy2}/measures/documents/{type|lower}{num}_00_0000.pdf
  // Session "2025-2026 Regular Session" → b2025_26. Type lowercase.
  KS: (b) => {
    const type = (b.bill_type || '').toLowerCase()
    if (!type || !b.session) return []
    const m = String(b.session).match(/^(\d{4})(?:-(\d{4}))?/)
    if (!m) return []
    const yy2 = String(parseInt(m[2] || String(parseInt(m[1], 10) + 1), 10)).slice(-2)
    return [`https://www.kslegislature.org/li/b${m[1]}_${yy2}/measures/documents/${type}${b.bill_number}_00_0000.pdf`]
  },

  // Alabama: alison.legislature.state.al.us/files/pdf/SearchableInstruments/{session}/{TYPE}{num}-int.pdf
  // Session stored as "2026rs" (year + session code) or "2026 Regular Session".
  // Numbers restart every year, so a session naming two years gets no link.
  // Case: SB1 → SB1-int.pdf (lowercase "int").
  AL: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    let code = String(b.session).match(/^\d{4}[a-z0-9]{2,3}$/i)?.[0].toUpperCase()
    if (!code) {
      const s = parseSessionString(b.session, 'AL')
      if (!s || s.special || s.start !== s.end) return []
      code = `${s.start}RS`
    }
    return [`https://alison.legislature.state.al.us/files/pdf/SearchableInstruments/${code}/${type}${b.bill_number}-int.pdf`]
  },

  // Mississippi: billstatus.ls.state.ms.us/documents/{year}/pdf/{TYPE}/[chunk/]{TYPE}{num:04}{SUFFIX}.pdf
  //   HB/SB: chunked into /0001-0099/ then /0101-0199/, /0201-0299/, ...
  //   Chunks are 99-wide starting at x001 (not x000): e.g., n=2096 → 2001-2099.
  //   Resolutions (HR/SR/HC/SC/HCR/SCR): no chunk folder, flat under /pdf/{TYPE}/
  //   Suffixes: IN = Introduced (not-yet-passed), PS = Passed, SG = Signed.
  // Try all three suffixes so enacted bills (IN PDF often removed) still resolve.
  MS: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    const n = b.bill_number
    const num = String(n).padStart(4, '0')
    const base = `https://billstatus.ls.state.ms.us/documents/${yr}/pdf/${type}`
    const isRegularBill = type === 'HB' || type === 'SB'
    // Build the path prefix (chunked or flat)
    const prefixes = []
    if (isRegularBill) {
      if (n < 100) {
        prefixes.push(`${base}/0001-0099`)
      } else {
        const start = Math.floor(n / 100) * 100 + 1
        const end = start + 98
        prefixes.push(`${base}/${String(start).padStart(4, '0')}-${String(end).padStart(4, '0')}`)
      }
    } else {
      prefixes.push(base)
    }
    // Try IN → PS → SG suffixes in order (most bills will hit IN; enacted fall through)
    const urls = []
    for (const prefix of prefixes) {
      for (const suffix of ['IN', 'PS', 'SG']) {
        urls.push(`${prefix}/${type}${num}${suffix}.pdf`)
      }
    }
    return urls
  },

  // South Carolina: scstatehouse.gov/sess{GA}_{yr1}-{yr2}/bills/{num}.htm
  // Session 2025-2026 → GA=126. (yr - 1775)/2 + 1 = 126 for 2025.
  // HTML output, extractTextFromHtml handles it. Bill types S/H are not
  // referenced in the URL — just the number.
  SC: (b) => {
    if (!b.bill_type || !b.session) return []
    const m = String(b.session).match(/^(\d{4})(?:-(\d{4}))?/)
    if (!m) return []
    const yr1 = parseInt(m[1], 10)
    const yr2 = m[2] || String(yr1 + 1)
    const ga = Math.floor((yr1 - 1775) / 2) + 1
    return [`https://www.scstatehouse.gov/sess${ga}_${yr1}-${yr2}/bills/${b.bill_number}.htm`]
  },

  // Michigan: legislature.mi.gov/documents/{yr1}-{yr2}/billintroduced/{Chamber}/pdf/{yr1}-{TypeCode}-{num:04}.pdf
  // TypeCode: SIB = Senate Introduced Bill, HIB = House Introduced Bill.
  // MI House numbers start at HB4001 (not 1); bill_number stored as-is from
  // LegiScan so num 4001 → 2025-HIB-4001.pdf.
  // The file name carries the year the bill was introduced (the folder keeps
  // both), which we don't store, so try the first year and then the second.
  MI: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const m = String(b.session).match(/^(\d{4})(?:-(\d{4}))?/)
    if (!m) return []
    const yr1 = m[1]
    const yr2 = m[2] || String(parseInt(yr1, 10) + 1)
    const num = String(b.bill_number).padStart(4, '0')
    // Regular bills → /billintroduced/{Chamber}/pdf/{yr}-{SIB|HIB}-{num}.pdf
    // Resolutions → /resolutionintroduced/{Chamber}/pdf/{yr}-{SIR|HIR|SCR|HCR|SJR|HJR}-{num}.pdf
    //   SIR/HIR = simple resolutions, SCR/HCR = concurrent, SJR/HJR = joint.
    //   Chamber derived from the first letter of the type.
    if (type === 'HB' || type === 'SB') {
      const chamber = type === 'SB' ? 'Senate' : 'House'
      const code = type === 'SB' ? 'SIB' : 'HIB'
      return [yr1, yr2].map(yr => `https://www.legislature.mi.gov/documents/${yr1}-${yr2}/billintroduced/${chamber}/pdf/${yr}-${code}-${num}.pdf`)
    }
    if (/^(HR|SR|HCR|SCR|HJR|SJR)$/.test(type)) {
      const chamber = type.startsWith('S') ? 'Senate' : 'House'
      // HR → HIR, SR → SIR; HCR/SCR/HJR/SJR stay as-is in the URL code
      const code = type === 'HR' ? 'HIR' : type === 'SR' ? 'SIR' : type
      return [yr1, yr2].map(yr => `https://www.legislature.mi.gov/documents/${yr1}-${yr2}/resolutionintroduced/${chamber}/pdf/${yr}-${code}-${num}.pdf`)
    }
    return []
  },

  // West Virginia: wvlegislature.gov/Bill_Text_HTML/{year}_Sessions/RS/bills/{TYPE}{num}%20INTR.htm
  // HTML. Session "2026 Regular Session" → 2026_Sessions/RS.
  WV: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    return [`https://www.wvlegislature.gov/Bill_Text_HTML/${yr}_Sessions/RS/bills/${type}${b.bill_number}%20INTR.htm`]
  },

  // Utah: le.utah.gov/Session/{year}/bills/introduced/{TYPE}{num:04}.pdf
  // The /~{year}/bills/static/ page is only a status page without the text.
  // Year = first year of session ("2026" for 2026 Regular).
  UT: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    const num = String(b.bill_number).padStart(4, '0')
    return [`https://le.utah.gov/Session/${yr}/bills/introduced/${type}${num}.pdf`]
  },

  // Vermont: two folder schemes by bill type.
  //   Bills (stored as h/s): /Docs/BILLS/{H|S}-{num:04}/{H|S}-{num:04}%20As%20Introduced.pdf
  //   Resolutions (HR/SR/HCR/SCR/HJR/SJR/JRH/JRS): /Docs/RESOLUTN/{TYPE}{num:04}/{TYPE}{num:04}%20As%20Introduced.pdf
  //   (note: no hyphen between TYPE and num for resolutions)
  // Session "2025-2026 Regular Session" → use END year (2026), not start.
  VT: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const m = String(b.session).match(/^(\d{4})(?:-(\d{4}))?/)
    if (!m) return []
    const yr = m[2] || m[1]
    const num = String(b.bill_number).padStart(4, '0')
    const base = `https://legislature.vermont.gov/Documents/${yr}/Docs`
    if (/^[HS]B?$/.test(type)) {
      return [`${base}/BILLS/${type[0]}-${num}/${type[0]}-${num}%20As%20Introduced.pdf`]
    }
    if (!/^(HR|SR|HCR|SCR|HJR|SJR|JRH|JRS)$/.test(type)) return []
    return [`${base}/RESOLUTN/${type}${num}/${type}${num}%20As%20Introduced.pdf`]
  },

  // New Mexico: three folder schemes by type, with different padding:
  //   HB/SB: /Sessions/{yy}%20Regular/bills/{chamber}/{TYPE}{num:04}.pdf (4-digit)
  //   Resolutions (HR/SR/HJR/SJR/HCR/SCR): /resolutions/{chamber}/{TYPE}{num:02}.pdf (2-digit)
  //   Memorials (HM/SM/HJM/SJM/HCM/SCM): /memorials/{chamber}/{TYPE}{num:03}.pdf (3-digit)
  // Chamber is 'senate' if type starts with S, else 'house'.
  NM: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    const yy = yr.slice(-2)
    const chamber = type.startsWith('S') ? 'senate' : 'house'
    const base = `https://www.nmlegis.gov/Sessions/${yy}%20Regular`
    if (type === 'HB' || type === 'SB') {
      const num4 = String(b.bill_number).padStart(4, '0')
      return [`${base}/bills/${chamber}/${type}${num4}.pdf`]
    }
    if (type.endsWith('M')) {
      const num3 = String(b.bill_number).padStart(3, '0')
      return [`${base}/memorials/${chamber}/${type}${num3}.pdf`]
    }
    // Resolutions: padding varies by series, so emit 2-digit and 3-digit candidates
    const num2 = String(b.bill_number).padStart(2, '0')
    const num3 = String(b.bill_number).padStart(3, '0')
    return [
      `${base}/resolutions/${chamber}/${type}${num2}.pdf`,
      `${base}/resolutions/${chamber}/${type}${num3}.pdf`,
    ]
  },

  // Maine: legislature.maine.gov/bills/getPDF.asp?paper={TYPE}{num:04}&item=1&snum={leg}
  // PDF endpoint. 132nd Legislature = 2025-2026. Only HP (House Paper) and
  // SP (Senate Paper) can be synthesized directly — LD (Legislative Document)
  // is an index number mapped to an HP/SP paper, so LD rows fall through.
  // leg = (firstYear - 1761) / 2 (empirical: 2025→132, 2023→131, 2021→130).
  ME: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session) return []
    if (type !== 'HP' && type !== 'SP') return []
    const m = String(b.session).match(/^(\d{4})/)
    if (!m) return []
    const leg = Math.floor((parseInt(m[1], 10) - 1761) / 2)
    const num = String(b.bill_number).padStart(4, '0')
    return [`https://legislature.maine.gov/bills/getPDF.asp?paper=${type}${num}&item=1&snum=${leg}`]
  },

  // California: leginfo.legislature.ca.gov/faces/billTextClient.xhtml?bill_id={sess}0{TYPE}{num}
  // Returns HTML inline; auto-redirects to the latest version. Session
  // stored as "20252026" (regular) or "20252026 Special Session 1" — take
  // the 8-digit prefix. PDF endpoint requires an un-derivable amendment
  // version token, so HTML is the stable choice.
  CA: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session || !b.bill_number) return []
    // Session may arrive as "20252026" (Open States) or "2025-2026 Regular
    // Session" / "2025-2026 1st Extraordinary Session" (LegiScan). Accept
    // both — collapse the hyphenated form to 8 digits before building the URL.
    let s = String(b.session).match(/^(\d{8})/)?.[1]
    if (!s) {
      const m = String(b.session).match(/^(\d{4})-(\d{4})/)
      if (m) s = m[1] + m[2]
    }
    if (!s) return []
    return [`https://leginfo.legislature.ca.gov/faces/billTextClient.xhtml?bill_id=${s}0${type}${b.bill_number}`]
  },

  // Missouri Senate: www.senate.mo.gov/{yy}info/pdf-bill/intro/{TYPE}{num}.pdf
  // (full introduced bill text). Session "2026" → yy="26".
  MO: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type.startsWith('S') || !b.session || !b.bill_number) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    return [`https://www.senate.mo.gov/${yr.slice(-2)}info/pdf-bill/intro/${type}${b.bill_number}.pdf`]
  },

  // Ohio: search-prod.lis.state.oh.us/api/v2/general_assembly_{ga}/legislation/{type|lower}{num}/00_IN/pdf/
  // "00_IN" = Introduced version (exists for every bill). Session varies by
  // source — "136" (OpenStates, GA number) or "2025-2026 Regular Session"
  // (LegiScan, year range). GA 136 = 2025-2026 biennium, +1 per biennium.
  OH: (b) => {
    const type = (b.bill_type || '').toLowerCase()
    if (!type || !b.session || !b.bill_number) return []
    const s = String(b.session)
    let ga
    const yearMatch = s.match(/^(\d{4})/)
    if (yearMatch && parseInt(yearMatch[1], 10) > 1900) {
      ga = 136 + Math.floor((parseInt(yearMatch[1], 10) - 2025) / 2)
    } else {
      ga = parseInt(s.match(/^(\d+)/)?.[1], 10)
    }
    if (!ga || ga < 100) return []
    const num = String(b.bill_number).replace(/^[A-Za-z]+/, '')
    return [`https://search-prod.lis.state.oh.us/api/v2/general_assembly_${ga}/legislation/${type}${num}/00_IN/pdf/`]
  },

  // Indiana: iga.in.gov/pdf-documents/{ga}/{year}/{house|senate}/bills/{TYPE}{num}/{TYPE}{num}.01.INTR.pdf
  // GA 124 = 2025-2026 biennium, +1 per biennium. House bills are unpadded;
  // Senate bills are 4-digit zero-padded. Resolutions follow the same chamber
  // routing via type prefix.
  IN: (b) => {
    const type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session || !b.bill_number) return []
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    const year = parseInt(yr, 10)
    const ga = 122 + Math.floor((year - 2021) / 2)
    if (ga < 100) return []
    const chamber = type.startsWith('H') ? 'house' : type.startsWith('S') ? 'senate' : null
    if (!chamber) return []
    // HB/SB live under /bills/, everything else (HR/SR/HCR/SCR/HJR/SJR) under
    // /resolutions/. Senate bills are 4-digit padded; house bills aren't;
    // resolutions are 4-digit padded on both sides.
    const isResolution = !['HB', 'SB'].includes(type)
    const folder = isResolution ? 'resolutions' : 'bills'
    const num = (isResolution || chamber === 'senate')
      ? String(b.bill_number).padStart(4, '0')
      : String(b.bill_number)
    return [`https://iga.in.gov/pdf-documents/${ga}/${year}/${chamber}/${folder}/${type}${num}/${type}${num}.01.INTR.pdf`]
  },

  // Montana: bearbeta.legmt.gov JSON-API endpoint returns the bill PDF as
  //   application/octet-stream (the same endpoint Montana's own Bill Explorer
  //   uses). Our DB has 1,761 MT bills missing text and no scraper before
  //   this entry; Open States returns only the legmt.gov index page, not
  //   the canonical PDF.
  //
  // URL:  /docs/v1/documents/getBillText?legislatureOrdinal={N}&sessionOrdinal={YEAR}{1|2}&billType={HB|SB|HJ|SJ|HR|SR}&billNumber={num}
  //
  // Mappings:
  //   - legOrd: 69 for 2025 biennium. MT is biennial starting odd years; we
  //     derive from the session-year with (year - 1889)/2 + 1 = 69 for 2025.
  //   - sessionOrd: YYYY + 1 for regular, YYYY + 2/3/... for specials. We
  //     default to 1 (regular). If LegiScan ever emits a "Special Session"
  //     row we don't have a safe way to derive the index — skip.
  //   - billType: MT only publishes six types — HB/SB/HJ/SJ/HR/SR. Our
  //     LegiScan-sourced rows sometimes carry HJR/SJR/HCR/SCR; remap
  //     HJR→HJ, SJR→SJ, HCR→HJ, SCR→SJ (MT has no concurrent resolutions;
  //     best-effort fallback returns the joint-resolution equivalent, which
  //     may 404 for rows that were truly mis-classified).
  MT: (b) => {
    let type = (b.bill_type || '').toUpperCase()
    if (!type || !b.session || !b.bill_number) return []
    const TYPE_REMAP = { HJR: 'HJ', SJR: 'SJ', HCR: 'HJ', SCR: 'SJ' }
    type = TYPE_REMAP[type] || type
    if (!/^(HB|SB|HJ|SJ|HR|SR)$/.test(type)) return []
    // Pull the 4-digit session year (e.g., "2025 Regular Session" → 2025,
    // "69th Regular Session" → no match, bail).
    const yr = String(b.session).match(/^(\d{4})/)?.[1]
    if (!yr) return []
    const year = parseInt(yr, 10)
    if (year % 2 === 0) return [] // MT legislature only meets odd years
    const legOrd = Math.floor((year - 1889) / 2) + 1 // 1889→1, 2025→69
    const sessionOrd = `${year}1` // regular session suffix = 1
    return [`https://bearbeta.legmt.gov/docs/v1/documents/getBillText?legislatureOrdinal=${legOrd}&sessionOrdinal=${sessionOrd}&billType=${type}&billNumber=${b.bill_number}`]
  },
}

// Bill numbers restart in a special session, and most builders above name only
// the year, so they would link to the regular session's bill with that number.
// These carry the whole session into the link, or keep counting through a
// legislature's special sessions.
const SPECIAL_SESSION_LINKS = new Set(['AK', 'AL', 'AR', 'IL', 'MA', 'NE', 'TN'])

/**
 * The legislature links we can build for a bill, or [] when none can be trusted
 * to be this bill. A session we can't read may be a special one, so it gets none.
 */
function builtTextLinks(bill) {
  const build = URL_SYNTHESIZERS[bill.jurisdiction]
  if (!build) return []
  const safe = bill.jurisdiction === 'US' || SPECIAL_SESSION_LINKS.has(bill.jurisdiction) ||
    (bill.jurisdiction === 'TX' && /^\d{3}$/.test(bill.session || '')) || // "892", the 89th's 2nd
    parseSessionString(bill.session, bill.jurisdiction)?.special === false
  return safe ? build(bill) : []
}

// Most built links lead to the bill as introduced. When a bill has changed since
// its text was fetched, that would store the first draft again and call it
// current, so Open States' version list is asked first. New York's and
// California's pages always show the latest version.
const LATEST_VERSION_LINKS = new Set(['CA', 'NY'])
const wantsOpenStatesFirst = bill => isTextOutdated(bill) && bill.source === 'openstates' && !!bill.openstates_id &&
  !LATEST_VERSION_LINKS.has(bill.jurisdiction) && builtTextLinks(bill).length > 0

// The same state bill is often stored twice, once from Open States and once
// from LegiScan, under differently worded sessions. Whether `row` is that other
// copy of `bill`: bill numbers repeat across sessions, so the title has to
// match too, and the sessions must not name different years.
const twinTitleKey = t => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const yearsNamedIn = session => String(session || '').match(/\b(19|20)\d{2}\b/g) || []
function isTwinRow(bill, row) {
  const title = twinTitleKey(bill.title)
  if (title.length < 12 || row.source === bill.source || twinTitleKey(row.title) !== title) return false
  const own = yearsNamedIn(bill.session)
  const theirs = yearsNamedIn(row.session)
  return !own.length || !theirs.length || theirs.some(y => own.includes(y))
}

// Stricter than isTwinRow, for merging or hiding a row: both sessions must be
// readable and agree. A budget bill keeps its number and title every session,
// and "114" names no year for isTwinRow to compare. Both rows are one state's,
// with the same type and number.
function isSameStateBill(a, b) {
  const state = a.jurisdiction
  return isTwinRow(a, b) && sessionsMatch(parseSessionString(a.session, state), parseSessionString(b.session, state))
}

// For copying text. isTwinRow lets a session that names no year ("70") through,
// so also refuse when both can be read and disagree. An unreadable session
// still passes on the title alone.
function mayShareText(bill, row) {
  if (!isTwinRow(bill, row)) return false
  const own = parseSessionString(bill.session, bill.jurisdiction)
  const theirs = parseSessionString(row.session, bill.jurisdiction)
  return !own || !theirs || sessionsMatch(own, theirs)
}

/**
 * `rows` without the second copy of any state bill: a row with no LegiScan id
 * goes when the row that has one is also in the list. Status alerts need the id.
 */
function dropTwinRows(rows) {
  return rows.filter(r => r.jurisdiction === 'US' || r.legiscan_bill_id != null || !rows.some(o =>
    o.legiscan_bill_id != null && o.jurisdiction === r.jurisdiction && o.bill_type === r.bill_type &&
    Number(o.bill_number) === Number(r.bill_number) && isSameStateBill(r, o)))
}

// When a bill's other row already has the text, copy it onto this one: no
// outside request. Returns the text, or null when there is nothing safe to
// copy. Never throws.
async function copyTextFromTwin(supabase, bill) {
  try {
    if (!supabase || !bill?.id || !bill.jurisdiction || bill.jurisdiction === 'US' ||
        !bill.bill_type || !bill.bill_number || !bill.source || !bill.title) return null

    const { data, error } = await supabase
      .from('bills')
      .select('id, source, session, title, text_version, full_text, text_fetch_last_error')
      .eq('jurisdiction', bill.jurisdiction)
      .eq('bill_type', bill.bill_type)
      .eq('bill_number', bill.bill_number)
      .not('full_text', 'is', null)
      .neq('id', bill.id)
      .limit(5)
    if (error) throw new Error(error.message)

    const twin = (data || []).find(row => mayShareText(bill, row) && !isTextOutdated(row) &&
      row.full_text?.length >= 100 && !looksLikeErrorPage(row.full_text))
    if (!twin) return null

    const text = twin.full_text
    const label = `${bill.jurisdiction} ${bill.bill_type}${bill.bill_number}`
    const { error: writeErr } = await supabase.from('bills').update({
      full_text: text,
      text_word_count: text.split(/\s+/).length,
      text_version: twin.text_version || 'scraped_pdf',
      structured_excerpt: extractStructuredExcerpt(text),
      section_topic_scores: computeSectionTopicScores(text),
      ...topicsOnTextLanded(bill, text),
      synced_at: new Date().toISOString(),
    }).eq('id', bill.id)
    if (writeErr) throw new Error(writeErr.message)
    const { error: trackErr } = await supabase.from('bills').update({
      text_fetch_attempts: 0,
      text_fetch_last_at: new Date().toISOString(),
      text_fetch_last_error: null,
    }).eq('id', bill.id)
    if (trackErr && trackErr.code !== 'PGRST204') {
      console.error('[fetchBillText] Tracking update error:', trackErr.message)
    }
    console.log(`[fetchBillText] Copied text for ${label} from its ${twin.source} row`)
    return text
  } catch (err) {
    console.error('[fetchBillText] Copy from twin row failed:', err.message)
    return null
  }
}

// Once a night, give every textless Open States row the text its LegiScan row
// already holds. It reads all of them, including bills in cooldown and bills
// the fetch queue never reaches, and makes no outside request. Never throws.
async function copyTwinTexts(supabase, { maxMs = 20 * 60 * 1000 } = {}) {
  const started = Date.now()
  const PAGE_SIZE = 1000
  const result = { copied: 0, checked: 0 }
  try {
    const byState = new Map()
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from('bills')
        .select('id, jurisdiction, bill_type, bill_number, session, source, title, subjects, topics')
        .eq('source', 'openstates')
        .is('full_text', null)
        .order('id', { ascending: true })
        .range(from, from + PAGE_SIZE - 1)
      if (error) throw new Error(error.message)
      for (const bill of data || []) {
        if (!bill.title || bill.jurisdiction === 'US') continue
        if (!byState.has(bill.jurisdiction)) byState.set(bill.jurisdiction, [])
        byState.get(bill.jurisdiction).push(bill)
      }
      if (!data || data.length < PAGE_SIZE) break
    }

    for (const [state, bills] of byState) {
      // This state's LegiScan rows that have text, without the text itself.
      const withText = new Map()
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from('bills')
          .select('bill_type, bill_number, source, session, title, text_fetch_last_error')
          .eq('jurisdiction', state)
          .eq('source', 'legiscan')
          .not('full_text', 'is', null)
          .order('id', { ascending: true })
          .range(from, from + PAGE_SIZE - 1)
        if (error) throw new Error(error.message)
        for (const row of data || []) {
          if (isTextOutdated(row)) continue
          const key = `${row.bill_type}:${row.bill_number}`
          if (!withText.has(key)) withText.set(key, [])
          withText.get(key).push(row)
        }
        if (!data || data.length < PAGE_SIZE) break
      }
      for (const bill of bills) {
        const rows = withText.get(`${bill.bill_type}:${bill.bill_number}`)
        if (!rows?.some(row => mayShareText(bill, row))) continue
        if (Date.now() - started >= maxMs) return { ...result, stoppedForTime: true }
        result.checked++
        if (await copyTextFromTwin(supabase, bill)) result.copied++
      }
    }
  } catch (err) {
    console.error('[backfill:text] Copying text between rows failed:', err.message)
  }
  if (result.copied) console.log(`[backfill:text] Copied text onto ${result.copied} bills from their other row`)
  return result
}

// allowLegiscan: false skips the LegiScan API fallback (two metered calls
// plus a 1.5s pause). Ask passes it, since it fetches on a reader's request.
// run: backfillStateTexts' per-run memory (see createTextRun). Nobody else
// passes one, and without it every host and quota is tried afresh.
// skipTwin: the caller has already tried copyTextFromTwin.
async function fetchBillText(supabase, bill, { allowLegiscan = true, run = null, skipTwin = false } = {}) {
  if (!bill || bill.full_text) return bill.full_text || null
  if (!skipTwin) {
    const copied = await copyTextFromTwin(supabase, bill)
    if (copied) return copied
  }
  if (run) run.jurisdiction = bill.jurisdiction

  // Gate: we can proceed if any of these paths is viable:
  //   - Synthesizer (URL built from metadata — zero external quota)
  //   - OpenStates hybrid (source='openstates' with openstates_id)
  //   - LegiScan-API fallback (bill has legiscan_bill_id, not in skip list)
  // Previously the gate blocked LegiScan-only states (e.g., NH) before they
  // could reach the LegiScan fallback block further down.
  const synthesizer = URL_SYNTHESIZERS[bill.jurisdiction]
  const canHybrid = bill.source === 'openstates' && bill.openstates_id
  const SKIP_LEGISCAN_FALLBACK = new Set(['ME'])
  const canLegiscan = allowLegiscan &&
    bill.legiscan_bill_id &&
    process.env.LEGISCAN_API_KEY &&
    !SKIP_LEGISCAN_FALLBACK.has(bill.jurisdiction)
  if (!synthesizer && !canHybrid && !canLegiscan) return null

  const apiKey = process.env.OPENSTATES_API_KEY
  if (!apiKey && !synthesizer) {
    console.warn('[fetchBillText] No OPENSTATES_API_KEY configured and no synthesizer for', bill.jurisdiction)
    return null
  }

  const label = `${bill.jurisdiction} ${bill.bill_type}${bill.bill_number}`
  let lastError = null
  const diag = { last: null }

  // Attempt 0: Direct URL synthesis (zero Open States quota burn).
  // For states with deterministic, stable URL patterns we can construct
  // the PDF URL from bill metadata and skip OS entirely. Falls through to
  // the OS hybrid below if synthesis misses (amended bill, non-R00-only
  // version, or a pattern variant we don't handle).
  const openStatesFirst = !!apiKey && wantsOpenStatesFirst(bill)
  const tryBuiltLinks = async () => {
    const synthUrls = builtTextLinks(bill)
    for (const url of synthUrls) {
      const text = await fetchAndExtract(url, 'pdf', diag, run)
      if (text && text.length >= 100) {
        const wordCount = text.split(/\s+/).length
        console.log(`[fetchBillText] Extracted ${wordCount} words (pdf, via synth) for ${label}`)
        if (supabase && bill.id) {
          const { error } = await supabase.from('bills').update({
            full_text: text,
            text_word_count: wordCount,
            text_version: 'scraped_pdf',
            structured_excerpt: extractStructuredExcerpt(text),
            section_topic_scores: computeSectionTopicScores(text),
            ...topicsOnTextLanded(bill, text),
            synced_at: new Date().toISOString(),
          }).eq('id', bill.id)
          if (error) { // not stored: leave the attempt count and any outdated mark
            console.error('[fetchBillText] Supabase update error:', error.message)
            return text
          }
          const { error: trackErr } = await supabase.from('bills').update({
            text_fetch_attempts: 0,
            text_fetch_last_at: new Date().toISOString(),
            text_fetch_last_error: null,
          }).eq('id', bill.id)
          if (trackErr && trackErr.code !== 'PGRST204') {
            console.error('[fetchBillText] Tracking update error:', trackErr.message)
          }
        }
        return text
      }
    }
    if (synthUrls.length) {
      console.log(`[fetchBillText] Synth missed for ${label} (${synthUrls.length} candidates)${openStatesFirst ? '' : ', falling back to Open States'}`)
    }
    return null
  }
  if (!openStatesFirst) {
    const text = await tryBuiltLinks()
    if (text) return text
  }

  // LegiScan API fallback: for bills without openstates_id that the synth
  // can't handle. 2 API calls per bill, free-tier budget 30k/month.
  // SKIP_LEGISCAN_FALLBACK set already declared in the gate above.
  // ME is skipped: ~2,100 orphan LD bills would burn ~4,200 calls in one
  // backfill run, consuming ~14% of monthly budget for a single state that
  // isn't worth prioritizing. If we ever want ME coverage, do it via a
  // purpose-built one-shot script rather than this per-call fallback.
  if (canLegiscan && !canHybrid) {
    try {
      const apiKey = process.env.LEGISCAN_API_KEY
      const billUrl = `https://api.legiscan.com/?key=${apiKey}&op=getBill&id=${bill.legiscan_bill_id}`
      const billResp = await legiscanFetch(billUrl, { timeoutMs: 15000 })
      if (billResp.ok) {
        const billData = await billResp.json()
        const latestText = billData.bill?.texts?.[billData.bill.texts.length - 1]
        if (latestText?.doc_id) {
          await new Promise(r => setTimeout(r, 1500))
          const textUrl = `https://api.legiscan.com/?key=${apiKey}&op=getBillText&id=${latestText.doc_id}`
          const textResp = await legiscanFetch(textUrl, { timeoutMs: 15000 })
          if (textResp.ok) {
            const textData = await textResp.json()
            const doc = textData.text?.doc
            if (doc) {
              const decoded = Buffer.from(doc, 'base64').toString('utf-8')
              const isPdf = decoded.slice(0, 5) === '%PDF-'
              let cleanText
              if (isPdf) {
                const PDFParse = await loadPDFParse()
                const parser = new PDFParse({ data: new Uint8Array(Buffer.from(doc, 'base64')) })
                try {
                  const parsed = await parser.getText()
                  cleanText = (parsed.text || '').replace(/\s+/g, ' ').trim()
                } finally { await parser.destroy().catch(() => {}) }
              } else {
                cleanText = decoded.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
              }
              if (cleanText && cleanText.length >= 100) {
                const wordCount = cleanText.split(/\s+/).length
                console.log(`[fetchBillText] Extracted ${wordCount} words (via legiscan-api) for ${label}`)
                if (supabase && bill.id) {
                  await supabase.from('bills').update({
                    full_text: cleanText,
                    text_word_count: wordCount,
                    text_version: latestText.type || 'legiscan',
                    structured_excerpt: extractStructuredExcerpt(cleanText),
                    section_topic_scores: computeSectionTopicScores(cleanText),
                    ...topicsOnTextLanded(bill, cleanText),
                    synced_at: new Date().toISOString(),
                    text_fetch_attempts: 0,
                    text_fetch_last_at: new Date().toISOString(),
                    text_fetch_last_error: null,
                  }).eq('id', bill.id)
                }
                return cleanText
              }
            }
          }
        }
      }
    } catch (err) {
      console.error(`[fetchBillText] legiscan-api fallback failed for ${label}: ${err.message}`)
    }
  }

  // LegiScan-sourced bills have no openstates_id, so the hybrid path below
  // can't run. If synthesis didn't hit, give up cleanly rather than issuing
  // a malformed GraphQL query.
  if (!canHybrid) {
    if (supabase && bill.id) {
      await recordTextFetchFailure(supabase, bill.id, `synth-miss no-os-id${diag.last ? ` (${diag.last})` : ''}`)
    }
    return null
  }

  // Both daily quotas are known to be spent: no more requests, and no strike.
  if (run?.openStatesSpent) return null

  // Hybrid strategy (see OS-GraphQL-vs-REST note): try GraphQL first for its
  // larger 3000/day quota. For the ~10 states where GraphQL returns degraded
  // link data (IL, NH, TN, NE, PA, IN, RI, WI, IA, MA — state-scraper bills
  // come back with missing PDF entries or null mediaType), GraphQL yields
  // nothing extractable and we fall through to REST for that bill. REST has
  // a smaller ~500/day quota but returns correct links for every state.
  //
  // Both quotas are per-day. If GraphQL is 429 we silently use REST. If REST
  // is also 429 we throw OpenStatesRateLimitError so backfillStateTexts
  // breaks its loop cleanly — at that point both daily budgets are spent
  // and further calls would just be wasted 429s.
  try {
    console.log(`[fetchBillText] Fetching versions for ${label}`)

    let result = null
    let usedSource = null

    // Attempt 1: GraphQL
    const gql = await fetchVersionsGraphQL(bill.openstates_id, apiKey)
    if (gql.versions?.length) {
      result = await walkVersionsAndExtract(gql.versions, label, diag, run)
      if (result) usedSource = 'graphql'
    }

    // Attempt 2: REST fallback, when GraphQL produced nothing usable
    if (!result) {
      const reason = gql.rateLimited ? '429' : (gql.error || `${gql.versions?.length || 0} versions produced no text`)
      console.log(`[fetchBillText] GraphQL insufficient for ${label} (${reason}), ${run?.restSpent ? 'REST already spent' : 'trying REST'}`)
      const rest = run?.restSpent ? { rateLimited: true } : await fetchVersionsREST(bill.openstates_id, apiKey)
      if (rest.rateLimited) {
        if (run) {
          run.restSpent = true
          // The state's other bills may still do fine with their built links.
          if (!openStatesFirst) run.restSpentStates.add(bill.jurisdiction)
        }
        // Both GraphQL and REST rate-limited = both daily quotas spent.
        // Bubble up to stop the backfill loop; today's bill keeps its
        // attempt counter untouched so tomorrow's run picks it up fresh.
        if (gql.rateLimited) {
          if (run) run.openStatesSpent = true
          throw new OpenStatesRateLimitError(429)
        }
        // REST quota alone hit. That says nothing about this bill, so don't
        // score a strike: striking here shelved thousands of MT/NC bills
        // whose only "failure" was our own daily quota. Leave the counter
        // untouched so a later run retries it with REST available.
        console.log(`[fetchBillText] REST 429 for ${label}; not counted as a strike`)
        return null
      }
      // Neither endpoint answered, which says nothing about this bill either.
      // (A 404 does: Open States no longer has it.)
      if (!gql.versions && rest.error && rest.error !== 'rest 404') {
        console.log(`[fetchBillText] Open States unavailable for ${label} (${rest.error}); not counted as a strike`)
        return null
      }
      if (rest.versions?.length) {
        result = await walkVersionsAndExtract(rest.versions, label, diag, run)
        if (result) usedSource = 'rest'
      }

      // Both endpoints returned empty or no-parseable-links
      if (!result) {
        if (openStatesFirst) {
          const text = await tryBuiltLinks()
          if (text) return text
        }
        const hadAny = (gql.versions?.length || 0) + (rest.versions?.length || 0)
        // Keep the 'no parseable version' prefix so existing grouping still
        // works; the suffix names the host and how it failed.
        lastError = hadAny
          ? `no parseable version${diag.last ? ` (${diag.last})` : ''}`
          : 'no versions'
        console.log(`[fetchBillText] ${lastError} for ${label}`)
        await recordTextFetchFailure(supabase, bill.id, lastError)
        return null
      }
    }

    const wordCount = result.text.split(/\s+/).length
    console.log(`[fetchBillText] Extracted ${wordCount} words (${result.format}, via ${usedSource}) for ${label}`)

    // Save to Supabase. Split into two calls so that if the text-fetch-tracking
    // migration (supabase/add_bill_text_fetch_tracking.sql) hasn't been applied
    // yet, the text still persists — we just skip the tracking reset. Prevents
    // a migration-ordering deploy from silently dropping every successfully-
    // fetched bill text.
    if (supabase && bill.id) {
      const { error } = await supabase
        .from('bills')
        .update({
          full_text: result.text,
          text_word_count: wordCount,
          text_version: result.format === 'pdf' ? 'scraped_pdf' : 'scraped_html',
          structured_excerpt: extractStructuredExcerpt(result.text),
          section_topic_scores: computeSectionTopicScores(result.text),
          ...topicsOnTextLanded(bill, result.text),
          synced_at: new Date().toISOString(),
        })
        .eq('id', bill.id)
      if (error) { // not stored: leave the attempt count and any outdated mark
        console.error(`[fetchBillText] Supabase update error:`, error.message)
        return result.text
      }

      const { error: trackErr } = await supabase
        .from('bills')
        .update({
          text_fetch_attempts: 0,
          text_fetch_last_at: new Date().toISOString(),
          text_fetch_last_error: null,
        })
        .eq('id', bill.id)
      if (trackErr && trackErr.code !== 'PGRST204') {
        console.error('[fetchBillText] Tracking update error:', trackErr.message)
      }
    }

    return result.text
  } catch (err) {
    // Let rate-limit errors bubble up so backfillStateTexts can break its
    // loop without scoring a strike against this bill.
    if (err instanceof OpenStatesRateLimitError) throw err
    console.error(`[fetchBillText] Error for ${bill.openstates_id}:`, err.message)
    await recordTextFetchFailure(supabase, bill.id, err.message?.slice(0, 200) || 'unknown')
    return null
  }
}

// What one backfillStateTexts run has learned, so that it doesn't wait on the
// same unreachable host, or ask a spent quota, again for every bill.
const DEAD_HOST_FAILURES = 3
function createTextRun() {
  return {
    jurisdiction: null,         // of the bill being fetched
    hostFailures: new Map(),    // host → connection failures in a row
    deadStates: new Set(),      // jurisdictions whose bills point at a dead host
    unreachable: new Map(),     // jurisdiction → { host, reason, skipped }, for the job's stats
    restSpent: false,           // Open States REST has answered 429
    restSpentStates: new Set(), // jurisdictions that need REST
    openStatesSpent: false,     // GraphQL has answered 429 as well
  }
}

// Count a fetch that got no usable response from the host (timeout, refused,
// reset). A host that answers, even with an error, starts again from zero.
function noteHostResult(run, host, reachable, reason = '') {
  if (!run || !host) return
  if (reachable) {
    run.hostFailures.delete(host)
    return
  }
  const failures = (run.hostFailures.get(host) || 0) + 1
  run.hostFailures.set(host, failures)
  if (failures === DEAD_HOST_FAILURES) {
    run.deadStates.add(run.jurisdiction)
    noteUnreachable(run, host, reason)
    console.log(`[fetchBillText] ${host} unreachable ${failures} times in a row; not trying it again this run`)
  }
}

// The first host seen down for a state is the one reported.
function noteUnreachable(run, host, reason) {
  if (!run.unreachable.has(run.jurisdiction)) {
    run.unreachable.set(run.jurisdiction, { host, reason, skipped: 0 })
  }
}

// Fetch a single URL and extract text. Returns null on any failure so the
// caller can try the next format/version. Falls back to a loose-TLS raw
// https.get for sites with broken cert chains (CT, MS, etc. — see
// fetchInsecure block comment).
//
// `diag` (optional) receives a short reason for the most recent failure in
// diag.last, e.g. "HTTP 403 www.ncleg.gov" or "412 chars text/html
// api.legmt.gov" (a bot-challenge page). Callers fold it into
// text_fetch_last_error so a host that refuses our server is visible in the
// DB instead of hiding behind "no parseable version".
async function fetchAndExtract(url, format, diag = null, run = null) {
  let host = ''
  try { host = new URL(url).host } catch { /* malformed link; fetch below fails */ }
  if (run?.hostFailures.get(host) >= DEAD_HOST_FAILURES) {
    run.deadStates.add(run.jurisdiction)
    // Another state may have found this host down; report its reason here too.
    const seen = [...run.unreachable.values()].find(u => u.host === host)
    noteUnreachable(run, host, seen?.reason || 'unreachable earlier this run')
    if (diag) diag.last = `skipped ${host} (unreachable this run)`
    return null
  }
  if (diag) diag.last = `no text ${host}`

  let body = null
  let contentType = ''

  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_UA,
        'Accept': format === 'pdf' ? 'application/pdf,*/*' : 'text/html,application/xhtml+xml,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    })

    if (!resp.ok) {
      noteHostResult(run, host, true)
      console.error(`[fetchBillText] ${format.toUpperCase()} fetch error: ${resp.status} for ${url.slice(0, 100)}`)
      if (diag) diag.last = `HTTP ${resp.status} ${host}`
      return null
    }

    const contentLength = parseInt(resp.headers.get('content-length') || '0', 10)
    if (contentLength && contentLength > MAX_PDF_BYTES) {
      noteHostResult(run, host, true)
      console.error(`[fetchBillText] ${format.toUpperCase()} too large (${contentLength} bytes) for ${url.slice(0, 100)}`)
      if (diag) diag.last = `PDF too large ${host}`
      return null
    }

    contentType = resp.headers.get('content-type') || ''
    body = Buffer.from(await resp.arrayBuffer())
    // Only now: a host that sends headers and then stalls is a failure too.
    noteHostResult(run, host, true)
  } catch (err) {
    if (!isCertError(err)) {
      // A link fetch can't open at all (ftp:) says nothing about the host.
      if (/^https?:/i.test(url)) noteHostResult(run, host, false, err.cause?.code || err.name || 'fetch failed')
      console.error(`[fetchBillText] ${format.toUpperCase()} fetch failed: ${err.message} (${err.cause?.code || 'no-cause'})`)
      if (diag) diag.last = `${err.cause?.code || err.name || 'fetch failed'} ${host}`
      return null
    }
    // TLS verification failed — retry with loose verification for this one
    // fetch. See fetchInsecure block comment for why this is safe.
    try {
      console.log(`[fetchBillText] Retrying ${url.slice(0, 80)} with loose TLS (${err.cause?.code})`)
      const result = await fetchInsecure(url)
      body = result.body
      contentType = result.contentType
      noteHostResult(run, host, true)
    } catch (innerErr) {
      // fetchInsecure also rejects on answers it can't use; those aren't outages.
      noteHostResult(run, host, /^HTTP \d|^response too large/.test(innerErr.message), innerErr.message.slice(0, 60))
      console.error(`[fetchBillText] ${format.toUpperCase()} loose-TLS fallback failed: ${innerErr.message}`)
      if (diag && /too large/.test(innerErr.message)) diag.last = `PDF too large ${host}`
      return null
    }
  }

  if (!body || body.byteLength === 0) return null
  if (body.byteLength > MAX_PDF_BYTES) {
    console.error(`[fetchBillText] Response too large after download (${body.byteLength} bytes)`)
    if (diag) diag.last = `PDF too large ${host}`
    return null
  }

  try {
    // Sniff magic bytes to decide which parser to use. Content-type and the
    // caller's `format` hint both lie frequently — gov sites serve PDFs with
    // text/plain content-type, or HTML via .pdf extensions. Magic bytes are
    // the only signal we can trust. Synthesizers for states like NY/SC/WV/
    // MN/CA return HTML URLs; forcing PDF-parse on them fails the whole
    // synth path with "Invalid PDF structure".
    const looksLikePdf = body.slice(0, 5).toString('latin1') === '%PDF-'
    if (looksLikePdf) {
      const PDFParse = await loadPDFParse()
      const parser = new PDFParse({ data: new Uint8Array(body) })
      try {
        const parsed = await parser.getText()
        const text = (parsed.text || '').replace(/\s+/g, ' ').trim()
        // The parser adds "-- 1 of 9 --" between pages, so a scan isn't empty.
        if (text.replace(/-- \d+ of \d+ --/g, '').trim().length < 100) {
          if (diag) diag.last = `PDF has no text layer ${host}`
          return null
        }
        return text
      } catch (err) {
        if (diag) diag.last = `PDF failed to parse ${host}`
        throw err
      } finally {
        await parser.destroy().catch(() => {})
      }
    }

    if (body.byteLength > MAX_HTML_BYTES) {
      if (diag) diag.last = `web page too large ${host}`
      return null
    }
    const html = joinJsonPages(body.toString('utf-8'))
    const text = extractTextFromHtml(html)
    if (looksLikeErrorPage(text)) {
      if (diag) diag.last = `error page ${host}`
      return null
    }
    if (diag && (!text || text.length < 100)) {
      diag.last = `${text?.length || 0} chars ${contentType.split(';')[0] || 'no-type'} ${host}`
    }
    if (text.length >= 100 && !hasBillWording(text)) {
      if (diag) diag.last = `not bill text ${host}`
      return null
    }
    return text
  } catch (err) {
    console.error(`[fetchBillText] ${format.toUpperCase()} extraction failed: ${err.message}`)
    return null
  }
}

// Ingest classifies topics from the title alone, so a bill whose title has no
// keyword hits lands with topics=[] and the ranker's hard filter drops it
// forever, even after its text arrives. When text lands, fill topics from
// title + text, but only for rows that still have none. Rows that already
// have topics keep them, and callers that didn't select topics/title
// (bill.topics undefined) are left untouched.
function topicsOnTextLanded(bill, text) {
  if (bill.topics === undefined || bill.topics?.length || !bill.title) return {}
  const topics = classifyTopics(bill.subjects || [], bill.title, text)
  return topics.length ? { topics } : {}
}

// Increment the failed-attempt counter for a bill so backfillStateTexts can
// shelf it rather than hammering the same dead URL every day. Best-effort:
// silently no-ops if the tracking migration hasn't been applied yet.
async function recordTextFetchFailure(supabase, billId, errorText) {
  if (!supabase || !billId) return
  try {
    const { data, error: readErr } = await supabase
      .from('bills')
      .select('text_fetch_attempts, text_fetch_last_error')
      .eq('id', billId)
      .maybeSingle()
    // PGRST204 = column not in schema cache (migration pending). Skip silently.
    if (readErr?.code === 'PGRST204') return
    const prev = data?.text_fetch_attempts || 0
    // Keep the mark and its date in front of the new error.
    const mark = data && isTextOutdated(data) ? `${data.text_fetch_last_error.slice(0, outdatedMark().length)}; ` : ''
    const { error: writeErr } = await supabase
      .from('bills')
      .update({
        text_fetch_attempts: prev + 1,
        text_fetch_last_at: new Date().toISOString(),
        text_fetch_last_error: (mark + (errorText || 'unknown')).slice(0, 200),
      })
      .eq('id', billId)
    if (writeErr && writeErr.code !== 'PGRST204') {
      console.error('[fetchBillText] Failed to record attempt:', writeErr.message)
    }
  } catch (err) {
    console.error('[fetchBillText] Failed to record attempt:', err.message)
  }
}

// Some sites answer a missing bill with HTTP 200 and a page long enough to pass
// for text. Only a short page that says so near the top counts: a real bill may
// contain "not found" further down.
const ERROR_PAGE = /page not found|404 (error|not found)|(page|document|file)( you (requested|are looking for))? (was|could) not (be )?found|access denied|incorrect link or an application error|(necessary|need|please|must)( to)? enable javascript/i

function looksLikeErrorPage(text) {
  const flat = (text || '').replace(/\s+/g, ' ').trim()
  return flat.length < 4000 && ERROR_PAGE.test(flat.slice(0, 300))
}

// A legislature's page about a bill (status, sponsors, staff summary) is long
// enough to pass for its text. The bill itself has an enacting or resolving
// clause or a first section. Small capitals made with tags leave a space after
// the first letter ("S ECTION 1").
const BILL_WORDING = new RegExp([
  /\bb ?e it (?:\w+,? ){0,3}(?:enacted|resolved|ordained)\b/, // Be it (further) enacted
  /\b(?:do|does|hereby) (?:hereby )?enact(?:s|ed)?\b/, // The people of the State of New York … do enact
  /\benacts?(?: as follows)? ?:/, // The People of the State of Michigan enact:
  /\br ?esolved\b/,
  /\bs ?ec(?:tion|\.)? ?1\b/,
  /§ ?1\b/,
].map(r => r.source).join('|'), 'i')

const hasBillWording = text => BILL_WORDING.test(text.replace(/\s+/g, ' '))

// Georgia serves a bill as a JSON list with one string per page. Anything else
// comes back unchanged.
function joinJsonPages(body) {
  if (!/^\s*\[\s*"/.test(body)) return body
  try {
    const pages = JSON.parse(body)
    return pages.every(p => typeof p === 'string') ? pages.join('\n').replace(/[\r\t]+/g, ' ') : body
  } catch {
    return body
  }
}

// Where the last match of `closing` ends, or 0.
function endOfLast(html, closing) {
  let end = 0
  for (const m of html.matchAll(closing)) end = m.index + m[0].length
  return end
}

// Replace `pattern` only as far as the last closing tag. Past it, every opening
// tag makes the pattern search to the end of the page for nothing, and a broken
// page full of them froze the server for most of a minute.
function replaceClosed(html, closing, pattern, replacement) {
  const end = endOfLast(html, closing)
  return html.slice(0, end).replace(pattern, replacement) + html.slice(end)
}

const stripTags = html => replaceClosed(html, />/g, /<[^>]+>/g, ' ')

const NAMED_ENTITIES = {
  nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", sect: '§', mdash: '—', ndash: '–',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
}

// &#128; to &#159; are Windows-1252 characters (curly quotes, dashes) in HTML.
function charFromEntity(code) {
  if (code >= 128 && code <= 159) return new TextDecoder('windows-1252').decode(Uint8Array.of(code))
  if (code === 160) return ' '
  const valid = code === 9 || code === 10 || code === 13 ||
    (code >= 32 && code !== 127 && code <= 0x10FFFF && !(code >= 0xD800 && code <= 0xDFFF))
  return valid ? String.fromCodePoint(code) : ''
}

// &amp; goes last, or "&amp;lt;" (the text "&lt;") would be decoded twice.
function decodeEntities(text) {
  return text
    .replace(/&nbsp;?/gi, ' ') // some pages leave out the semicolon
    .replace(/&(\w+);/g, (entity, name) => NAMED_ENTITIES[name] ?? entity)
    .replace(/&#(\d+);/g, (_, n) => charFromEntity(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => charFromEntity(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
}

/**
 * Strips HTML tags and extracts readable text from a legislature page.
 * Uses balanced-div extraction to handle nested containers (e.g., California's
 * leginfo.legislature.ca.gov which nests bill text inside div#bill_all).
 */
function extractTextFromHtml(html) {
  // Remove script and style blocks entirely
  let text = html
  for (const tag of ['script', 'style', 'nav', 'header', 'footer']) {
    text = replaceClosed(text, new RegExp(`</${tag}>`, 'gi'), new RegExp(`<${tag}[\\s\\S]*?</${tag}>`, 'gi'), '')
  }
  text = replaceClosed(text, /-->/g, /<!--[\s\S]*?-->/g, '')

  // Amended bills show the law being removed as struck text. Without the tags
  // it would read as current law, run into the wording that replaces it.
  for (const tag of ['del', 'strike', 's']) {
    text = replaceClosed(text, new RegExp(`</${tag}>`, 'gi'), new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'gi'),
      (_, old) => (/\S/.test(stripTags(old).replace(/&nbsp;?/gi, '')) ? ` [deleted: ${old}] ` : ' '))
  }

  // Try to extract from known content containers using balanced-div parsing
  // These IDs/classes are common across state legislature sites
  const containerIds = ['bill_all', 'bill_text', 'billTextContainer', 'billtext', 'bill-text', 'content_main', 'legislation']
  const containerClasses = ['bill-content', 'bill-text', 'legislation-text', 'billText']

  let extracted = null

  // Try ID-based containers first
  for (const id of containerIds) {
    const marker = text.indexOf(`id="${id}"`)
    if (marker === -1) continue
    const section = extractBalancedDiv(text, marker)
    if (section && section.length > 500) {
      extracted = section
      break
    }
  }

  // Try class-based containers
  if (!extracted) {
    for (const cls of containerClasses) {
      const marker = text.indexOf(`class="${cls}"`) !== -1
        ? text.indexOf(`class="${cls}"`)
        : text.indexOf(cls)
      if (marker === -1 || !text.slice(marker - 50, marker).includes('<div')) continue
      const section = extractBalancedDiv(text, marker)
      if (section && section.length > 500) {
        extracted = section
        break
      }
    }
  }

  // Try <article> or <main> tags
  if (!extracted) {
    const articleMatch = text.slice(0, endOfLast(text, /<\/article>/gi)).match(/<article[^>]*>([\s\S]*)<\/article>/i)
    if (articleMatch && articleMatch[1].length > 500) extracted = articleMatch[1]
  }
  if (!extracted) {
    const mainMatch = text.slice(0, endOfLast(text, /<\/main>/gi)).match(/<main[^>]*>([\s\S]*)<\/main>/i)
    if (mainMatch && mainMatch[1].length > 500) extracted = mainMatch[1]
  }

  if (extracted) text = extracted

  // Strip all remaining HTML tags
  text = stripTags(text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<\/li>/gi, '\n'))

  text = decodeEntities(text)

  // Normalize whitespace
  text = text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()

  return text
}

/**
 * Extracts content from a balanced div starting near the given marker position.
 * Handles arbitrarily nested divs by counting open/close tags.
 */
function extractBalancedDiv(html, markerIndex) {
  // Find the opening <div that contains this marker
  let start = html.lastIndexOf('<div', markerIndex)
  if (start === -1) return null

  let depth = 0
  let i = start
  while (i < html.length) {
    if (html.slice(i, i + 4).toLowerCase() === '<div') {
      depth++
      i += 4
    } else if (html.slice(i, i + 6).toLowerCase() === '</div>') {
      depth--
      if (depth === 0) {
        return html.slice(start, i + 6)
      }
      i += 6
    } else {
      i++
    }
  }
  // If unbalanced, return what we have from start to end
  return html.slice(start)
}

// ─── State backfill queue ────────────────────────────────────────────────────
// Automatically backfills 30 days of state bills over ~12 days, respecting
// the Open States 1,000/day limit. Called after daily sync completes.

async function runStateBackfill(supabase, apiKey, dailyCallBudget = 800) {
  if (!supabase || !apiKey) return { synced: 0, calls: 0, statesCompleted: [] }

  console.log(`[backfill] Starting state backfill with budget of ${dailyCallBudget} calls`)

  // Determine which states need backfill:
  // A state needs backfill if it has no bills older than 7 days
  const sevenDaysAgo = new Date(Date.now() - 7 * 86400000).toISOString()
  const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)

  // Get the oldest bill date per state
  const { data: stateStats, error: statsError } = await supabase
    .from('bills')
    .select('jurisdiction')
    .eq('source', 'openstates')
    .lt('updated_at', sevenDaysAgo)
    .limit(1)

  // Get all states that have bills in our DB
  const { data: existingStates } = await supabase
    .from('bills')
    .select('jurisdiction')
    .eq('source', 'openstates')

  const statesWithOldBills = new Set((stateStats || []).map(r => r.jurisdiction))
  const statesInDb = new Set((existingStates || []).map(r => r.jurisdiction))

  // States that need backfill = all 51 states minus those that already have old bills
  const allStates = Object.keys(STATE_NAMES)
  const statesNeedingBackfill = allStates.filter(s => !statesWithOldBills.has(s))

  if (!statesNeedingBackfill.length) {
    console.log('[backfill] All states have historical bills, no backfill needed')
    return { synced: 0, calls: 0, statesCompleted: [] }
  }

  // Sort: states already in DB first (we know they work), then alphabetical
  statesNeedingBackfill.sort((a, b) => {
    const aInDb = statesInDb.has(a) ? 0 : 1
    const bInDb = statesInDb.has(b) ? 0 : 1
    if (aInDb !== bInDb) return aInDb - bInDb
    return a.localeCompare(b)
  })

  console.log(`[backfill] ${statesNeedingBackfill.length} states need backfill: ${statesNeedingBackfill.slice(0, 10).join(', ')}...`)

  let totalSynced = 0
  let totalCalls = 0
  const statesCompleted = []

  for (const stateCode of statesNeedingBackfill) {
    if (totalCalls >= dailyCallBudget) {
      console.log(`[backfill] Daily budget exhausted (${totalCalls}/${dailyCallBudget} calls). Stopping.`)
      break
    }

    const remainingBudget = dailyCallBudget - totalCalls

    try {
      console.log(`[backfill] Backfilling ${stateCode} (${STATE_NAMES[stateCode]}), ~${remainingBudget} calls remaining`)

      const result = await syncOpenStates(supabase, apiKey, {
        since: thirtyDaysAgo,
        states: [stateCode],
      })

      totalSynced += result.synced
      totalCalls += result.calls
      statesCompleted.push(stateCode)

      console.log(`[backfill] ${stateCode}: synced ${result.synced} bills in ${result.calls} calls`)
    } catch (err) {
      console.error(`[backfill] Error backfilling ${stateCode}:`, err.message)
    }
  }

  console.log(`[backfill] Done: ${statesCompleted.length} states completed, ${totalSynced} bills synced, ${totalCalls} API calls`)
  return { synced: totalSynced, calls: totalCalls, statesCompleted }
}

// ─── Batch text fetch for state bills ────────────────────────────────────────
// Fetches full_text for state bills that don't have it, or whose text is marked
// outdated. Runs after daily sync. Open States rows are limited by its API
// quota; LegiScan-only rows are fetched from the legislature's own site, in
// states with a URL synthesizer, and use neither API.
//
// limit counts bills actually tried. Bills skipped because their state's host
// is unreachable, or needs the spent REST quota, cost nothing: no request, no
// strike, no timestamp. maxMs (default: none) stops the loop after that long.
// Text copied from a bill's other row (fromTwin) costs nothing either, and is
// done first, for every textless bill.

async function backfillStateTexts(supabase, apiKey, options = {}) {
  const { limit: maxBills = 50, maxMs = null, pauseMs = 500 } = options
  if (!supabase || !apiKey) return { synced: 0, calls: 0 }
  const startTime = Date.now()
  const COOLDOWN_STRIKES = 5
  await clearExpiredText(supabase, COOLDOWN_STRIKES)
  // First, the text we already hold on a bill's other row (see copyTwinTexts).
  const { copied: fromTwin } = await copyTwinTexts(supabase)

  // Cooldown threshold: after 5 consecutive failed attempts, skip the bill
  // for 14 days before trying again. This stops us from burning Open States
  // quota on permanently-dead URLs (withdrawn drafts, scanned PDFs with no
  // extractable text, expired legislature links) while still giving the bill
  // a second chance if anything changes upstream.
  const cooldownCutoff = new Date(Date.now() - 14 * 86400000).toISOString()

  // Find state bills that need text and are NOT currently in cooldown:
  //   - attempts < COOLDOWN_STRIKES  (fresh or lightly tried)
  //   - attempts >= COOLDOWN_STRIKES AND last attempt was > 14d ago
  // and that have somewhere to fetch it from: an Open States id, or a link we
  // can build (Montana's drafts and Maine's LD numbers, say, have neither).
  // Supabase silently caps .limit() at ~1000 rows per query, so paginate with
  // .range() until there are `want` such bills. The id makes the order exact:
  // one catalog batch shares an updated_at, and pages could repeat or miss rows.
  const PAGE_SIZE = 1000
  let shelved = 0
  const readQueue = async (where, want) => {
    const rows = []
    for (let from = 0; rows.length < want; from += PAGE_SIZE) {
      const { data: page } = await where(supabase
        .from('bills')
        .select('id, openstates_id, jurisdiction, bill_type, bill_number, session, source, title, subjects, topics, text_fetch_attempts, text_fetch_last_at, text_fetch_last_error'))
        .order('text_fetch_attempts', { ascending: true })
        .order('updated_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, from + PAGE_SIZE - 1)
      if (!page?.length) break
      for (const b of page) {
        if (b.source === 'openstates' ? !b.openstates_id : !builtTextLinks(b).length) continue
        if ((b.text_fetch_attempts || 0) >= COOLDOWN_STRIKES && b.text_fetch_last_at >= cooldownCutoff) shelved++
        else rows.push(b)
      }
      if (page.length < PAGE_SIZE) break
    }
    return rows.slice(0, want)
  }
  // Each state is read on its own and the states take turns. In one shared list
  // the thousands of bills of a few states whose sites refuse us, skipped
  // without a strike, held the front places every night and nobody else's
  // bills were ever read.
  const PER_STATE = Math.min(300, maxBills)
  const dealStates = async (states, where) => {
    const queues = []
    for (const state of states) queues.push(await readQueue(q => where(q.eq('jurisdiction', state)), PER_STATE))
    const dealt = []
    for (let i = 0; i < PER_STATE; i++) for (const queue of queues) if (queue[i]) dealt.push(queue[i])
    return dealt
  }
  const synthStates = Object.keys(URL_SYNTHESIZERS).filter(s => s !== 'US')
  // Bills readers can see with old text go first. Then the two sources take
  // turns, so a flood of new LegiScan rows can't keep Open States rows waiting.
  const outdated = await readQueue(q => q.like('text_fetch_last_error', `${OUTDATED_TEXT}%`).not('full_text', 'is', null), maxBills * 3)
  const fromOpenStates = await dealStates(Object.keys(STATE_NAMES), q => q.eq('source', 'openstates').is('full_text', null).not('openstates_id', 'is', null))
  const fromLegiscan = await dealStates(synthStates, q => q.eq('source', 'legiscan').is('full_text', null))
  const needText = [...outdated]
  for (let i = 0; i < Math.max(fromOpenStates.length, fromLegiscan.length); i++) {
    if (fromOpenStates[i]) needText.push(fromOpenStates[i])
    if (fromLegiscan[i]) needText.push(fromLegiscan[i])
  }

  if (!needText.length) {
    console.log('[backfill:text] No state bills eligible for text fetch (all in cooldown)')
    return { synced: fromTwin, fromTwin, calls: 0, skippedCooldown: shelved }
  }

  console.log(`[backfill:text] Fetching text for up to ${Math.min(maxBills, needText.length)} of ${needText.length} queued state bills (${shelved} seen in cooldown)`)
  let synced = fromTwin
  let calls = 0
  let rateLimited = false
  let attempted = 0
  let skippedDeadHost = 0
  let skippedRestSpent = 0
  let stoppedForTime = false
  const run = createTextRun()
  const loggedSkips = new Set()

  for (const bill of needText) {
    if (attempted >= maxBills) break
    if (maxMs != null && Date.now() - startTime >= maxMs) {
      console.log(`[backfill:text] Time budget of ${Math.round(maxMs / 60000)} min used; stopping with ${synced} fetched`)
      stoppedForTime = true
      break
    }
    const usesOpenStates = bill.source === 'openstates'
    if (rateLimited && usesOpenStates && (wantsOpenStatesFirst(bill) || !builtTextLinks(bill).length)) continue
    const deadHost = run.deadStates.has(bill.jurisdiction)
    if (deadHost || (usesOpenStates && run.restSpentStates.has(bill.jurisdiction))) {
      if (deadHost) {
        skippedDeadHost++
        const down = run.unreachable.get(bill.jurisdiction) || { host: '', reason: '', skipped: 0 }
        down.skipped++
        run.unreachable.set(bill.jurisdiction, down)
      } else skippedRestSpent++
      if (!loggedSkips.has(bill.jurisdiction)) {
        loggedSkips.add(bill.jurisdiction)
        console.log(`[backfill:text] Skipping the rest of ${bill.jurisdiction} this run (${deadHost ? 'host unreachable' : 'needs REST, quota spent'})`)
      }
      continue
    }
    attempted++
    try {
      const text = await fetchBillText(supabase, bill, { run, skipTwin: true, allowLegiscan: false })
      if (usesOpenStates) calls++ // at most 1 GraphQL call, plus REST when that falls short
      if (text) {
        synced++
        // The text came from another host, so this state is still worth trying.
        run.deadStates.delete(bill.jurisdiction)
      }
      // Rate limit: 500ms between calls (GraphQL limit is 2 req/sec)
      await sleep(pauseMs)
    } catch (err) {
      if (err instanceof OpenStatesRateLimitError) {
        // Daily quota exhausted — no more rows that need Open States tonight. They
        // keep their attempt counters untouched so tomorrow's run picks them up fresh.
        console.log(`[backfill:text] Open States daily quota exhausted after ${calls} calls with ${synced} fetched; only bills with a link we can build from here`)
        rateLimited = true
        continue
      }
      console.error(`[backfill:text] Error for ${bill.jurisdiction} ${bill.bill_type}${bill.bill_number}:`, err.message)
    }
  }

  console.log(`[backfill:text] Done: ${synced - fromTwin}/${attempted} texts fetched, ${fromTwin} copied from another row, ${calls} API calls, skipped ${skippedDeadHost} (dead host) + ${skippedRestSpent} (REST spent)${rateLimited ? ' (rate-limited)' : ''}`)
  const unreachable = [...run.unreachable]
    .map(([state, u]) => ({ state, ...u }))
    .sort((a, b) => b.skipped - a.skipped || a.state.localeCompare(b.state))
  if (unreachable.length) {
    console.log(`[backfill:text] Unreachable tonight: ${unreachable.map(u => `${u.state} (${u.host}, ${u.reason}, ${u.skipped} skipped)`).join('; ')}`)
  }
  return { synced, fromTwin, calls, rateLimited, skippedDeadHost, skippedRestSpent, stoppedForTime, unreachable }
}

// ─── Federal text refresh: catch amendments ─────────────────────────────────
// A bill that has text is never looked at again by the sync above, so this
// asks Congress.gov each night whether a newer version is out, for:
//   1. Pinned bills (classroom assignments) with action in the last 90 days.
//   2. Federal bills with text and action in the last 45 days, the least
//      recently checked first, up to maxFederal. New versions are often
//      published days after the vote.
// text_refreshed_at is when Congress.gov last answered for the bill, whether or
// not there was anything new. A check is one request; the text is downloaded
// only when the latest version's type isn't the stored text_version.
// maxMs stops it so the ranker that runs next isn't held up; the bills not
// reached are first in line the next night.
//
// State bills are refreshed by backfillStateTexts.

async function refreshHotBillTexts(supabase, congressApiKey, options = {}) {
  if (!supabase || !congressApiKey) return { checked: 0, refreshed: 0 }
  const { maxFederal = 500, maxMs = 30 * 60 * 1000, pauseMs = 1000 } = options
  const BASE = 'https://api.congress.gov/v3'
  const startTime = Date.now()
  const request = url => fetch(url, { headers: { 'X-Api-Key': congressApiKey }, signal: AbortSignal.timeout(20000) })
  const daysAgo = n => new Date(Date.now() - n * 86400000).toISOString()
  const COLS = 'id, bill_type, bill_number, session, text_version, text_word_count, text_refreshed_at, title, subjects, topics'

  const { data: pinned, error: pinnedErr } = await supabase
    .from('bills')
    .select(COLS)
    .gt('pinned_classroom_count', 0)
    .eq('jurisdiction', 'US')
    .gte('latest_action_date', daysAgo(90).slice(0, 10))

  const { data: active, error: activeErr } = await supabase
    .from('bills')
    .select(COLS)
    .eq('jurisdiction', 'US')
    .not('full_text', 'is', null)
    .gte('latest_action_date', daysAgo(45).slice(0, 10))
    .order('text_refreshed_at', { ascending: true, nullsFirst: true })
    .order('latest_action_date', { ascending: false })
    .limit(maxFederal)
  for (const error of [pinnedErr, activeErr]) {
    if (error) console.error('[refresh] Reading bills to check failed:', error.message)
  }

  // Skips what was checked earlier tonight. Under 24h, so a bill checked late in
  // last night's run isn't passed over.
  const cutoff = Date.now() - 20 * 3600000
  const byId = new Map([...(pinned || []), ...(active || [])].map(b => [b.id, b]))
  const candidates = [...byId.values()].filter(b => !b.text_refreshed_at || Date.parse(b.text_refreshed_at) < cutoff)
  if (!candidates.length) return { checked: 0, refreshed: 0 }

  console.log(`[refresh] Checking ${candidates.length} federal bills for text updates`)
  let checked = 0
  let refreshed = 0
  let stoppedForTime = false

  for (const bill of candidates) {
    if (Date.now() - startTime >= maxMs) {
      console.log(`[refresh] Time budget of ${Math.round(maxMs / 60000)} min used`)
      stoppedForTime = true
      break
    }
    try {
      const resp = await request(`${BASE}/bill/${bill.session}/${bill.bill_type}/${bill.bill_number}/text?format=json`)
      if (!resp.ok) throw new Error(`text versions: HTTP ${resp.status}`)
      const latest = (await resp.json()).textVersions?.[0]
      const update = {}

      // No word count means the version was recorded without its text. A version
      // not yet out as text or XML keeps the old text until the next check.
      const isNew = latest && (latest.type !== bill.text_version || !bill.text_word_count)
      const fmt = isNew && ['Formatted Text', 'Formatted XML'].map(t => latest.formats?.find(f => f.type === t)).find(f => f?.url)
      if (fmt) {
        const txtResp = await request(fmt.url)
        if (!txtResp.ok) throw new Error(`text download: HTTP ${txtResp.status}`)
        const fullText = (await txtResp.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
        if (fullText.length < 100) throw new Error(`text download: only ${fullText.length} characters`)
        Object.assign(update, {
          full_text: fullText,
          text_word_count: fullText.split(/\s+/).length,
          text_version: latest.type || 'Unknown',
          structured_excerpt: extractStructuredExcerpt(fullText),
          section_topic_scores: computeSectionTopicScores(fullText),
          ...topicsOnTextLanded(bill, fullText),
          synced_at: new Date().toISOString(),
        })
      }

      const { error } = await supabase.from('bills')
        .update({ ...update, text_refreshed_at: new Date().toISOString() })
        .eq('id', bill.id)
      if (error) throw new Error(error.message)
      checked++
      if (fmt) refreshed++
    } catch (err) {
      console.error(`[refresh] ${bill.session}-${bill.bill_type}-${bill.bill_number}:`, err.message)
    }
    await sleep(pauseMs) // Congress.gov allows 5,000 requests an hour
  }

  console.log(`[refresh] ${checked}/${candidates.length} federal bills checked, ${refreshed} had a new text version`)
  return { checked, refreshed, stoppedForTime }
}

// ─── Utilities ─────────────────────────────────────────────────────────────

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

export {
  runDailySync,
  runBackfill,
  syncCongressGov,
  congressSyncSince,
  congressTopicColumns,
  openStatesSyncSince,
  syncOpenStates,
  syncLegiScanTexts,
  syncLegiScanCatalog,
  normalizeLegiScanSession,
  parseLegiScanBillNumber,
  sanitizeLegiScanDate,
  parseSessionString,
  isSameSession,
  createCatalogMatcher,
  groupBySameColumns,
  copyTextFromTwin,
  copyTwinTexts,
  dropTwinRows,
  fetchBillText,
  runStateBackfill,
  backfillStateTexts,
  refreshHotBillTexts,
  extractTextFromHtml,
  looksLikeErrorPage,
  hasBillWording,
  classifyTopics,
  normalizeStatus,
  laterStage,
  STATE_NAMES,
  URL_SYNTHESIZERS,
  builtTextLinks,
}
