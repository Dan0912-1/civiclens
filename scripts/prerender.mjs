#!/usr/bin/env node
// Writes real HTML for the site's public pages, after `vite build`.
//
// The app draws everything in the browser, so every address used to answer
// with the homepage's title, description and canonical over an empty body:
// link previews and crawlers that don't run JavaScript saw nothing else. This
// renders each public page once at build time and saves it with its own head
// tags (src/lib/routeMeta.js). vercel.json serves the files:
//
//   dist/prerender/<page>.html         /classroom, /about, /topics, ...
//   dist/prerender/topics/<slug>.html  /topics/<slug> (browsers; crawlers get
//                                      the version with bills from the API)
//   dist/prerender/bill.html           bill pages: an empty shell that starts
//                                      loading the bill page's code at once
//   dist/prerender/app.html            personal pages: an empty shell
//   dist/404.html                      Vercel sends it, with a 404 status, for
//                                      any address vercel.json doesn't list
//
// dist/index.html stays the homepage, and is all the iOS and Android apps use.
// They are built with `vite build` alone (`npm run cap:sync`).

import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist')
const SSR_OUT = join(ROOT, 'node_modules', '.cache', 'ck-prerender')
const ORIGIN = 'https://capitolkey.org'

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const manifest = JSON.parse(await readFile(join(DIST, '.vite', 'manifest.json'), 'utf8'))
const template = await readFile(join(DIST, 'index.html'), 'utf8')

await build({
  root: ROOT,
  configFile: false,
  logLevel: 'warn',
  plugins: [react()],
  // No session and no network at build time.
  define: {
    'import.meta.env.VITE_SUPABASE_URL': '""',
    'import.meta.env.VITE_SUPABASE_ANON_KEY': '""',
    __APP_VERSION__: '"build"',
  },
  build: {
    ssr: 'src/entry-server.jsx', outDir: SSR_OUT, emptyOutDir: true, copyPublicDir: false,
    rollupOptions: { output: { entryFileNames: 'entry.mjs' } },
  },
  ssr: { noExternal: true },
})
const { renderPage, renderClassroomsLoading, routeMeta, socialTitle, PUBLIC_PAGES, NOT_FOUND_META, TOPIC_SLUGS } =
  await import(pathToFileURL(join(SSR_OUT, 'entry.mjs')))

// ── <head> ──────────────────────────────────────────────────────────────────

// Replaces one tag of index.html, and fails the build if it isn't there: a
// page must never go out with the homepage's title because a tag moved.
function swap(html, pattern, replacement) {
  if (!pattern.test(html)) throw new Error(`[prerender] index.html has no ${pattern}`)
  return html.replace(pattern, () => replacement)
}

const metaTag = (attr, key) => new RegExp(`<meta ${attr}="${key}" content="[^"]*" />`)

function withHead(meta) {
  const social = socialTitle(meta.title)
  let html = template
  html = swap(html, /<title>[^<]*<\/title>/, `<title>${esc(meta.title)}</title>`)
  for (const [attr, key, value] of [
    ['name', 'description', meta.description],
    ['property', 'og:title', social],
    ['property', 'og:description', meta.description],
    ['property', 'og:image', `${ORIGIN}${meta.image}`],
    ['name', 'twitter:title', social],
    ['name', 'twitter:description', meta.description],
    ['name', 'twitter:image', `${ORIGIN}${meta.image}`],
  ]) html = swap(html, metaTag(attr, key), `<meta ${attr}="${key}" content="${esc(value)}" />`)

  const canonical = meta.canonical && esc(meta.canonical)
  html = swap(html, /<link rel="canonical" href="[^"]*" \/>/, [
    canonical && `<link rel="canonical" href="${canonical}" />`,
    meta.noindex && '<meta name="robots" content="noindex" />',
    meta.imageAlt && `<meta property="og:image:alt" content="${esc(meta.imageAlt)}" />`,
  ].filter(Boolean).join('\n    '))
  html = swap(html, metaTag('property', 'og:url'), canonical ? `<meta property="og:url" content="${canonical}" />` : '')
  // The homepage's structured data.
  html = swap(html, /\s*<!-- Who runs the site(?:(?!-->)[\s\S])*-->\s*<script type="application\/ld\+json">[\s\S]*?<\/script>/, '')
  return html
}

// ── Assets ──────────────────────────────────────────────────────────────────

// Tags for the page's own code and styles, so they load alongside the main
// bundle instead of after it has run.
function assetTags(source) {
  const css = new Set()
  const js = new Set()
  const seen = new Set()
  ;(function visit(key) {
    const chunk = manifest[key]
    if (!chunk || seen.has(key)) return
    seen.add(key)
    if (!chunk.isEntry) js.add(chunk.file)
    for (const file of chunk.css || []) css.add(file)
    for (const dep of chunk.imports || []) visit(dep)
  })(source)
  if (!manifest[source]) throw new Error(`[prerender] ${source} is not in the build manifest`)
  return [
    ...[...css].map((f) => `<link rel="stylesheet" crossorigin href="/${f}">`),
    ...[...js].map((f) => `<link rel="modulepreload" crossorigin href="/${f}">`),
  ].filter((tag) => !template.includes(tag.match(/href="([^"]+)"/)[1]))
}

// The fonts at the top of the page. Text now shows before the stylesheet's own
// font requests finish, so without these it would reflow as each one landed.
const FONTS = {
  text: '@fontsource/source-sans-3/files/source-sans-3-latin-400-normal.woff2',
  display: '@fontsource/playfair-display/files/playfair-display-latin-700-normal.woff2',
  serif: '@fontsource/source-serif-4/files/source-serif-4-latin-400-normal.woff2',
}
function fontTags(names) {
  return names.map((name) => {
    // By suffix: a linked node_modules puts another path in front.
    const asset = manifest[Object.keys(manifest).find((key) => key.endsWith(`node_modules/${FONTS[name]}`))]
    if (!asset) throw new Error(`[prerender] ${FONTS[name]} is not in the build manifest`)
    return `<link rel="preload" as="font" type="font/woff2" crossorigin href="/${asset.file}">`
  })
}

function page({ meta, source, body = '', head = [], fonts = ['text', 'display', 'serif'] }) {
  let html = withHead(meta)
  const tags = [...fontTags(fonts), ...head, ...(source ? assetTags(source) : [])]
  if (tags.length) html = html.replace('</head>', () => `  ${tags.join('\n    ')}\n  </head>`)
  if (body) {
    // display:contents: the wrapper only marks the HTML React will replace.
    html = swap(html, /<div id="root"><\/div>/,
      `<div id="root" data-prerendered><div data-static style="display:contents">${body}</div></div>`)
  }
  return html
}

async function write(file, html) {
  const out = join(DIST, file)
  await mkdir(dirname(out), { recursive: true })
  await writeFile(out, html)
}

// ── Pages ───────────────────────────────────────────────────────────────────

const SOURCES = {
  '/classroom': 'TeacherDashboard', '/about': 'About', '/ask': 'Ask', '/search': 'Search',
  '/topics': 'TopicsIndex', '/contact': 'Contact', '/privacy': 'Privacy', '/terms': 'Terms',
}

// /classroom is built signed out. Someone with a saved sign-in or joined
// classes gets the app's own loading message instead of the introduction, and
// no sign-in buttons: public/classroom-guard.js sets the class before the page
// draws. Everything here sits inside [data-static], which React replaces.
// The buttons keep their space (visibility), so nothing moves.
const CLASSROOM_HEAD = [
  `<style>
      .ck-has-classes [data-static] #main-content > main { display: none }
      .ck-has-classes [data-static] [data-returning] { display: block }
      .ck-has-classes [data-static] [data-nav-auth] { visibility: hidden }
    </style>`,
  '<script src="/classroom-guard.js"></script>',
]
async function withClassroomsLoading(body) {
  const loading = `<div data-returning hidden>${await renderClassroomsLoading()}</div>`
  return swap(body, /<\/main>/, `</main>${loading}`)
}

for (const path of Object.keys(PUBLIC_PAGES)) {
  if (!SOURCES[path]) throw new Error(`[prerender] no source file listed for ${path}`)
  let body = await renderPage(path)
  if (path === '/classroom') body = await withClassroomsLoading(body)
  if (!/<h1[\s>]/.test(body)) throw new Error(`[prerender] ${path} rendered without a heading`)
  await write(`prerender${path}.html`, page({
    meta: routeMeta(path),
    source: `src/pages/${SOURCES[path]}.jsx`,
    body,
    head: path === '/classroom' ? CLASSROOM_HEAD : [],
  }))
}

for (const slug of TOPIC_SLUGS) {
  const path = `/topics/${slug}`
  await write(`prerender${path}.html`, page({ meta: routeMeta(path), source: 'src/pages/TopicPage.jsx', body: await renderPage(path) }))
}

await write('404.html', page({ meta: NOT_FOUND_META, source: 'src/pages/NotFound.jsx', body: await renderPage('/404') }))

// Shells: the address decides the content, so no canonical here. The app adds
// it (src/lib/routeMeta.js).
const home = routeMeta('/')
await write('prerender/app.html', page({ meta: { ...home, canonical: null }, fonts: [] }))
// Join links get shared, so their preview says what they are.
await write('prerender/join.html', page({ meta: { ...routeMeta('/classroom/join'), canonical: null }, fonts: [] }))
await write('prerender/bill.html', page({
  meta: {
    ...home,
    canonical: null,
    title: 'Bill | CapitolKey',
    description: 'What this bill does, where it stands, and how it could affect you, in plain language.',
  },
  source: 'src/pages/BillDetail.jsx',
  // `async`: it runs as soon as it arrives, before the app does.
  head: [`<script type="module" async crossorigin src="/${manifest['src/bill-request.js'].file}"></script>`],
}))

await rm(join(DIST, '.vite'), { recursive: true, force: true })
console.log(`[prerender] ${Object.keys(PUBLIC_PAGES).length} pages, ${TOPIC_SLUGS.length} topics, 404 and 3 shells`)

// The app's modules open channels and timers meant for a browser tab, which
// would keep this process, and the deploy, waiting forever.
process.exit(0)
