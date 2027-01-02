#!/usr/bin/env node
// "Will retry when you reconnect" has to be true. Runs the real
// src/lib/offlineQueue.js with the Supabase module and the network stubbed.
import assert from 'node:assert'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/lib/offlineQueue.js', import.meta.url), 'utf8')
  .replace(/^import .*'\.\/supabase'\s*$/m,
    'const supabase = globalThis.__supabase; const getSessionSafe = async () => globalThis.__session()')

// Object.keys(localStorage) lists the stored keys in a browser, so the stub
// keeps them as its own properties.
const storage = Object.create({
  getItem(k) { return Object.hasOwn(this, k) ? this[k] : null },
  setItem(k, v) { this[k] = String(v) },
  removeItem(k) { delete this[k] },
})
globalThis.localStorage = storage

let session = null
globalThis.__session = () => session
let dbResult = { error: null, status: 201 }
const dbCalls = []
globalThis.__supabase = {
  from: () => ({
    upsert: async (row) => { dbCalls.push(row); return dbResult },
  }),
}

const { enqueue, flush, getPendingCount } = await import('data:text/javascript,' + encodeURIComponent(source))

let sent = []
let reply = async () => ({ ok: true, status: 200 })
globalThis.fetch = async (url, options) => { sent.push({ url, options }); return reply(url) }

const status = (code) => async () => ({ ok: code >= 200 && code < 300, status: code })
const signIn = (id) => {
  session = { access_token: `token-${id}`, user: { id } }
  storage.setItem('sb-x-auth-token', JSON.stringify(session))
}
const reset = () => {
  for (const key of Object.keys(storage)) delete storage[key]
  session = null
  sent = []
  reply = status(200)
}

// Answers worth retrying keep the item; the rest remove it.
for (const code of [401, 408, 429, 500, 503]) {
  reset()
  enqueue('/complete', 'POST', { a: 1 })
  reply = status(code)
  await flush()
  assert.strictEqual(getPendingCount(), 1, `${code} keeps the item`)
}
for (const code of [200, 400, 403, 404, 409]) {
  reset()
  enqueue('/complete', 'POST', { a: 1 })
  reply = status(code)
  await flush()
  assert.strictEqual(getPendingCount(), 0, `${code} removes the item`)
}

// A network error keeps that item and everything after it.
reset()
enqueue('/a', 'POST', {})
enqueue('/b', 'POST', {})
reply = async () => { throw new TypeError('Failed to fetch') }
await flush()
assert.strictEqual(getPendingCount(), 2)
assert.strictEqual(sent.length, 1)

// An item added while a flush is running survives it.
reset()
enqueue('/a', 'POST', {})
reply = async () => { enqueue('/added-during-flush', 'POST', {}); return { ok: true, status: 200 } }
await flush()
assert.strictEqual(getPendingCount(), 1)
assert.match(storage.getItem('ck_offline_queue'), /added-during-flush/)

// Only one flush at a time.
reset()
enqueue('/a', 'POST', {})
await Promise.all([flush(), flush()])
assert.strictEqual(sent.length, 1)

// An item that never succeeds is dropped once it is a week old.
reset()
enqueue('/a', 'POST', {})
const old = JSON.parse(storage.getItem('ck_offline_queue'))
old[0].timestamp -= 8 * 24 * 60 * 60 * 1000
storage.setItem('ck_offline_queue', JSON.stringify(old))
await flush()
assert.strictEqual(getPendingCount(), 0)
assert.strictEqual(sent.length, 0)

// No token is stored, and the replay uses a fresh one.
reset()
signIn('alice')
enqueue('/a', 'POST', {}, { Authorization: 'Bearer token-alice' })
assert.doesNotMatch(storage.getItem('ck_offline_queue'), /token-alice/)
await flush()
assert.strictEqual(sent[0].options.headers.Authorization, 'Bearer token-alice')

// A signed-in student's item waits for that account and is never sent as
// another, or without sign-in.
reset()
signIn('alice')
enqueue('/a', 'POST', {})
session = null
await flush()
assert.strictEqual(sent.length, 0)
assert.strictEqual(getPendingCount(), 1)
signIn('bob')
await flush()
assert.strictEqual(sent.length, 0)
assert.strictEqual(getPendingCount(), 0)

// Sign-out during a flush: nothing else is sent, and nothing comes back.
reset()
enqueue('/a', 'POST', {})
enqueue('/b', 'POST', {})
reply = async () => { storage.removeItem('ck_offline_queue'); return { ok: false, status: 429 } }
await flush()
assert.strictEqual(sent.length, 1)
assert.strictEqual(getPendingCount(), 0)

// supabase-js reports failures in the result rather than throwing.
for (const [code, left] of [[0, 1], [401, 1], [429, 1], [503, 1], [403, 0]]) {
  reset()
  enqueue('supabase:bookmarks', 'POST', { user_id: 'u', bill_id: 'b', bill_data: {} })
  dbResult = { error: { message: 'x' }, status: code }
  await flush()
  assert.strictEqual(getPendingCount(), left, `bookmark status ${code}`)
}

console.log('offline queue: ok')
