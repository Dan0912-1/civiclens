#!/usr/bin/env node
// Who analytics may measure, and what it may be told (src/lib/analyticsPrivacy.js).
import assert from 'node:assert'
import { analyticsOptedOut, hasJoinCode, redactJoinCodes } from '../src/lib/analyticsPrivacy.js'

const store = new Map()
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null }
const browser = (signals) => Object.defineProperty(globalThis, 'navigator', { value: signals, configurable: true })

browser({})
assert.strictEqual(analyticsOptedOut(), false)
browser({ globalPrivacyControl: true })
assert.strictEqual(analyticsOptedOut(), true)
browser({ doNotTrack: '1' })
assert.strictEqual(analyticsOptedOut(), true)
browser({})
store.set('ck_coppa_restricted', JSON.stringify({ until: Date.now() + 60000 }))
assert.strictEqual(analyticsOptedOut(), true)
store.set('ck_coppa_restricted', JSON.stringify({ until: Date.now() - 1 }))
assert.strictEqual(analyticsOptedOut(), false)

const site = 'https://capitolkey.org'
assert.deepStrictEqual(
  redactJoinCodes({
    properties: { $current_url: `${site}/classroom/join/AB12CD?x=1`, $pathname: '/Classroom/View/ab12cd', n: 3 },
    $set_once: { $initial_referrer: `${site}/x?next=%2Fclassroom%2Fjoin%2FAB12CD` },
    heat: { [`${site}/classroom/view/AB12CD`]: [1] },
  }),
  {
    properties: { $current_url: `${site}/classroom/join/CODE?x=1`, $pathname: '/Classroom/View/CODE', n: 3 },
    $set_once: { $initial_referrer: `${site}/x?next=%2Fclassroom%2Fjoin%2FCODE` },
    heat: { [`${site}/classroom/view/CODE`]: [1] },
  },
)
assert.strictEqual(hasJoinCode(`${site}/classroom/join/AB12CD`), true)
assert.strictEqual(hasJoinCode(`${site}/classroom/join/CODEXY`), true)
for (const path of ['/classroom/join', '/classrooms', '/classroom/0b1e7c9a-1111-2222-3333-444455556666']) {
  assert.strictEqual(hasJoinCode(site + path), false, path)
}

console.log('analytics privacy: ok')
