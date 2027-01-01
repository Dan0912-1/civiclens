// Share-post output checks, LegiScan cache freshness, and the reader's
// margin-number cleaner. Plain node + assert, no network.
import assert from 'node:assert/strict'
import { stripUrls, cleanShareDrafts } from '../api/sharePostGuards.js'
import { isBillCacheStale } from '../api/billCacheFreshness.js'
import { formatBillText, stripMarginLineNumbers } from '../src/lib/billText.js'

// ─── share-post drafts ──────────────────────────────────────────────────────
assert.equal(stripUrls('Read it: https://example.com/a?b=1. Then call.'), 'Read it:. Then call.')
assert.equal(stripUrls('Vote! www.example.org/x'), 'Vote!')
assert.equal(stripUrls('More (congress.gov/bill/1) soon\nbit.ly/abc'), 'More soon')
assert.equal(stripUrls('Mail rep@house.gov today'), 'Mail today')
const plain = 'The U.S. bill, e.g. H.R. 5, costs $2.5 million.\n\n#Schools'
assert.equal(stripUrls(plain), plain)
assert.deepEqual(
  cleanShareDrafts([{ angle: 'a', text: 'https://x.com/y 👀' }, { text: 'Call your rep.' }, null, { text: 5 }]),
  [{ angle: 'draft', text: 'Call your rep.' }],
)
assert.deepEqual(cleanShareDrafts(undefined), [])

// ─── LegiScan detail cache ──────────────────────────────────────────────────
const cached = { change_hash: 'h1', bill_data: { bill: { change_hash: 'h1' } } }
assert.equal(isBillCacheStale(cached, null), false, 'unknown bill: keep the copy')
assert.equal(isBillCacheStale(cached, 'h1'), false)
assert.equal(isBillCacheStale(cached, 'h2'), true)
// Refetched for h2 but LegiScan had already moved on to h3: neither the same
// night's h2 nor the next night's h3 costs another call.
const refetched = { change_hash: 'h2', bill_data: { bill: { change_hash: 'h3' } } }
assert.equal(isBillCacheStale(refetched, 'h2'), false)
assert.equal(isBillCacheStale(refetched, 'h3'), false)

// ─── margin line numbers vs. figures in the law ─────────────────────────────
const line = i => `the Secretary shall carry out this program ${i}`
const lines = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => line(from + i))
const page = [
  ...lines(1, 16),
  'for individuals under the age of 18 to 17',
  'create a grant program for schools and 18',
  'local agencies that serve them well 19',
  ...lines(20, 24),
].join('\n')
const gpo = 'VerDate Sep 11 2014 00:00 Jan 01, 2026 Jkt 1 PO 1 Frm 1 Fmt 1 Sfmt 1 '
const wanted = /under the age of 18 to create a grant program for schools and local agencies/
assert.match(stripMarginLineNumbers(page).replace(/\s+/g, ' '), wanted)
for (const source of [page.replace(/\n/g, ' '), gpo + page.replace(/\n/g, ' ')]) {
  assert.match(formatBillText(source).map(b => b.text).join(' '), wanted)
}
// A line number that really is missing is still stepped over.
const gap = [...lines(1, 8), ...lines(10, 16)].join('\n')
assert.doesNotMatch(stripMarginLineNumbers(gap), /\d/)

console.log('[test-share-cache-reader] passed')
