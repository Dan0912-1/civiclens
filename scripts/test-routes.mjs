#!/usr/bin/env node
// Every page address works, everything else is a 404, and each public page's
// raw HTML has its own title, description and canonical. Reads vercel.json and
// dist/, so run it after `npm run build` (`npm run verify` does).
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createResolver } from './lib/vercel-routes.mjs'
import { caseRedirects, isCaseRedirect } from './lib/case-redirects.mjs'
import { ROUTE_PATHS, isKnownPath } from '../src/lib/routes.js'
import { PUBLIC_PAGES, routeMeta } from '../src/lib/routeMeta.js'
import { TOPIC_SLUGS } from '../src/lib/topicsMeta.js'
import { socialTitle } from '../src/lib/pageMeta.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const RAILWAY = 'https://civiclens-production-07ed.up.railway.app'
const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'
const SLACK = 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)'
const UUID = '3f2b8c1e-9d4a-4c6b-8f0e-1a2b3c4d5e6f'

assert.ok(existsSync(join(ROOT, 'dist', '404.html')), 'run `npm run build` first')
const resolve = createResolver(ROOT)
let passed = 0
function test(name, fn) {
  try { fn(); passed++ } catch (err) { console.error(`✗ ${name}\n  ${err.message}`); process.exitCode = 1 }
}
const page = (r) => r.file?.slice(join(ROOT, 'dist').length + 1)

// ── The three route lists agree ─────────────────────────────────────────────

const app = readFileSync(join(ROOT, 'src', 'App.jsx'), 'utf8')
const vercel = JSON.parse(readFileSync(join(ROOT, 'vercel.json'), 'utf8'))
const bare = (p) => p.replace(/\([^)]*\)/g, '')

test('App.jsx and src/lib/routes.js list the same routes', () => {
  const inApp = [...app.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1])
  // App.jsx has one route for every topic.
  const listed = new Set(ROUTE_PATHS.map((p) => (p.startsWith('/topics/') ? '/topics/:slug' : bare(p))))
  assert.deepEqual(inApp.sort(), [...listed].sort())
})
test('vercel.json serves every route in src/lib/routes.js, with the same limits', () => {
  const served = new Set([
    '/', // dist/index.html
    ...vercel.rewrites.filter((r) => r.destination.startsWith('/')).map((r) => r.source),
    ...vercel.redirects.filter((r) => !r.has).map((r) => r.source),
  ])
  for (const path of ROUTE_PATHS) assert.ok(served.has(path), `${path} is missing from vercel.json`)
})
test('no catch-all rewrite', () => {
  assert.ok(!vercel.rewrites.some((r) => /^\/\(\.\*\)$|^\/:path\*$/.test(r.source)))
})
test('the build writes the pages vercel.json serves', () => {
  assert.equal(vercel.buildCommand, 'npm run build')
  for (const { destination } of vercel.rewrites) {
    if (!destination.startsWith('/')) continue
    assert.ok(existsSync(join(ROOT, 'dist', destination)), `${destination} was not built`)
  }
})

// ── Valid addresses ─────────────────────────────────────────────────────────

const VALID = {
  '/': 'index.html',
  ...Object.fromEntries(Object.keys(PUBLIC_PAGES).map((p) => [p, `prerender${p}.html`])),
  ...Object.fromEntries(TOPIC_SLUGS.map((s) => [`/topics/${s}`, `prerender/topics/${s}.html`])),
  '/support': 'prerender/contact.html',
  '/bill/119/hr/1': 'prerender/bill.html',
  '/bill/119/hjres/152': 'prerender/bill.html',
  '/bill/0/sb/89?legiscan_id=1234567': 'prerender/bill.html',
  '/bill/119/hr/1?gcr=abc': 'prerender/bill.html',
  '/states/ct/2026/hb/5477': 'prerender/bill.html',
  '/states/CA/2025-2026/ab/12': 'prerender/bill.html',
  '/states/ct/sb/89': 'prerender/bill.html',
  '/profile': 'prerender/app.html',
  '/results': 'prerender/app.html',
  '/bookmarks': 'prerender/app.html',
  '/settings': 'prerender/app.html',
  '/admin': 'prerender/app.html',
  '/__ui': 'prerender/app.html',
  '/classroom/join': 'prerender/join.html',
  '/classroom/join/ABC123': 'prerender/join.html',
  '/classroom/view/abc123': 'prerender/app.html',
  [`/classroom/${UUID}`]: 'prerender/app.html',
  '/classroom?create=1': 'prerender/classroom.html',
  // Sign-in and Google Classroom return here with parameters.
  '/?code=0f5b1c&state=x': 'index.html',
  '/classroom?google=connected': 'prerender/classroom.html',
  '/search?q=student%20loans&tab=state&state=CT': 'prerender/search.html',
  '/search?ask=1': 'prerender/search.html',
}
for (const [url, file] of Object.entries(VALID)) {
  test(`200 ${url}`, () => {
    const r = resolve(url, { userAgent: BROWSER })
    assert.equal(r.status, 200)
    assert.equal(page(r), file)
    assert.ok(isKnownPath(url.split('?')[0]), 'the app itself would show "Page not found"')
  })
}

for (const url of [
  '/sw.js', '/registerSW.js', '/manifest.webmanifest', '/robots.txt', '/favicon.ico', '/og-image.png',
  '/og-classroom.png', '/logo-192.png', '/logo-512.png', '/apple-touch-icon.png', '/classroom-guard.js',
  '/.well-known/apple-app-site-association', '/.well-known/assetlinks.json',
]) {
  test(`200 ${url} (file)`, () => assert.equal(page(resolve(url)), url.slice(1)))
}
test('app-link files stay JSON', () => {
  for (const f of ['apple-app-site-association', 'assetlinks.json']) {
    assert.equal(resolve(`/.well-known/${f}`).headers['content-type'], 'application/json')
  }
})

for (const [url, target] of [
  ['/api/bill/119/hr/1?legiscan_id=5', '/api/bill/119/hr/1?legiscan_id=5'],
  ['/api/google/oauth/callback?code=a&state=b', '/api/google/oauth/callback?code=a&state=b'],
  ['/sitemap.xml', '/sitemap.xml'],
  ['/sitemaps/static.xml', '/sitemaps/static.xml'],
  ['/og/bill/119/hr/1', '/og/bill/119/hr/1'],
]) {
  test(`API ${url}`, () => assert.equal(new URL(resolve(url).proxy).href.split('&path=')[0].replace(/([?&])path=[^&]*/, ''), RAILWAY + target))
}

for (const ua of [GOOGLEBOT, SLACK]) {
  test(`crawlers get the bill and topic renderer (${ua.slice(0, 24)})`, () => {
    for (const [url, target] of [
      ['/bill/119/hr/1', '/render/bill/119/hr/1'],
      ['/bill/119/hr/99999999', '/render/bill/119/hr/99999999'],
      ['/states/ct/2026/hb/5477', '/render/states/ct/2026/hb/5477'],
      ['/topics/education', '/render/topic/education'],
      ['/topics/nope', '/render/topic/nope'],
    ]) assert.equal(new URL(resolve(url, { userAgent: ua }).proxy).pathname, target)
    assert.equal(page(resolve('/classroom', { userAgent: ua })), 'prerender/classroom.html')
  })
}

// Apps whose name was once in the crawler list also have in-app browsers, and
// the people using them get the app.
test('in-app browsers get the app, their crawlers the renderer', () => {
  const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'
  for (const app of ['[Pinterest/iOS]', 'Flipboard/4.3', 'Tumblr/35.0']) {
    assert.equal(resolve('/bill/119/hr/1', { userAgent: `${phone} ${app}` }).proxy, undefined, app)
  }
  for (const userAgent of ['Pinterestbot/1.0', 'FlipboardProxy/1.1']) {
    assert.equal(new URL(resolve('/bill/119/hr/1', { userAgent }).proxy).pathname, '/render/bill/119/hr/1')
  }
})

// ── Everything else is a 404 ────────────────────────────────────────────────

for (const url of [
  '/this-page-does-not-exist-xyz', '/classroom.', '/classroom/nope', `/classroom/${UUID}/extra`, '/topics/nope',
  '/topics/constructor', '/about/team', '/bill', '/bill/119', '/bill/119/hr', '/bill/abc/hr/1', '/states/ct',
  '/states/connecticut/2026/hb/1', '/index.php', '/wp-login.php', '/assets/index-old.js', '/auth/callback', '/404',
]) {
  test(`404 ${url}`, () => {
    for (const userAgent of [BROWSER, GOOGLEBOT]) {
      const r = resolve(url, { userAgent })
      // A crawler’s bill or topic request is answered, with a 404, by the renderer.
      if (r.proxy) { assert.match(r.proxy, /\/render\/(topic|bill|states)\//); continue }
      assert.equal(r.status, 404)
      assert.equal(page(r), '404.html')
    }
    assert.ok(!isKnownPath(url), 'the app itself would not show "Page not found"')
  })
}

// ── One address per page ────────────────────────────────────────────────────

const WWW = { host: 'www.capitolkey.org' }
for (const [url, opts, location] of [
  ['/about/', {}, '/about'],
  ['/classroom/?utm_source=newsletter&utm_medium=email', {}, '/classroom?utm_source=newsletter&utm_medium=email'],
  ['/bill/119/hr/1/', {}, '/bill/119/hr/1'],
  ['/', WWW, 'https://capitolkey.org/'],
  ['/?utm_source=x', WWW, 'https://capitolkey.org/?utm_source=x'],
  ['/bill/119/hr/1?utm_source=x&utm_campaign=y', WWW, 'https://capitolkey.org/bill/119/hr/1?utm_source=x&utm_campaign=y'],
  ['/faq?utm_source=x', {}, '/about?utm_source=x#faq'],
  ['/classrooms', {}, '/classroom'],
  ['/classrooms/join/ABC123', {}, '/classroom/join/ABC123'],
  ['/educators', {}, '/classroom'],
]) {
  test(`308 ${opts.host || ''}${url}`, () => {
    const r = resolve(url, opts)
    assert.equal(r.status, 308)
    assert.equal(r.location, location)
  })
}
// ── Any casing of an address reaches the page ───────────────────────────────

test('vercel.json has the any-casing redirects (npm run sync:case-redirects)', () => {
  const generated = vercel.redirects.filter(isCaseRedirect)
  assert.deepEqual(generated, caseRedirects(vercel.redirects.filter((r) => !isCaseRedirect(r))))
})
test('the model is case-sensitive, as Vercel is', () => {
  // No redirect covers these, so only a loose model would answer them.
  for (const url of ['/API/health', '/Sitemap.xml', '/SW.js', '/.Well-Known/assetlinks.json']) {
    assert.equal(resolve(url).status, 404, url)
  }
})

/** Follows redirects the way a browser does. */
function follow(url, opts = {}) {
  let at = url, host = opts.host, hops = 0
  for (;;) {
    const r = resolve(at, { ...opts, host })
    if (!r.location) return { ...r, url: at, hops }
    assert.ok(++hops <= 4, `redirect loop at ${at}`)
    const next = new URL(r.location, `https://${host || 'capitolkey.org'}`)
    host = next.host
    at = next.pathname + next.search
  }
}

const CASINGS = {
  upper: (w) => w.toUpperCase(),
  capitalised: (w) => w.replace(/[a-z]+/g, (x) => x[0].toUpperCase() + x.slice(1)),
  'first only': (w) => w.replace(/[a-z]/, (c) => c.toUpperCase()),
  'last only': (w) => w.replace(/[a-z](?=[^a-z]*$)/, (c) => c.toUpperCase()),
  mixed: (w) => [...w].map((c, i) => (i % 2 ? c.toUpperCase() : c)).join(''),
}
// Mixed-case values that must arrive untouched.
const VALUES = {
  congress: '119', state: 'cT', session: '2025-2026a', type: 'hJres', number: '152',
  code: 'aBc12Z', id: '3F2b8c1e-9D4a-4c6b-8f0e-1a2B3c4d5E6f',
}
const QUERY = '?q=Student%20Loans&Gcr=aBcD&utm_source=X'
const MOVED = { '/educators': '/classroom', '/classrooms': '/classroom', '/faq': '/about' }

for (const route of ROUTE_PATHS.filter((p) => p !== '/')) {
  const [, words, params = ''] = /^([^:]*[^:/])(\/:.*)?$/.exec(route)
  const rest = bare(params).replace(/:([a-z]+)/g, (_, name) => VALUES[name])
  test(`${route} in its own casing does not redirect for casing`, () => {
    const r = follow(words + rest + QUERY)
    assert.equal(r.status, 200)
    assert.equal(r.hops, MOVED[route] ? 1 : 0)
  })
  for (const [name, recase] of Object.entries(CASINGS)) {
    const url = recase(words) + rest
    test(`any casing: ${url} (${name})`, () => {
      assert.notEqual(url, words + rest)
      for (const userAgent of [BROWSER, GOOGLEBOT]) {
        const first = resolve(url + QUERY, { userAgent })
        assert.equal(first.status, 308)
        const r = follow(url + QUERY, { userAgent })
        assert.equal(r.status, 200)
        assert.equal(r.hops, 1)
        // Same page, same values, same query, to the letter.
        assert.equal(r.url, (MOVED[route] || words) + rest + QUERY)
        assert.equal(r.proxy || page(r), resolve(r.url, { userAgent }).proxy || page(resolve(r.url)))
      }
      // With a trailing slash, and on www, it takes more hops and still lands.
      for (const [u, host] of [[`${url}/`], [url, WWW.host], [`${url}/`, WWW.host]]) {
        const r = follow(u + QUERY, { host })
        assert.equal(r.status, 200)
        assert.equal(r.url, (MOVED[route] || words) + rest + QUERY)
      }
    })
  }
}
test('the addresses reported from production', () => {
  for (const [from, to] of Object.entries({
    '/Classroom': '/classroom',
    '/ABOUT': '/about',
    '/topics/Education': '/topics/education',
    '/Search?q=climate': '/search?q=climate',
    '/classroom/Join/ABC123': '/classroom/join/ABC123',
    '/Classroom/join/ABC123': '/classroom/join/ABC123',
    '/Classrooms/join/ABC123': '/classroom/join/ABC123',
  })) {
    const r = follow(from)
    assert.equal(r.status, 200, from)
    assert.equal(r.url, to)
  }
})
test('other casings do not make unknown addresses, files or the API match', () => {
  for (const url of [
    '/Nope', '/Classroom.', '/Classroom/Nope', '/Topics/Nope', '/TOPICS/Education/extra', '/About/Team', '/Bill/119',
    '/Bill/abc/hr/1', '/States/connecticut/2026/hb/1', '/Abouts', '/xAbout', '/x/About', '/API/health', '/Assets/index.js',
    '/assets/Index-AbC123.js', '/404', '/Index.html', '/OG-image.png',
  ]) {
    const r = resolve(url)
    assert.equal(r.status, 404, url)
    assert.equal(r.location, undefined, url)
  }
  for (const url of ['/api/Bill/119/HR/1', '/api/classroom/ABC', '/og/bill/119/HR/1']) {
    assert.ok(resolve(url).proxy?.includes(url), url)
  }
})
test('www keeps answering the app-link files and the API itself', () => {
  assert.equal(resolve('/.well-known/apple-app-site-association', WWW).status, 200)
  assert.ok(resolve('/api/health', WWW).proxy)
})

// ── Head tags in the raw HTML ───────────────────────────────────────────────

const decode = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
function head(file) {
  const html = readFileSync(file, 'utf8')
  const one = (re) => {
    const all = [...html.matchAll(re)]
    assert.ok(all.length <= 1, `${re} appears ${all.length} times`)
    return all[0] ? decode(all[0][1]) : null
  }
  const meta = (attr, key) => one(new RegExp(`<meta ${attr}="${key}" content="([^"]*)"`, 'g'))
  return {
    html, meta,
    title: one(/<title>([^<]*)<\/title>/g),
    canonical: one(/<link rel="canonical" href="([^"]*)"/g),
    body: html.slice(html.indexOf('<body>')).replace(/<[^>]+>/g, ' '),
  }
}

const own = [...Object.keys(PUBLIC_PAGES), ...TOPIC_SLUGS.map((s) => `/topics/${s}`), '/']
for (const path of own) {
  test(`head tags ${path}`, () => {
    const want = routeMeta(path)
    const h = head(resolve(path).file)
    assert.equal(h.title, want.title)
    assert.equal(h.canonical, `https://capitolkey.org${path}`)
    for (const [attr, key] of [['name', 'description'], ['property', 'og:description'], ['name', 'twitter:description']]) {
      assert.equal(h.meta(attr, key), want.description)
    }
    assert.equal(h.meta('property', 'og:title'), socialTitle(want.title))
    assert.equal(h.meta('name', 'twitter:title'), socialTitle(want.title))
    assert.equal(h.meta('name', 'twitter:card'), 'summary_large_image')
    assert.equal(h.meta('property', 'og:url'), `https://capitolkey.org${path}`)
    assert.equal(h.meta('property', 'og:image'), `https://capitolkey.org${want.image}`)
    assert.equal(h.meta('name', 'twitter:image'), `https://capitolkey.org${want.image}`)
    assert.equal(h.meta('name', 'robots'), null)
    assert.ok(existsSync(join(ROOT, 'dist', want.image)))
    assert.ok(want.description.length <= 160, `description is ${want.description.length} characters`)
    if (path !== '/') assert.match(h.html, /data-prerendered[\s\S]*<h1/)
  })
}
test('titles and descriptions are all different', () => {
  for (const key of ['title', 'description']) {
    assert.equal(new Set(own.map((p) => routeMeta(p)[key])).size, own.length)
  }
})
test('/classroom has the agreed copy', () => {
  const h = head(resolve('/classroom').file)
  assert.equal(h.title, 'CapitolKey for Classrooms')
  assert.equal(h.meta('name', 'description'), 'Create a class, share a join code, and assign real bills. See which students completed each assignment. Free and nonpartisan.')
  assert.equal(h.meta('property', 'og:image'), 'https://capitolkey.org/og-classroom.png')
  assert.match(h.body, /Sign in to create a class/)
  assert.match(h.body, /Join with code/)
})
test('/classroom shows returning visitors the loading message, and everyone else the introduction', () => {
  const { html } = head(resolve('/classroom').file)
  // Hidden unless classroom-guard.js says otherwise.
  const [, loading] = html.match(/<\/main><div data-returning hidden>(<main[\s\S]*?<\/main>)<\/div>/)
  assert.match(loading, /Loading classrooms\.\.\./)
  assert.equal(html.match(/Loading classrooms/g).length, 1)
  assert.match(html, /<div[^>]*data-nav-auth[^>]*><button[^>]*>Sign in<\/button>/)
  // Every rule needs the guard's class and stops at the HTML React replaces.
  const rules = [...html.matchAll(/^\s*(\S.*?) \{ [^}]+ \}$/gm)].map((m) => m[1]).filter((s) => s.includes('ck-has-classes'))
  assert.equal(rules.length, 3)
  for (const rule of rules) assert.match(rule, /^\.ck-has-classes \[data-static\] /)
  assert.ok(html.indexOf('classroom-guard.js') < html.indexOf('</head>'))
  assert.ok(!head(resolve('/about').file).html.includes('ck-has-classes'))
})
test('404 page is useful and stays out of search', () => {
  const h = head(resolve('/nope').file)
  assert.equal(h.title, 'Page not found | CapitolKey')
  assert.equal(h.canonical, null)
  assert.equal(h.meta('name', 'robots'), 'noindex')
  assert.match(h.html, /<form[^>]*action="\/search"/)
  assert.match(h.html, /name="q"/)
})
test('shells claim no canonical', () => {
  for (const url of ['/bill/119/hr/1', '/profile']) {
    const h = head(resolve(url).file)
    assert.equal(h.canonical, null)
    assert.equal(h.meta('property', 'og:url'), null)
    assert.equal(h.meta('name', 'robots'), null)
  }
})
test('Organization and WebSite data on the homepage only', () => {
  const home = head(resolve('/').file).html
  const data = JSON.parse(home.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])
  assert.deepEqual(data['@graph'].map((x) => x['@type']), ['Organization', 'WebSite'])
  assert.ok(!head(resolve('/about').file).html.includes('ld+json'))
})

console.log(`[test-routes] ${passed} passed${process.exitCode ? ', some FAILED' : ''}`)
