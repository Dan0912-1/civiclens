#!/usr/bin/env node
// Touch-target check: lists interactive elements whose tappable area is
// under 44×44 CSS px on a touch phone (390×844, coarse pointer).
//
//   npm run dev                                   # in another terminal
//   node scripts/check-touch-targets.mjs          # Home, Search, a bill page
//   node scripts/check-touch-targets.mjs --pages /,/search?q=climate
//   node scripts/check-touch-targets.mjs --api https://capitolkey.org
//
// It measures the real hit area, not the box: from the center of each
// element it walks outward with document.elementFromPoint() until the point
// stops landing on the element. That counts invisible ::after hit
// extensions (hitTarget.module.css, Button size="sm", Chip) and subtracts
// anything a neighbour covers.
//
// Justified exceptions are listed but don't fail the run:
//   inline — a link inside a sentence of text (WCAG 2.5.8 "inline")
//   hidden until focus — off-screen until it takes keyboard focus (the skip
//     link); it is never a touch target
//
// --api forwards GET /api/* to that origin (real data without a local
// backend); other methods get an empty 204, so nothing is written. Without a
// local backend, pass it: otherwise the bill page measures its error state.
//
// Needs Playwright with Chromium. It is not a project dependency; install it
// globally or with `npx playwright install chromium`.
//
// Exit code: 1 if any element is under 44px and not a justified exception.

import { createRequire } from 'node:module'

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]?.startsWith('--') ? true : (all[i + 1] ?? true)])
    return acc
  }, []),
)
const BASE = args.base || 'http://localhost:5173'
const PAGES = String(args.pages || '/,/search,/search?q=climate,/bill/119/hr/11165').split(',')
const MIN = Number(args.min || 44)
const API = args.api && args.api !== true ? String(args.api).replace(/\/$/, '') : null

let chromium
try {
  ;({ chromium } = createRequire(import.meta.url)('playwright'))
} catch {
  console.error('Playwright is not installed. Run: npm i -g playwright && npx playwright install chromium')
  process.exit(2)
}

// Runs in the page. Returns one row per visible interactive element.
function measure(min) {
  const SEL = [
    'a[href]', 'button', 'input:not([type=hidden])', 'select', 'textarea', 'summary',
    '[role=button]', '[role=radio]', '[role=tab]', '[role=checkbox]', '[role=switch]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',')
  const els = [...document.querySelectorAll(SEL)].filter(el => {
    if (el.closest('[inert]')) return false
    if (el.disabled) return true
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) return false
    const cs = getComputedStyle(el)
    return cs.visibility !== 'hidden' && cs.display !== 'none' && (!el.checkVisibility || el.checkVisibility())
  })

  const label = el => {
    const name = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.value || '').replace(/\s+/g, ' ').trim().slice(0, 40)
    const cls = (el.className && typeof el.className === 'string' ? el.className.split(/\s+/)[0] : '').replace(/^_|_[a-z0-9]{5}_\d+$/g, '')
    return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}${name ? ` "${name}"` : ''}`
  }

  // A link inside running text (WCAG 2.5.8 "inline" exception).
  const isInline = el => {
    if (el.tagName !== 'A') return false
    if (getComputedStyle(el).display !== 'inline') return false
    const block = el.parentElement
    if (!block) return false
    const own = (el.textContent || '').trim().length
    const all = (block.textContent || '').trim().length
    return all - own > 20
  }

  const rows = []
  for (const el of els) {
    el.scrollIntoView({ block: 'center', inline: 'center' })
    const rect = el.getClientRects()[0] || el.getBoundingClientRect()
    if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) {
      rows.push({ name: label(el), w: 0, h: 0, exception: 'hidden until focus (skip link), not a touch target' })
      continue
    }
    const cx = rect.left + rect.width / 2
    const cy = rect.top + rect.height / 2
    const on = (x, y) => {
      const hit = document.elementFromPoint(x, y)
      return Boolean(hit && (hit === el || el.contains(hit)))
    }
    if (!on(cx, cy)) {
      rows.push({ name: label(el), w: 0, h: 0, note: 'covered at its center' })
      continue
    }
    // Walk outward up to `min` px each way; we only need to know whether the
    // run reaches `min`, and how long it is when it doesn't.
    const run = (dx, dy) => {
      let n = 0
      while (n < min && on(cx + dx * (n + 1), cy + dy * (n + 1))) n++
      return n
    }
    const w = Math.min(min, 1 + run(-1, 0) + run(1, 0))
    const h = Math.min(min, 1 + run(0, -1) + run(0, 1))
    rows.push({
      name: label(el), w, h, box: `${Math.round(rect.width)}×${Math.round(rect.height)}`,
      exception: isInline(el) ? 'inline link in text, WCAG 2.5.8 exception' : null,
    })
  }
  return rows
}

const browser = await chromium.launch()
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
  reducedMotion: 'reduce',
})
await ctx.addInitScript(() => { try { localStorage.setItem('ck_onboarded_v2', '1') } catch { /* ignore */ } })
if (API) {
  await ctx.route('**/api/**', async route => {
    const req = route.request()
    if (req.method() !== 'GET') return route.fulfill({ status: 204, body: '' })
    const u = new URL(req.url())
    return route.fulfill({ response: await route.fetch({ url: API + u.pathname + u.search }) })
  })
}

let failing = 0
const page = await ctx.newPage()
const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
console.log(`Touch targets under ${MIN}×${MIN} at 390×844 (pointer: ${coarse ? 'coarse' : 'FINE — not a touch emulation'})\n`)
for (const path of PAGES) {
  await page.goto(BASE + path, { waitUntil: 'networkidle' }).catch(() => {})
  await page.waitForTimeout(800)
  const rows = await page.evaluate(measure, MIN)
  const small = rows.filter(r => r.w < MIN || r.h < MIN)
  const justified = small.filter(r => r.exception)
  const bad = small.filter(r => !r.exception)
  failing += bad.length
  console.log(`${path}  —  ${rows.length} interactive, ${bad.length} under ${MIN}px, ${justified.length} justified exception${justified.length === 1 ? '' : 's'}`)
  for (const r of bad) console.log(`  FAIL  ${r.w}×${r.h} hit (box ${r.box ?? '-'})  ${r.name}${r.note ? `  [${r.note}]` : ''}`)
  for (const r of justified) console.log(`  ok    ${r.w}×${r.h} hit  ${r.name}  [${r.exception}]`)
  console.log('')
}
await browser.close()
console.log(failing ? `${failing} element(s) under ${MIN}px.` : `0 elements under ${MIN}px (excluding justified exceptions).`)
process.exit(failing ? 1 : 0)
