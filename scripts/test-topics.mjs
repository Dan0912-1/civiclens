#!/usr/bin/env node
// Which topics a bill is filed under, and that the federal sync fills and keeps them.
import assert from 'node:assert/strict'
import { classifyTopics, congressTopicColumns, syncCongressGov, refreshHotBillTexts } from '../api/billSync.js'

const topics = (title, text = null, subjects = []) => classifyTopics(subjects, title, text).sort()
const filler = 'Be it enacted by the Senate and House of Representatives. '.repeat(5)

// ─── Letters inside another word are not a keyword ──────────────────────────
for (const [title, expected] of [
  ['To require the Secretary of Agriculture to convey a parcel of property of the Forest Service to Perry County, Arkansas, and for other purposes.', ['community', 'environment']],
  ['Abortion Justice Act of 2026', ['healthcare']],
  ['Health Care Price Certainty for All Americans Act', ['healthcare']],
  ['Oil and gas: notice of intention.', ['environment']],
  ['Good Government Service Act', []],
  ['Tax Credit for Student Parents Act', ['economy', 'education']],
  ['Transparent Leadership Act of 2026', []],
  ['To make revisions in title 51, United States Code, as necessary to keep the title current', []],
  ['To reauthorize the National Volcano Early Warning and Monitoring System.', []],
  ['To amend the National Trails System Act to direct a study of a scenic trail', []],
  ['Providing for the appointment of Rachel Brand as a citizen regent of the Board of Regents of the Smithsonian Institution.', []],
  ['Department of Environmental Quality; permits', ['environment']],
  ['Crossett Experimental Forest Act of 2026', ['environment']],
  ['Supplemental appropriations; developmental services; governmental entities', []],
  ['Revise the law governing household sewage treatment; wagering', []],
  ['Suspension of a license; syntax; taxi fares', []],
  ['Lieutenant Governor; duties', []],
  ['Female athletes; selections; coalitions; intoxication; hospitality', []],
]) assert.deepEqual(topics(title), expected, title)

// The same in the bill text, where two keywords are needed.
assert.deepEqual(topics('Zzz Act', 'The parent agency shall give current notice of each service, in the citizen advisory and experimental system. The lieutenant shall suspend the advisable practice.'), [])
assert.deepEqual(topics('Zzz Act', 'Each tax, and each taxpayer, is listed.'), [], 'spellings of one keyword count once')

// ─── What the topics are for ────────────────────────────────────────────────
for (const [title, topic] of [
  ['Immigration Enforcement and Asylum Reform Act', 'immigration'],
  ['Refugees and migrants: visas', 'immigration'],
  ['Relating to noncitizens and proof of citizenship', 'immigration'],
  ['Halting deportations at hospitals', 'immigration'],
  ['ICE Accountability Act', 'immigration'],
  ['Limits on ICE, in schools', 'immigration'],
  ['U.S. Immigration and Customs Enforcement; cooperation', 'immigration'],
  ['IMMIGRATION AND CUSTOMS ENFORCEMENT DETAINERS', 'immigration'],
  ['Rent control', 'housing'],
  ['Protecting Renters Act', 'housing'],
  ['Rental assistance; homelessness', 'housing'],
  ['STEM Opportunities Act', 'education'],
  ['Educational services; homeschooling', 'education'],
  ['Mental Health Justice Act of 2026', 'healthcare'],
  ['Healthcare staffing; mentally ill persons', 'healthcare'],
  ['Stem Cell Therapeutic and Research Reauthorization Act', 'healthcare'],
  ['AI LEAD Act', 'technology'],
  ['Cybersecurity and telecommunications', 'technology'],
  ['Taxes on wages; taxpayers', 'economy'],
  ['Handguns; prisoners', 'civil_rights'],
  ['FEMA; WIC; farmers', 'community'],
  ['EPA rules; forestry', 'environment'],
]) assert.ok(topics(title).includes(topic), `${topic}: ${title}`)

assert.ok(!topics('Stem Cell Therapeutic and Research Reauthorization Act').includes('education'))
for (const t of ['Ice fishing licenses', 'ICE CREAM SALES', 'JUSTICE AND POLICE SERVICE ACT']) assert.ok(!topics(t).includes('immigration'), t)
assert.ok(topics('Zzz Act', 'An officer of ICE may not enter without a warrant at the border.').includes('immigration'))

// Subject tags
assert.deepEqual(topics('', null, ['Parents', 'Laboratories', ' ']), [])
assert.deepEqual(topics('', null, ['Rental property']), ['housing'])
assert.deepEqual(topics('', null, ['Labor and industry']), ['economy'])
assert.deepEqual(topics('', null, ['Environmental quality']), ['environment'])
assert.deepEqual(topics('', null, ['Immigration']), ['immigration'])

// ─── The nightly federal upsert keeps topics that came from the text ────────
const save = { title: 'SAVE Act' }
assert.deepEqual(congressTopicColumns(save, { topics: ['civil_rights'], text_word_count: 900 }), {})
assert.deepEqual(congressTopicColumns(save, null), {}, 'stored rows unreadable: touch nothing')
assert.deepEqual(congressTopicColumns({ title: 'School Act' }, undefined), { subjects: [], topics: ['education'] }, 'new bill')
assert.deepEqual(congressTopicColumns({ title: 'School Act' }, { topics: [], text_word_count: 900 }), { subjects: [], topics: ['education'] })
assert.deepEqual(congressTopicColumns({ title: 'Good Government Service Act' }, { topics: ['immigration'], text_word_count: null }), { subjects: [], topics: [] }, 'no text yet: an old title guess is corrected')

// ─── Topics are filled when a federal bill's text arrives ───────────────────
const saveText = `${filler} To require proof of United States citizenship to register. Voting in Federal elections by naturalization.`
const formats = [{ type: 'Formatted Text', url: 'https://www.congress.gov/x.htm' }]
const realFetch = globalThis.fetch
const realTimeout = globalThis.setTimeout

// Answers each read with `reads(columns)`; records writes.
function fakeDb(reads) {
  const writes = []
  const from = () => {
    let cols = ''
    let write = null
    const q = new Proxy({}, { get: (_, name) => {
      if (name === 'then') return ok => ok(write ? { error: null } : reads(cols))
      return (...args) => {
        if (name === 'select') cols = args[0]
        if (name === 'update' || name === 'upsert') writes.push(write = args[0])
        return q
      }
    } })
    return q
  }
  return { from, writes }
}

try {
  globalThis.setTimeout = (fn, _ms, ...args) => realTimeout(fn, 0, ...args) // skip the one-second pauses

  const list = ['1', '2', '3'].map(number => ({ type: 'HR', number, title: 'SAVE Act', updateDate: '2027-01-10' }))
  let pages = [list, []]
  let asked = []
  globalThis.fetch = async url => {
    asked.push(url)
    if (url.includes('/text?')) return Response.json({ textVersions: [{ type: 'Introduced in House', formats }] })
    if (url.endsWith('x.htm')) return new Response(saveText)
    return Response.json({ bills: pages.shift() || [] })
  }
  const textRow = (id, topics) => ({ id, congress_bill_id: `120-hr-${id}`, bill_type: 'hr', bill_number: id, session: '120', title: 'SAVE Act', subjects: [], topics })
  const db = fakeDb(cols => {
    if (cols.includes('status_stage')) return { data: [{ congress_bill_id: '120-hr-1', status_stage: 'passed_one', topics: ['civil_rights'], text_word_count: 900 }] }
    if (cols.includes('subjects')) return { data: [textRow(2, []), textRow(3, ['economy'])] }
    return { data: [] }
  })
  await syncCongressGov(db, 'test-key', { congress: 120, since: '2027-01-01' })
  const upserts = db.writes.filter(w => w.congress_bill_id)
  assert.deepEqual(upserts.map(w => 'topics' in w), [false, true, true])
  assert.deepEqual(upserts.map(w => 'subjects' in w), [false, true, true])
  assert.equal(upserts[0].status_stage, 'passed_one', 'the stored stage still holds')
  const landed = db.writes.filter(w => w.full_text)
  assert.deepEqual(landed.map(w => w.topics?.slice().sort()), [['civil_rights', 'immigration'], undefined])
  assert.equal(asked.filter(u => /\/bill\/120\/hr\/\d+\?/.test(u)).length, 0, 'no extra bill detail requests')

  // A failed lookup must not replace stored topics with title guesses.
  pages = [list, []]
  const down = fakeDb(cols => cols.includes('status_stage') ? { data: null, error: { message: 'down' } } : { data: [] })
  await syncCongressGov(down, 'test-key', { congress: 120, since: '2027-01-01', metadataOnly: true })
  assert.deepEqual(down.writes.map(w => 'topics' in w), [false, false, false])

  // The nightly check for new versions fills them too.
  const hot = (id, topics) => ({ ...textRow(id, topics), text_version: 'Older', text_word_count: 5, text_refreshed_at: null })
  const hotDb = fakeDb(cols => ({ data: cols.includes('topics') ? [hot(1, []), hot(2, ['economy'])] : [] }))
  await refreshHotBillTexts(hotDb, 'test-key', { pauseMs: 0 })
  assert.deepEqual(hotDb.writes.map(w => w.topics?.slice().sort()), [['civil_rights', 'immigration'], undefined])
} finally {
  globalThis.fetch = realFetch
  globalThis.setTimeout = realTimeout
}

console.log('✓ topic tests passed')
