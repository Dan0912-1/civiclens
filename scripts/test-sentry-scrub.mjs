#!/usr/bin/env node
// Checks that instrument.js keeps personal data out of the server's Sentry
// reports. Runs a small Express app with the real instrument.js preloaded and
// SENTRY_DSN pointed at a fake Sentry on localhost, then reads what the SDK
// sent. Nothing leaves this machine.

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)

if (process.argv[2] === '--app') {
  const Sentry = await import('@sentry/node')
  const { default: express } = await import('express')
  const app = express()
  app.use(express.json())
  app.post('/api/personalize', async (req, res) => {
    // An outgoing call with a key in its address, like the Congress.gov ones.
    // (The key comes from the environment: reports quote nearby source lines.)
    await fetch(`${process.env.UPSTREAM}/v3/bill?api_key=${process.env.OUTGOING_KEY}`).then((r) => r.text())
    res.json({ ok: true })
  })
  app.post('/api/fails', (req) => { throw new Error(`boom ${typeof req.body}`) })
  Sentry.setupExpressErrorHandler(app)
  app.use((err, req, res, next) => { res.status(500).end() })
  const server = app.listen(0, '127.0.0.1', () => process.send(server.address().port))
  process.on('message', async () => { await Sentry.flush(5000); process.exit(0) })
} else {
  const received = []
  const fakeSentry = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    if (req.url.includes('/envelope/')) received.push(Buffer.concat(chunks).toString('utf8'))
    res.setHeader('Content-Type', 'application/json')
    res.end('{}')
  })
  await new Promise((r) => fakeSentry.listen(0, '127.0.0.1', r))
  const origin = `127.0.0.1:${fakeSentry.address().port}`

  const child = spawn(process.execPath, ['--import', './instrument.js', SELF, '--app'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, SENTRY_DSN: `http://public@${origin}/1`, UPSTREAM: `http://${origin}`, OUTGOING_KEY: 'secret-outgoing', NODE_ENV: 'test' },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  })
  const exited = new Promise((r) => child.once('exit', r))
  const watchdog = setTimeout(() => { console.error('timed out'); child.kill('SIGKILL'); process.exit(1) }, 30_000)
  const port = await new Promise((resolve, reject) => {
    child.once('message', resolve)
    child.once('exit', (code) => reject(new Error(`test app exited with ${code}`)))
  })

  for (const path of ['/api/personalize', '/api/fails']) {
    await fetch(`http://127.0.0.1:${port}${path}?zip=secret-query`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer secret-token',
        'X-Admin-Token': 'secret-admin',
        Cookie: 'session=secret-cookie',
        'X-Forwarded-For': '203.0.113.77',
        // Marks the request as sampled, so the 10% rate doesn't skip it.
        'sentry-trace': '0123456789abcdef0123456789abcdef-0123456789abcdef-1',
      },
      body: JSON.stringify({ familySituation: 'secret-body' }),
    }).then((r) => r.text())
  }
  await new Promise((r) => setTimeout(r, 300)) // let the request spans end
  child.send('flush')
  await exited
  clearTimeout(watchdog)
  fakeSentry.close()

  // An envelope is JSON lines: a header, then an item header and its payload.
  const events = received.flatMap((body) => {
    const lines = body.split('\n').filter(Boolean).map((l) => JSON.parse(l))
    return lines.slice(1).filter((_, i) => ['event', 'transaction'].includes(lines[i]?.type))
  })
  const error = events.find((e) => e.exception)
  const transaction = events.find((e) => e.type === 'transaction' && e.transaction === 'POST /api/personalize')
  assert.ok(error, 'the error was reported')
  assert.ok(transaction, 'the sampled request was reported')
  assert.ok(transaction.spans.some((s) => s.op === 'http.client'), 'the outgoing call was recorded')

  const everything = received.join('\n')
  for (const [what, value] of Object.entries({
    'request body': 'secret-body',
    authorization: 'secret-token',
    'x-admin-token': 'secret-admin',
    cookies: 'secret-cookie',
    'x-forwarded-for': '203.0.113.77',
    'query string': 'secret-query',
    'outgoing query string': 'secret-outgoing',
  })) {
    assert.ok(!everything.includes(value), `${what} must not be sent to Sentry`)
    console.log(`  ok  ${what} removed from errors and transactions`)
  }
  for (const e of [error, transaction]) {
    assert.deepEqual(Object.keys(e.request).sort(), ['method', 'url'])
    assert.match(e.request.url, /\/api\/(personalize|fails)$/)
  }
  console.log('  ok  method and path kept')
  console.log('\nsentry scrub checks passed')
}
