#!/usr/bin/env node
// Tests for src/lib/billSummary.js: the "What this bill does" excerpt every
// visitor sees on a bill page (no profile needed), and the cap the API puts
// on bill.description.
//
// Fixtures mirror the four bills from the Dec 1, 2026 signed-out QA run
// (HR 2347, HR 1, FL SB 1134, CT SB 85), as GET /api/bill and
// /api/state-bill returned them. No network.
//
// Plain node + assert to match the other scripts/test-*.mjs checks.

import assert from 'node:assert/strict'
import { officialSummaryExcerpt, capSummaryAtSentence, cleanSummaryText } from '../src/lib/billSummary.js'

let passed = 0
function check(name, fn) {
  fn()
  passed++
  console.log(`  ok  ${name}`)
}

// Whole sentences only: the excerpt ends with sentence punctuation unless it
// was cut mid-sentence, in which case it ends with an ellipsis.
const endsCleanly = s => /[.!?]["'”’)\]]*$/.test(s) || s.endsWith('…')

const HR2347_TITLE = 'Bipartisan American Affordability and Jobs Act of 2026'
const HR2347 = `${HR2347_TITLE} This bill modifies federal permitting processes to expedite a wide range of projects. It also excludes from federal income tax certain damages from lawsuits relating to sexual acts. The bill limits the scope of the National Environmental Policy Act, including by further limiting the types of federal actions that trigger environmental review, and exempting additional types of projects from environmental review. The bill also limits permit obligations under the Clean Water Act, including by narrowing the scope of review for water quality certifications, extending the term for permits issued under the National Pollutant Discharge Elimination System, and limiting the time period for review of permits for discharges of dredged or fill materials. It also shortens timelines for certain requirements concerning threatened or endangered species to expedite permits. Additionally, the bill addresses numerous aspects of energy infrastructure permitting, including by expanding the authority of the Federal Energy Regulatory Commission (FERC) to issue construction permits for certain interstate electricity transmission projects; directing FERC to establish ratepayer protections related to certain large computational loads (e.g. data centers); removing permit requirements for onshore oil and gas drilling on nonfederal land; and accelerating renewable energy, geothermal, hydropower, nuclear, or offshore energy projects.`

const HR1_TITLE = 'An act to provide for reconciliation pursuant to title II of H. Con. Res. 14.'
const HR1_HEAD = 'This act reduces taxes, reduces or increases spending for various federal programs, increases the statutory debt limit, and otherwise addresses agencies and programs throughout the federal government. &nbsp; It is known as a reconciliation bill and includes legislation submitted by several congressional committees pursuant to provisions in the FY2025 congressional budget resolution (H Con. Res. 14) that directed the committees to submit legislation to the House or Senate Budget Committee that will increase or decrease the deficit and increase the statutory debt limit by specified amounts. (Reconciliation bills are considered by Congress using expedited legislative procedures that prevent a filibuster and restrict amendments in the Senate.) TITLE I--COMMITTEE ON AGRICULTURE, NUTRITION, AND FORESTRY This title addresses a wide range of Department of Agriculture (USDA) programs, including by changing the Supplemental Nutrition Assistance Program (SNAP) and extending programs authorized by the Agriculture Improvement Act of 2018 (commonly known as the 2018 farm bill). '
const HR1_SECTION = 'Subtitle A--Nutrition (Sec. 10101)&nbsp;This section prohibits USDA from increasing the cost of the Thrifty Food Plan (TFP) based on a reevaluation of the contents of the TFP (i.e., the market basket of goods). Further, any annual adjustment to the cost of the plan must be based on the Consumer Price Index for All Urban Consumers &amp; related measures. '
// ~169 KB, the size of HR 1's real summary.
let HR1 = HR1_HEAD
while (HR1.length < 169000) HR1 += HR1_SECTION

const CT_SB85 = "To implement the Governor's budget recommendations."

check('HTML entities, &nbsp; and tags are removed', () => {
  const r = officialSummaryExcerpt('<p>This bill&nbsp;sets rules for students&#39; data &amp; privacy, and &quot;covered&quot; apps.</p><p>It takes effect&#160;in 2027 &#x2014; after a year.</p>')
  assert.ok(r)
  assert.equal(r.excerpt, 'This bill sets rules for students\' data & privacy, and "covered" apps. It takes effect in 2027 — after a year.')
  assert.doesNotMatch(r.excerpt, /&[#a-z0-9]+;|<|>| /i)
  assert.equal(cleanSummaryText('a&nbsp;&nbsp; b\n\n c'), 'a b c')
  // Not a tag: a comparison in the text survives.
  assert.equal(cleanSummaryText('income &lt; $50,000'), 'income < $50,000')
})

check('a leading bill title is stripped (HR 2347 shape)', () => {
  const r = officialSummaryExcerpt(HR2347, { title: HR2347_TITLE })
  assert.ok(r)
  assert.ok(r.excerpt.startsWith('This bill modifies federal permitting processes'), r.excerpt)
  assert.ok(!r.excerpt.includes(HR2347_TITLE))
  assert.ok(endsCleanly(r.excerpt))
  assert.ok(r.excerpt.length <= 700)
  assert.equal(r.hasMore, true)
  // Whole sentences: the excerpt is a prefix of the summary after the title.
  assert.ok(HR2347.slice(HR2347_TITLE.length + 1).startsWith(r.excerpt))
})

check('title stripping ignores case and whitespace', () => {
  const r = officialSummaryExcerpt(`BIPARTISAN  american affordability\nand jobs act OF 2026. ${HR2347.slice(HR2347_TITLE.length + 1)}`, { title: HR2347_TITLE })
  assert.ok(r.excerpt.startsWith('This bill modifies'), r.excerpt)
  // A title that is only a prefix of a longer word is not stripped.
  const r2 = officialSummaryExcerpt('Actions taken by the state board are reviewed every two years by the legislature.', { title: 'Act' })
  assert.ok(r2.excerpt.startsWith('Actions taken'), r2.excerpt)
})

check('169 KB input returns at most 700 characters of whole sentences (HR 1)', () => {
  assert.ok(HR1.length >= 169000)
  const r = officialSummaryExcerpt(HR1, { title: HR1_TITLE })
  assert.ok(r)
  assert.ok(r.excerpt.length <= 700, `${r.excerpt.length} chars`)
  assert.ok(r.excerpt.startsWith('This act reduces taxes'), r.excerpt)
  assert.ok(endsCleanly(r.excerpt) && !r.excerpt.endsWith('…'), r.excerpt)
  assert.doesNotMatch(r.excerpt, /&nbsp;| /)
  // "H Con. Res. 14" doesn't end a sentence.
  assert.ok(r.excerpt.includes('(H Con. Res. 14) that directed'), r.excerpt)
  assert.equal(r.hasMore, true)
})

check('at most 4 sentences, at least 1', () => {
  const short = 'One thing happens here. Two things happen. Three now. Four is here. Five is too many. Six.'
  const r = officialSummaryExcerpt(short)
  assert.equal(r.excerpt, 'One thing happens here. Two things happen. Three now. Four is here.')
  assert.equal(r.hasMore, true)
  // One 500-character sentence already passes the ~450 target: no second one.
  const long = `${'this clause is long enough to pass the target length for an excerpt, '.repeat(7)}and it ends here. Second sentence.`
  const r2 = officialSummaryExcerpt(`T${long.slice(1)}`)
  assert.ok(r2.excerpt.endsWith('ends here.'), r2.excerpt)
  assert.equal(r2.hasMore, true)
})

check('51-character CT SB 85 description is returned as-is', () => {
  const r = officialSummaryExcerpt(CT_SB85, { title: 'An Act Authorizing And Adjusting Bonds Of The State, Concerning The Uconn 2000 Program And Establishing Grant Programs For Certain Municipalities' })
  assert.deepEqual(r, { excerpt: CT_SB85, hasMore: false })
})

check('empty or missing description returns null (FL SB 1134)', () => {
  assert.equal(officialSummaryExcerpt('', { title: 'Official Actions of Local Governments' }), null)
  assert.equal(officialSummaryExcerpt(null), null)
  assert.equal(officialSummaryExcerpt(undefined), null)
  assert.equal(officialSummaryExcerpt('&nbsp; <p> </p>'), null)
})

check('a description equal to the title returns null', () => {
  const title = 'An Act Concerning The Protection Of Student Data On School-Issued Devices'
  assert.equal(officialSummaryExcerpt(title, { title }), null)
  assert.equal(officialSummaryExcerpt(`${title.toUpperCase()}.`, { title }), null)
  assert.equal(officialSummaryExcerpt(`  ${title.replace(/ /g, '  ')} `, { title }), null)
})

check('under 40 characters returns null', () => {
  assert.equal(officialSummaryExcerpt('Relating to schools.'), null)
})

check('text with no sentence punctuation truncates at a word boundary', () => {
  const words = 'establishes a grant program for school districts to expand access to mental health services'
  let text = ''
  while (text.length < 1200) text += `${words} `
  const r = officialSummaryExcerpt(text.trim())
  assert.ok(r)
  assert.ok(r.excerpt.endsWith('…'))
  assert.ok(r.excerpt.length <= 700)
  const body = r.excerpt.slice(0, -1)
  // Ends on a whole word from the source.
  assert.ok(text.startsWith(`${body} `), JSON.stringify(body.slice(-40)))
  assert.equal(r.hasMore, true)
  // Short text with no punctuation is kept whole.
  const s = officialSummaryExcerpt('Requires every public high school to offer a civics course')
  assert.deepEqual(s, { excerpt: 'Requires every public high school to offer a civics course', hasMore: false })
})

check('never more than 700 characters', () => {
  const samples = [HR1, HR2347, 'A'.repeat(5000), `${'word '.repeat(2000)}.`, `${'Short one. '.repeat(400)}`,
    `${'x'.repeat(590)}. ${'y'.repeat(105)}. Third.`]
  for (const s of samples) {
    const r = officialSummaryExcerpt(s)
    assert.ok(r && r.excerpt.length <= 700, `${r?.excerpt.length}`)
  }
})

check('API cap: HR 1 trimmed to a sentence end under 6,000 characters', () => {
  const capped = capSummaryAtSentence(HR1, 6000)
  assert.ok(capped.length <= 6000 && capped.length > 3000, `${capped.length}`)
  assert.ok(HR1.startsWith(capped))
  assert.match(capped, /[.!?)]$/)
  // The page's excerpt is the same before and after the cap.
  assert.deepEqual(officialSummaryExcerpt(capped, { title: HR1_TITLE }), officialSummaryExcerpt(HR1, { title: HR1_TITLE }))
})

check('API cap leaves short text, empty values and non-strings alone', () => {
  assert.equal(capSummaryAtSentence(HR2347, 6000), HR2347)
  assert.equal(capSummaryAtSentence(CT_SB85, 6000), CT_SB85)
  assert.equal(capSummaryAtSentence('', 6000), '')
  assert.equal(capSummaryAtSentence(null, 6000), null)
})

check('API cap never ends inside an entity or a tag', () => {
  const noStops = `${'alpha&nbsp;beta <b class="x">gamma</b> '.repeat(400)}`
  const capped = capSummaryAtSentence(noStops, 6000)
  assert.ok(capped.length <= 6000)
  assert.doesNotMatch(capped, /&[#a-z0-9]*$|<[^>]*$/i)
})

console.log(`\n${passed} bill summary checks passed`)
