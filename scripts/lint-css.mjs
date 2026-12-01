#!/usr/bin/env node
// CSS token lint — keeps src/ on the design tokens defined in src/index.css.
//
// Fails (exit 1) on:
//   1. var(--x) where --x is never defined (in any CSS file or set from JS)
//   2. transition: all / transition-property: all (unless allowlisted)
//   3. font-size below the 12px floor (px, rem, em, and the min of clamp())
//   4. raw hex colors in CSS Modules (use a token from src/index.css)
//   5. literal fontSize in JSX inline styles (use a --text-* token)
//   6. emoji or symbol glyphs (✓ ★ ⚠ 📍 ...) in JS/JSX: use <Icon> from
//      src/components/ui/Icon.jsx, one icon set at one stroke weight
//
// Also prints informational counts (distinct font sizes, hex/rgba literals,
// literal 1px radii) so design-system PRs can report what is left.
//
// No dependencies: a small comment-aware CSS walker is enough for the rules
// above. Allowlist: scripts/css-lint-allowlist.txt.

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(ROOT, 'src')
const ALLOWLIST = join(ROOT, 'scripts', 'css-lint-allowlist.txt')
const FLOOR_PX = 12

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

const files = walk(SRC)
const cssFiles = files.filter(f => f.endsWith('.css'))
const jsFiles = files.filter(f => /\.(jsx?|tsx?)$/.test(f))
const rel = f => relative(ROOT, f)

// Blank out comments but keep newlines so line numbers stay true.
const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))

// Yields { prop, value, line, selector } for every declaration.
function* declarations(css) {
  const src = stripComments(css)
  const stack = []
  let buf = ''
  let bufLine = 1
  let line = 1
  let paren = 0
  let quote = null
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (ch === '\n') line++
    // Quoted strings ('(' in content: "(") must not move the parser.
    if (quote) { buf += ch; if (ch === '\\') { buf += src[++i] ?? '' } else if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") { if (!buf.trim()) bufLine = line; quote = ch; buf += ch; continue }
    if (ch === '(') paren++
    if (ch === ')') paren--
    if (paren > 0) { buf += ch; continue }
    if (ch === '{') {
      stack.push(buf.trim().replace(/\s+/g, ' '))
      buf = ''; bufLine = line
    } else if (ch === ';' || ch === '}') {
      const text = buf.trim()
      if (text && stack.length) {
        const idx = text.indexOf(':')
        if (idx > 0) {
          const prop = text.slice(0, idx).trim().toLowerCase()
          const value = text.slice(idx + 1).trim()
          yield { prop, value, line: bufLine, selector: stack[stack.length - 1] }
        }
      }
      buf = ''; bufLine = line
      if (ch === '}') stack.pop()
    } else {
      if (!buf.trim()) bufLine = line
      buf += ch
    }
  }
}

// ── Allowlist ────────────────────────────────────────────────────────────
// Format: "<rule> <file> <selector>" per line. Lines starting with '#' are
// comments ('#' elsewhere is kept, so ID selectors can be listed).
const allow = new Map()
if (existsSync(ALLOWLIST)) {
  for (const raw of readFileSync(ALLOWLIST, 'utf8').split('\n')) {
    const lineText = raw.trim()
    if (!lineText || lineText.startsWith('#')) continue
    const [rule, file, ...sel] = lineText.split(/\s+/)
    const key = `${rule} ${file} ${sel.join(' ')}`
    allow.set(key, (allow.get(key) || 0) + 1)
  }
}
const allowUsed = new Map()
function allowed(rule, file, selector) {
  const key = `${rule} ${file} ${selector}`
  const used = allowUsed.get(key) || 0
  if (used < (allow.get(key) || 0)) { allowUsed.set(key, used + 1); return true }
  return false
}

// ── Collect definitions ─────────────────────────────────────────────────
const defined = new Set()
const parsed = new Map()
for (const f of cssFiles) {
  const decls = [...declarations(readFileSync(f, 'utf8'))]
  parsed.set(f, decls)
  for (const d of decls) if (d.prop.startsWith('--')) defined.add(d.prop)
}
const jsSources = new Map(jsFiles.map(f => [f, readFileSync(f, 'utf8')]))
for (const src of jsSources.values()) {
  // style={{ '--x': ... }}, setProperty('--x', ...)
  for (const m of src.matchAll(/['"`](--[\w-]+)['"`]\s*[:,]/g)) defined.add(m[1])
}

// ── Rules ────────────────────────────────────────────────────────────────
const errors = []
const report = (file, line, rule, msg) => errors.push(`${rel(file)}:${line}  [${rule}] ${msg}`)

const UNIT_PX = { px: 1, rem: 16, em: 16, pt: 4 / 3 }
const LENGTH = /(-?\d*\.?\d+)(px|rem|em|pt)\b/g
// Any absolute length in a font-size value (plain, calc/min/max/clamp terms)
// that is above 0 and below the floor fails. vw terms are ignored.
function fontSizeTooSmall(value) {
  const v = value.replace(/!important/, '').trim()
  for (const m of v.matchAll(LENGTH)) {
    const px = +m[1] * UNIT_PX[m[2]]
    // calc(1rem + 2px): a small term added to a larger one is fine
    if (px > 0 && px < FLOOR_PX && !/[+]\s*$/.test(v.slice(0, m.index)) && !/^\s*[+]/.test(v.slice(m.index + m[0].length).replace(/^[^\s+)]*/, ''))) return true
  }
  return false
}
// `font: 700 9px/1 mono` — the size is the length before '/' or the first length.
function fontShorthandSize(value) {
  const slash = /(-?\d*\.?\d+(?:px|rem|em|pt))\s*\//.exec(value)
  if (slash) return slash[1]
  const first = /(?:^|\s)(-?\d*\.?\d+(?:px|rem|em|pt))(?=\s|$)/.exec(value)
  return first ? first[1] : null
}
const varUses = s => [...s.matchAll(/var\(\s*(--[\w-]+)/g)].map(m => m[1])

const stats = { fontSizes: new Set(), hex: 0, rgba: 0, radius1px: 0, transitionAll: 0 }

for (const [f, decls] of parsed) {
  const isModule = f.endsWith('.module.css')
  const file = rel(f)
  for (const d of decls) {
    for (const v of varUses(d.value)) {
      if (!defined.has(v)) report(f, d.line, 'undefined-var', `${v} is not defined (in ${d.selector})`)
    }
    if ((d.prop === 'transition' || d.prop === 'transition-property') && /(^|,)\s*all\b/.test(d.value)) {
      stats.transitionAll++
      if (!allowed('transition-all', file, d.selector)) report(f, d.line, 'transition-all', `list the properties instead of "all" (${d.selector})`)
    }
    if (d.prop === 'font') {
      const size = fontShorthandSize(d.value)
      if (size && fontSizeTooSmall(size)) report(f, d.line, 'font-size-floor', `font shorthand size ${size} is below ${FLOOR_PX}px (${d.selector})`)
    }
    // Type-scale tokens themselves must respect the floor.
    if (d.prop.startsWith('--text-') && fontSizeTooSmall(d.value)) {
      report(f, d.line, 'font-size-floor', `${d.prop}: ${d.value} is below ${FLOOR_PX}px`)
    }
    if (d.prop === 'font-size') {
      stats.fontSizes.add(d.value.replace(/\s*!important/, '').replace(/\s+/g, ' '))
      if (fontSizeTooSmall(d.value)) report(f, d.line, 'font-size-floor', `${d.value} is below ${FLOOR_PX}px (${d.selector})`)
    }
    if (d.prop === 'border-radius' && d.value === '1px') stats.radius1px++
    if (isModule && !d.prop.startsWith('--')) {
      const hex = d.value.match(/#[0-9a-fA-F]{3,8}\b/g)
      if (hex) { stats.hex += hex.length; report(f, d.line, 'raw-hex', `${hex.join(', ')} — use a color token (${d.selector})`) }
      stats.rgba += (d.value.match(/rgba?\(/g) || []).length
    }
  }
}

// Pictographs, dingbats, misc symbols, stars, variation selector 16, and
// their \u escapes. Arrows (→ ↗) are typography, not icons, and are allowed.
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]|\\u(?:2605|2606|2713|2714|26A0)/iu

for (const [f, src] of jsSources) {
  const lines = src.split('\n')
  lines.forEach((text, i) => {
    if (/^\s*(\/\/|\*)/.test(text)) return
    const emoji = EMOJI.exec(text)
    if (emoji) report(f, i + 1, 'jsx-emoji', `"${emoji[0]}" used as an icon — use <Icon name="..."> (src/components/ui/Icon.jsx)`)
    for (const v of varUses(text)) {
      if (!defined.has(v)) report(f, i + 1, 'undefined-var', `${v} is not defined`)
    }
    // Inline styles use the type scale too: fontSize: 'var(--text-sm)'.
    const fs = /fontSize:\s*['"`]?([\d.]+(?:px|rem|em|pt)?)/.exec(text)
    if (fs && !/^0+(\.0+)?$/.test(fs[1])) report(f, i + 1, 'jsx-font-size', `fontSize ${fs[1]} — use a --text-* token`)
    if (/transition:\s*['"`]all\b/.test(text)) report(f, i + 1, 'transition-all', 'list the properties instead of "all"')
  })
}

// Allowlist entries that no longer match anything should be deleted.
const stale = [...allow].filter(([k, n]) => (allowUsed.get(k) || 0) < n).map(([k]) => k)

console.log('CSS token lint')
console.log(`  distinct font-size values: ${stats.fontSizes.size}`)
console.log(`  hex literals in CSS Modules: ${stats.hex}`)
console.log(`  rgba() literals in CSS Modules: ${stats.rgba}`)
console.log(`  border-radius: 1px literals: ${stats.radius1px}`)
console.log(`  transition: all (allowlisted, TODO phase 3): ${stats.transitionAll}`)
if (stale.length) {
  console.log(`\n  ${stale.length} stale allowlist entr${stale.length === 1 ? 'y' : 'ies'} (remove from scripts/css-lint-allowlist.txt):`)
  for (const s of stale) console.log(`    ${s}`)
}
if (errors.length) {
  console.error(`\n${errors.length} problem${errors.length === 1 ? '' : 's'}:`)
  for (const e of errors) console.error('  ' + e)
  process.exit(1)
}
console.log('\nOK')
