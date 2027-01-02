#!/usr/bin/env node
import assert from 'node:assert/strict'
import { deduplicateCompanionBills, titleSimilarity } from '../api/companionBills.js'
import {
  parseBillNumberQuery, exactBillMatches, attachStateSessions,
  narrowSearchHits, searchHasMore, storedBillTypes, billRowToSearchCard,
  keywordTerms, termFilter, compareKeywordHits, chamberFromBillType,
} from '../api/billSearch.js'
import { searchLocalBills, browseBills, parseBrowseParams, topUpStateFeed } from '../api/billBrowse.js'
import { billHref } from '../src/lib/billUrl.js'
import { makeBillId } from '../src/lib/billId.js'
import { shownUnderChamber } from '../src/lib/chamber.js'

const federal = parseBillNumberQuery('S. 5225', 'US')
assert.deepEqual(
  { type: federal.type, number: federal.number },
  { type: 's', number: 5225 }
)
assert.deepEqual(
  exactBillMatches([
    { type: 'hr', number: 5225 },
    { type: 's', number: 5225 },
    { type: 's', number: 225 },
  ], federal),
  [{ type: 's', number: 5225 }]
)

const state = parseBillNumberQuery('S 5225', 'CT')
assert.equal(state.type, 'sb')
assert.deepEqual(
  exactBillMatches([{ type: 'hb', number: 5225 }], state),
  [],
  'a missing state senate bill must not be substituted with a house bill'
)

assert.equal(parseBillNumberQuery('student loans', 'US'), null)
// State search hits link to the canonical page, not the redirecting
// /bill/0/hb/5323?legiscan_id= URL (QA batch 7).
const hit = { type: 'hb', number: 5323, state: 'CT', isStateBill: true, legiscan_bill_id: 1987654, congress: 0 }
assert.equal(billHref(hit), '/bill/0/hb/5323?legiscan_id=1987654')
const [linked, unstored, mismatched, federalHit] = attachStateSessions([
  hit,
  { ...hit, number: 5557, legiscan_bill_id: 1987000 },
  { ...hit, number: 5518, legiscan_bill_id: 1987111 },
  { type: 'hr', number: 5323, state: 'US', legiscan_bill_id: 1987654, congress: 119 },
], [
  { legiscan_bill_id: 1987654, jurisdiction: 'CT', bill_type: 'hb', bill_number: 5323, session: '2026' },
  // Same id stored against a different bill: not trusted.
  { legiscan_bill_id: 1987111, jurisdiction: 'CT', bill_type: 'sb', bill_number: 5518, session: '2026' },
])
assert.equal(billHref(linked), '/states/ct/2026/hb/5323')
assert.equal(billHref(unstored), '/bill/0/hb/5557?legiscan_id=1987000')
assert.equal(billHref(mismatched), '/bill/0/hb/5518?legiscan_id=1987111')
assert.equal(billHref(federalHit), '/bill/119/hr/5323?legiscan_id=1987654')
assert.deepEqual(attachStateSessions([hit], null), [hit])

// The exact bill survives companion dedupe, which keeps the first of two
// bills with near-identical titles; keyword searches are still deduped.
const companions = [{ type: 's', number: 9, title: 'Same Act' }, { type: 'hr', number: 1, title: 'Same Act' }]
const keepFirst = (bills) => bills.slice(0, 1)
assert.deepEqual(narrowSearchHits(companions, parseBillNumberQuery('HR 1', 'US'), keepFirst), [companions[1]])
assert.deepEqual(narrowSearchHits(companions, null, keepFirst), [companions[0]])

// LegiScan search pages hold 50 hits.
assert.equal(searchHasMore(1, 35), false)
assert.equal(searchHasMore(1, 50), false)
assert.equal(searchHasMore(1, 51), true)
assert.equal(searchHasMore(2, 100), false)
assert.equal(searchHasMore(1, '120'), true)
assert.equal(searchHasMore(1, undefined), false)
assert.equal(searchHasMore(20, 5000), false, 'page 20 is the last one the endpoint serves')

assert.deepEqual(storedBillTypes('sb', 'NY'), ['sb', 's'])
assert.deepEqual(storedBillTypes('hb', 'MA'), ['hb', 'h'])
assert.deepEqual(storedBillTypes('hjr', 'CT'), ['hjr'])
assert.deepEqual(storedBillTypes('s', 'US'), ['s'])

// A bills row becomes the same card a LegiScan hit does.
const ctRow = {
  jurisdiction: 'CT', session: '2026', bill_type: 'hb', bill_number: 5323, title: 'An Act Concerning Tests',
  legiscan_bill_id: 1987654, latest_action: 'Signed by the Governor', latest_action_date: '2026-06-04', status_stage: 'enacted',
}
const ctCard = billRowToSearchCard(ctRow, 'HB 5323')
assert.equal(billHref(ctCard), '/states/ct/2026/hb/5323')
assert.equal(makeBillId(ctCard), 'ls-1987654')
assert.equal(ctCard.isStateBill, true)
assert.equal(ctCard.congress, 0)
assert.equal(ctCard.originChamber, 'House')
assert.equal(ctCard.statusStage, 'enacted')
assert.equal(ctCard.searchTerm, 'HB 5323')
assert.equal(billRowToSearchCard({ ...ctRow, bill_type: 'sb' }).originChamber, 'Senate')
// Every field the LegiScan transforms in server.js produce.
for (const k of ['congress', 'type', 'number', 'title', 'originChamber', 'latestAction', 'latestActionDate', 'url',
  'updateDate', 'searchTerm', 'legiscan_bill_id', 'state', 'isStateBill', 'statusStage']) assert.ok(k in ctCard, k)

// Federal: the row's own Congress, not today's.
const hr1 = { jurisdiction: 'US', session: '118', congress_bill_id: '118-hr-1', bill_type: 'hr', bill_number: 1, title: 'Old H.R. 1' }
const hr1Card = billRowToSearchCard(hr1)
assert.equal(hr1Card.congress, 118)
assert.equal(billHref(hr1Card), '/bill/118/hr/1')
assert.equal(makeBillId(hr1Card), 'hr1-118')
assert.equal(hr1Card.latestAction, 'No recent action')
assert.ok(!('isStateBill' in hr1Card))
assert.equal(billRowToSearchCard({ ...hr1, congress_bill_id: null }).congress, 118)

// Rows that can't be linked are dropped, never guessed.
assert.equal(billRowToSearchCard({ ...hr1, congress_bill_id: null, session: null }), null)
assert.equal(billRowToSearchCard({ ...ctRow, session: null, legiscan_bill_id: null }), null)
assert.equal(billHref(billRowToSearchCard({ ...ctRow, session: null })), '/bill/0/hb/5323?legiscan_id=1987654')

// searchLocalBills, against a stand-in for the Supabase query builder.
function fakeDb(result) {
  const calls = []
  const query = new Proxy({}, {
    get: (_, name) => name === 'then'
      ? (resolve) => resolve(result)
      : (...args) => { calls.push([name, ...args]); return query },
  })
  return { calls, from: query.from }
}
const called = (db, name) => db.calls.filter(([n]) => n === name).map(([, ...args]) => args)

let db = fakeDb({ data: [ctRow, { ...ctRow, session: '2024', legiscan_bill_id: null }], error: null })
const sessions = await searchLocalBills(db, { level: 'CT', q: 'HB 5323', billNumber: parseBillNumberQuery('HB 5323', 'CT') })
assert.deepEqual(sessions.map((b) => billHref(b)), ['/states/ct/2026/hb/5323', '/states/ct/2024/hb/5323'])
assert.deepEqual(called(db, 'in'), [['bill_type', ['hb', 'h']]])
assert.deepEqual(called(db, 'eq'), [['jurisdiction', 'CT'], ['bill_number', 5323]], 'not limited to feed_eligible')
assert.deepEqual(called(db, 'order')[0], ['latest_action_date', { ascending: false, nullsFirst: false }])

db = fakeDb({ data: [ctRow], error: null })
assert.equal((await searchLocalBills(db, { level: 'CT', q: 'school, housing' })).length, 1)
assert.deepEqual(called(db, 'or'), [
  ['title.ilike."%school%",description.ilike."%school%"'],
  ['title.ilike."%housing%",description.ilike."%housing%"'],
])
// One bill stored by both sources is listed once, as the row with a LegiScan id.
{
  const title = 'An Act Concerning School Lunch Programs'
  const ls = { ...ctRow, title, session: '2026 Regular Session', source: 'legiscan', feed_eligible: true }
  const os = { ...ls, session: '2026', source: 'openstates', legiscan_bill_id: null, topics: [] }
  for (const [other, kept] of [
    [os, 1],
    [{ ...os, session: '2024' }, 2],
    [{ ...os, session: 'unreadable' }, 2],
    [{ ...os, title: 'An Act Concerning Highway Repairs' }, 2],
    [{ ...os, bill_number: 9 }, 2],
  ]) {
    const result = { data: [other, ls], error: null, count: 2 }
    const cards = await searchLocalBills(fakeDb(result), { level: 'CT', q: 'lunch' })
    assert.equal(cards.filter((c) => c.legiscan_bill_id).length, 1)
    assert.equal(cards.length, kept, JSON.stringify(other))
    const page = await browseBills(fakeDb(result), parseBrowseParams({ level: 'CT' }).params)
    assert.equal(page.nextOffset, 2, 'paging still counts both rows')
    assert.equal(page.bills.length, kept, JSON.stringify(other))
  }
}
// Nothing left to filter on must not list the whole table.
assert.deepEqual(await searchLocalBills(fakeDb({ data: [ctRow], error: null }), { level: 'CT', q: '住宅' }), [])
await assert.rejects(searchLocalBills(fakeDb({ data: null, error: { message: 'down' } }), { level: 'CT', q: 'housing' }), /down/)
await assert.rejects(searchLocalBills(null, { level: 'CT', q: 'housing' }))

// State prefixes beyond HB / SB are bill numbers, matched against the spelling
// either sync source stored. Federal searches don't learn any of them.
for (const [q, level, types] of [
  ['AB 5', 'CA', ['ab', 'a']], ['a1234', 'NY', ['a', 'ab']], ['S 1234', 'NY', ['sb', 's']],
  ['H. 12', 'MA', ['hb', 'h']], ['HF 3', 'MN', ['hf']], ['SF 3', 'IA', ['sf']],
  ['LB 7', 'NE', ['lb']], ['LD 9', 'ME', ['ld']], ['ACA 1', 'CA', ['aca']], ['SCA 1', 'CA', ['sca']],
  ['AJR 2', 'CA', ['ajr']], ['ACR 2', 'CA', ['acr']], ['SJR 2', 'CA', ['sjr']], ['SCR 2', 'CA', ['scr']],
  ['HJR 2', 'CT', ['hjr']], ['HCR 2', 'CT', ['hcr']], ['SR 4', 'GA', ['sr']], ['HR 4', 'GA', ['hr', 'hb', 'h']],
]) assert.deepEqual(parseBillNumberQuery(q, level)?.types, types, `${level} ${q}`)
for (const q of ['AB 5', 'A 5', 'H 5', 'HF 5', 'LB 5', 'LD 5', 'SR 5', 'ACA 5']) {
  assert.equal(parseBillNumberQuery(q, 'US'), null, `federal ${q} stays a keyword`)
}
assert.deepEqual(parseBillNumberQuery('HR 1', 'US').types, ['hr'])
assert.equal(parseBillNumberQuery('constructor 5', 'CA'), null)
assert.equal(parseBillNumberQuery('covid 19', 'CA'), null)
assert.deepEqual(
  exactBillMatches([{ type: 's', number: 1234 }, { type: 'a', number: 1234 }], parseBillNumberQuery('S 1234', 'NY')),
  [{ type: 's', number: 1234 }],
)

// Short words match whole words (plural allowed); long ones as substrings.
const pg = (q) => keywordTerms(q).map((t) => t.pattern)
assert.deepEqual(pg('AI'), ['\\yais?\\y'])
assert.deepEqual(pg('guns'), ['\\y(hand|shot|machine)?gun'])
// "gun" finds its compounds, and still nothing that merely contains the letters.
{
  const [gun] = keywordTerms('gun')
  const re = new RegExp(gun.pattern.replaceAll('\\y', '\\b'), 'i')
  for (const hit of ['Gun safety', 'guns', 'gunshot', 'Handgun Permits', 'handguns', 'shotgun', 'machinegun', 'machine gun']) assert.match(hit, re, hit)
  for (const miss of ['Burgundy', 'begun', 'Shogun', 'firearm']) assert.doesNotMatch(miss, re, miss)
  assert.equal(termFilter(gun), 'title.imatch."\\\\y(hand|shot|machine)?gun",description.imatch."\\\\y(hand|shot|machine)?gun"')
}
assert.deepEqual(
  [{ title: 'Budget' }, { title: 'Handgun Permits Act' }].sort(compareKeywordHits('gun')).map((b) => b.title),
  ['Handgun Permits Act', 'Budget'],
)
assert.deepEqual(keywordTerms('firearms taxes classes news').map((t) => t.stem), ['firearm', 'tax', 'class', 'news'])
assert.deepEqual(keywordTerms('the Act of a bill for schools').map((t) => t.stem), ['school'])
assert.deepEqual(keywordTerms('act').map((t) => t.stem), ['act'], 'only stopwords: still a filter')
assert.deepEqual(pg('u.s.'), ['\\yu\\.s'])
assert.deepEqual(pg('k-12'), [null], 'four characters: substring, as before')
assert.deepEqual(keywordTerms('. - \' (*) ,'), [])
// A backslash is doubled inside PostgREST's quoted value.
assert.equal(termFilter(keywordTerms('ai')[0]), 'title.imatch."\\\\yais?\\\\y",description.imatch."\\\\yais?\\\\y"')
assert.equal(termFilter(keywordTerms('firearms')[0]), 'title.ilike."%firearm%",description.ilike."%firearm%"')
// Filter syntax and regex characters in a query never reach the filter raw.
assert.doesNotMatch(keywordTerms('a),id.gt.0 "x*y" [z+').map(termFilter).join(' '), /[[\]*+"]x|\),id|\[z|z\+/)

// Keyword order: every word in the title, then LegiScan relevance, then date.
const kw = (title, searchRelevance, updateDate) => ({ title, searchRelevance, updateDate })
const order = (q, bills) => [...bills].sort(compareKeywordHits(q)).map((b) => b.title)
assert.deepEqual(order('minimum wage', [
  kw('Budget', 40, '2026-12-01'),
  kw('Raise the Wage Act', 99, '2025-01-01'),
  kw('Wage floor: a new minimum', 60, '2025-01-01'),
  kw('Minimum Wage Study', 60, '2026-01-01'),
]), ['Minimum Wage Study', 'Wage floor: a new minimum', 'Raise the Wage Act', 'Budget'])
assert.deepEqual(order('AI', [kw('Maintaining supply chains', 90), kw('AI Safety Act', 10)]), ['AI Safety Act', 'Maintaining supply chains'])

// Chamber implied by the type, for rows stored without origin_chamber.
for (const [type, want] of [['s', 'Senate'], ['sf', 'Senate'], ['jrs', 'Senate'], ['h', 'House'], ['ab', 'House'], ['a', 'House'], ['jrh', 'House'], ['ld', null], ['gm', null]]) {
  assert.equal(chamberFromBillType(type, 'VT'), want, type)
}
assert.equal(chamberFromBillType('lb', 'NE'), null)
// The feed uses the same rule for federal rows with no stored chamber.
for (const [type, want] of [['s', 'Senate'], ['sjres', 'Senate'], ['sconres', 'Senate'], ['hr', 'House'], ['hjres', 'House'], ['hconres', 'House']]) {
  assert.equal(chamberFromBillType(type, 'US'), want, type)
}
const browseCalls = async (raw) => {
  const calls = fakeDb({ data: [], error: null, count: 24 }) // a state with enough ranked bills
  await browseBills(calls, parseBrowseParams(raw).params)
  return calls
}
db = await browseCalls({ level: 'NC', chamber: 'senate' })
// Types that name no chamber (LD, CACR) are listed under both.
const noChamber = 'and(origin_chamber.is.null,bill_type.not.like.h*,bill_type.not.like.a*,bill_type.not.like.s*,bill_type.neq.jrh,bill_type.neq.jrs)'
assert.deepEqual(called(db, 'or'), [[`origin_chamber.eq.Senate,and(origin_chamber.is.null,or(bill_type.like.s*,bill_type.eq.jrs)),${noChamber}`]])
assert.equal(billRowToSearchCard({ ...ctRow, jurisdiction: 'ME', bill_type: 'ld', origin_chamber: null }).originChamber, '')
for (const chip of ['All', 'House', 'Senate']) {
  assert.ok(shownUnderChamber({ state: 'ME', originChamber: '' }, chip), chip)
  assert.ok(shownUnderChamber({ state: 'NE', originChamber: 'House' }, chip), chip)
}
assert.ok(shownUnderChamber({ state: 'CT', originChamber: 'House' }, 'House'))
assert.ok(!shownUnderChamber({ state: 'CT', originChamber: 'House' }, 'Senate'))
for (const level of ['NE', 'DC']) {
  db = await browseCalls({ level, chamber: 'House' })
  assert.deepEqual(called(db, 'or'), [], `${level} has one chamber: nothing to filter`)
}
db = await browseCalls({ level: 'NY', q: 'S 1234' })
assert.deepEqual(called(db, 'in'), [['bill_type', ['sb', 's']]])

// A state with almost no ranked bills (its site refuses our server, so there is
// no text) still has a list and a feed, from a stand-in `bills` table.
{
  const today = new Date().toISOString().slice(0, 10)
  const ago = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
  const value = (v) => (v === 'true' ? true : v)
  const ops = {
    eq: (a, b) => a === b,
    is: (a, b) => (a ?? null) === (b === 'null' ? null : b),
    gte: (a, b) => a != null && a >= b,
    lte: (a, b) => a != null && a <= b,
    in: (a, b) => b.includes(a),
    overlaps: (a, b) => (a || []).some((t) => b.includes(t)),
    imatch: (a, b) => new RegExp(b, 'i').test(a),
  }
  const table = (rows) => {
    const reads = []
    const from = () => {
      let hit = [...rows]
      const sorts = []
      let head = false
      const keep = (test) => { hit = hit.filter(test); return q }
      const answer = (from = 0, to = Infinity) => {
        const count = hit.length
        hit.sort((a, b) => sorts.map((s) => s(a, b)).find(Boolean) || 0)
        return { data: head ? null : hit.slice(from, to + 1).map((r) => ({ ...r })), count, error: null }
      }
      const q = {
        select(_, opts) { head = !!opts?.head; reads.push(head ? 'count' : 'rows'); return q },
        neq: (c, v) => keep((r) => (v === '{}' ? r[c]?.length > 0 : r[c] !== v)),
        not: (c, op, v) => keep((r) => !ops[op](r[c], v)),
        or: (text) => {
          const tests = text.split(',').map((t) => /^(\w+)\.(\w+)\.(.*)$/.exec(t))
          return keep((r) => tests.some(([, c, op, v]) => ops[op](r[c], value(v))))
        },
        order(c, { ascending }) {
          sorts.push((a, b) => {
            const [x, y] = [a[c] ?? null, b[c] ?? null]
            if (x === y) return 0
            if (x === null || y === null) return x === null ? 1 : -1
            return (x < y ? -1 : 1) * (ascending ? 1 : -1)
          })
          return q
        },
        range: async (a, b) => answer(a, b),
        limit: async (n) => answer(0, n - 1),
        then: (ok) => Promise.resolve(answer()).then(ok),
      }
      for (const op of ['eq', 'is', 'gte', 'in', 'overlaps']) q[op] = (c, v) => keep((r) => ops[op](r[c], v))
      return q
    }
    return { from, reads }
  }
  let n = 100
  const mt = (over) => ({
    id: ++n, jurisdiction: 'MT', session: '2025', bill_type: 'hb', bill_number: n, title: `Revise school law ${n}`,
    topics: ['education'], status_stage: 'introduced', latest_action: 'Referred', latest_action_date: ago(n - 100), feed_eligible: false, full_text: null, ...over,
  })
  const plain = Array.from({ length: 30 }, () => mt())
  const hidden = [
    mt({ title: 'Honoring the Bobcats', latest_action_date: today }),
    mt({ topics: [], latest_action_date: today }),
    mt({ latest_action: 'Effective Date', latest_action_date: '2099-07-01' }),
    mt({ jurisdiction: 'ND' }),
  ]
  const undated = mt({ latest_action_date: null })
  const education = { tags: ['education'] }
  const browse = (db, over = {}) => browseBills(db, parseBrowseParams({ level: 'MT', ...over }).params, education)
  const numbers = (page) => page.bills.map((b) => Number(b.billLabel.split(' ')[1]))

  const db = table([...hidden, undated, ...[...plain].reverse()])
  const first = await browse(db)
  assert.deepEqual(db.reads, ['count', 'rows'], 'one extra query')
  const second = await browse(db, { offset: first.nextOffset })
  assert.equal(first.total, 31)
  assert.equal(first.hasMore, true)
  assert.deepEqual([...numbers(first), ...numbers(second)], [...plain, undated].map((r) => r.bill_number), 'newest first, no repeats across pages')
  assert.equal(second.hasMore, false)
  assert.equal((await browse(db, { stage: 'law' })).total, 0, 'filters still apply')

  // Ranked bills lead, except when the reader asks for the latest action.
  const ranked = mt({ feed_eligible: true, full_text: 'text', text_word_count: 900, feed_priority_score: 20, latest_action_date: ago(400) })
  const few = table([...plain, ranked])
  assert.equal(numbers(await browse(few))[0], ranked.bill_number)
  assert.equal(numbers(await browse(few, { sort: 'recent' }))[0], plain[0].bill_number)

  // A state with a page of ranked bills lists only those.
  const full = Array.from({ length: 24 }, (_, i) => mt({ feed_eligible: true, topics: i ? ['housing'] : ['education'] }))
  assert.deepEqual(numbers(await browse(table([...full, ...plain]))), [full[0].bill_number])

  const feed = (rows, have = []) => topUpStateFeed(table(rows), have, { state: 'MT', interests: ['education'], columns: '*' })
  const filled = await feed([...hidden, ...plain])
  assert.deepEqual(filled.map((b) => b.id), plain.slice(0, 20).map((b) => b.id))
  assert.ok(filled.every((b) => b.textMissing), 'marked, so the feed does not go looking for the text')
  const withText = Array.from({ length: 3 }, () => mt({ full_text: 'text', text_word_count: 900 }))
  assert.deepEqual((await feed([...plain, ...withText])).map((b) => [b.id, b.textMissing]), withText.map((b) => [b.id, undefined]))
  assert.deepEqual((await feed([...plain, ...withText.slice(1)])).slice(0, 3).map((b) => !!b.textMissing), [false, false, true])
  assert.equal((await feed(plain, withText)).length, 3, 'enough already: no reads')
}

// Companion merge: same bill in two chambers, yes; a short title inside a longer one, no.
{
  const us = title => ({ title, state: 'US' })
  assert.equal(titleSimilarity('Raise the Wage Act of 2025', 'Raise the Wage Act'), 1)
  assert.ok(titleSimilarity('Education Act', 'Higher Education Student Loan Transparency Act') < 0.85)
  const kept = deduplicateCompanionBills([
    us('Raise the Wage Act of 2025'),
    us('Raise the Wage Act'),
    us('Education Act'),
    us('Higher Education Student Loan Transparency Act'),
    us('To protect student privacy, and for other purposes.'),
    us('To protect student privacy.'),
    { title: 'Education Act', state: 'CT' },
  ]).map(b => `${b.state}:${b.title}`)
  assert.deepEqual(kept, [
    'US:Raise the Wage Act of 2025',
    'US:Education Act',
    'US:Higher Education Student Loan Transparency Act',
    'US:To protect student privacy, and for other purposes.',
    'CT:Education Act',
  ])
}

console.log('✓ exact bill-number search identity tests passed')
