#!/usr/bin/env node
// CSS token lint — keeps src/ on the design tokens defined in src/index.css.
//
// Fails (exit 1) on:
//   1. var(--x) where --x is never defined (in any CSS file or set from JS)
//   2. transition: all / transition-property: all (no allowlist: name the
//      properties that change)
//   3. font-size below the 12px floor (px, rem, em, and the min of clamp())
//   4. raw hex colors in CSS Modules (use a token from src/index.css)
//   5. literal fontSize in JSX inline styles (use a --text-* token)
//   6. emoji or symbol glyphs (✓ ★ ⚠ ⏸ ⓘ 📍 ...) in JS/JSX, written as the
//      character, an HTML entity (&#9888; &#x26A0;) or a \u escape: use
//      <Icon> from src/components/ui/Icon.jsx, one icon set at one stroke
//      weight. Arrows (→ ↗) are typography and stay allowed.
//   7. a :hover rule outside @media (hover: hover). On touch screens :hover
//      sticks after a tap, so every hover style sits behind the guard.
//   8. an animation in a CSS Module whose @keyframes is not in that module.
//      CSS Modules rename the keyframes, so a global name (fadeUp in
//      index.css) silently never runs. Define it locally or use :global().
//
// Also prints informational counts (distinct font sizes, hex/rgba literals,
// literal 1px radii) so design-system PRs can report what is left.
//
// No dependencies: a small comment-aware CSS walker is enough for the rules
// above. There is no allowlist.

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(ROOT, 'src')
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

// Yields { prop, value, line, selector, stack } for every declaration.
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
          yield { prop, value, line: bufLine, selector: stack[stack.length - 1], stack: [...stack] }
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

const stats = { fontSizes: new Set(), hex: 0, rgba: 0, radius1px: 0, transitionAll: 0, hoverGuarded: 0 }

// A :hover rule must sit inside @media (hover: hover) (or (hover), or
// (any-hover: hover)). Reported once per rule.
const HOVER_GUARD = /^@media\b[^{]*\((?:any-)?hover(?:\s*:\s*hover)?\s*\)/
// A negated query (`@media not all and (hover: hover)`) is the opposite of a
// guard.
const isHoverGuarded = stack => stack.some(s => HOVER_GUARD.test(s) && !/\bnot\b/i.test(s))

// Keyframe names used by `animation` / `animation-name`, minus CSS-wide and
// timing keywords and anything wrapped in :global().
const ANIM_KEYWORDS = new Set(['none', 'infinite', 'linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'step-start', 'step-end',
  'forwards', 'backwards', 'both', 'normal', 'reverse', 'alternate', 'alternate-reverse', 'running', 'paused', 'initial', 'inherit', 'unset', 'revert'])
function animationNames(value) {
  const v = value.replace(/!important/, '').replace(/:global\([^)]*\)/g, ' ').replace(/[a-z-]+\([^()]*(\([^()]*\)[^()]*)*\)/gi, ' ')
  const names = []
  for (const item of v.split(',')) {
    const tok = item.trim().split(/\s+/).find(t => /^-?[a-z_][\w-]*$/i.test(t) && !ANIM_KEYWORDS.has(t.toLowerCase()))
    if (tok) names.push(tok)
  }
  return names
}

for (const [f, decls] of parsed) {
  const isModule = f.endsWith('.module.css')
  const localKeyframes = new Set([...readFileSync(f, 'utf8').matchAll(/@keyframes\s+([\w-]+)/g)].map(m => m[1]))
  const hoverSeen = new Set()
  for (const d of decls) {
    if (d.selector.includes(':hover')) {
      if (isHoverGuarded(d.stack)) stats.hoverGuarded++
      else if (!hoverSeen.has(d.selector + d.stack.length)) {
        hoverSeen.add(d.selector + d.stack.length)
        report(f, d.line, 'unguarded-hover', `put "${d.selector}" inside @media (hover: hover)`)
      }
    }
    if (isModule && (d.prop === 'animation' || d.prop === 'animation-name')) {
      for (const name of animationNames(d.value)) {
        if (!localKeyframes.has(name)) report(f, d.line, 'undefined-keyframes', `@keyframes ${name} is not in this module, so the animation never runs (${d.selector})`)
      }
    }
    for (const v of varUses(d.value)) {
      if (!defined.has(v)) report(f, d.line, 'undefined-var', `${v} is not defined (in ${d.selector})`)
    }
    if ((d.prop === 'transition' || d.prop === 'transition-property') && /(^|,)\s*all\b/.test(d.value)) {
      stats.transitionAll++
      report(f, d.line, 'transition-all', `list the properties instead of "all" (${d.selector})`)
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

// Pictographs, dingbats, misc symbols and technical symbols (⏸ ⏱ ⌛),
// enclosed alphanumerics (ⓘ), stars, variation selector 16. Arrows (→ ↗,
// U+2190–21FF) are typography, not icons, and are allowed.
const GLYPH = /[\u{1F000}-\u{1FAFF}\u{2300}-\u{23FF}\u{2460}-\u{24FF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}]/u
// The same glyphs written as an HTML entity (&#9888; &#x26A0;) or a JS
// escape (\u26A0, \u{1F4CD}) are decoded and checked too.
const ESCAPED = /&#(\d+);|&#x([0-9a-f]+);|\\u\{([0-9a-f]+)\}|\\u([0-9a-f]{4})/gi
function findGlyph(text) {
  const direct = GLYPH.exec(text)
  if (direct) return direct[0]
  for (const m of text.matchAll(ESCAPED)) {
    const cp = m[1] ? parseInt(m[1], 10) : parseInt(m[2] || m[3] || m[4], 16)
    if (cp <= 0x10FFFF && GLYPH.test(String.fromCodePoint(cp))) return m[0]
  }
  return null
}

for (const [f, src] of jsSources) {
  const lines = src.split('\n')
  lines.forEach((text, i) => {
    if (/^\s*(\/\/|\*)/.test(text)) return
    const glyph = findGlyph(text)
    if (glyph) report(f, i + 1, 'jsx-emoji', `"${glyph}" used as an icon — use <Icon name="..."> (src/components/ui/Icon.jsx)`)
    for (const v of varUses(text)) {
      if (!defined.has(v)) report(f, i + 1, 'undefined-var', `${v} is not defined`)
    }
    // Inline styles use the type scale too: fontSize: 'var(--text-sm)'.
    const fs = /fontSize:\s*['"`]?([\d.]+(?:px|rem|em|pt)?)/.exec(text)
    if (fs && !/^0+(\.0+)?$/.test(fs[1])) report(f, i + 1, 'jsx-font-size', `fontSize ${fs[1]} — use a --text-* token`)
    if (/transition:\s*['"`]all\b/.test(text)) report(f, i + 1, 'transition-all', 'list the properties instead of "all"')
  })
}

console.log('CSS token lint')
console.log(`  distinct font-size values: ${stats.fontSizes.size}`)
console.log(`  hex literals in CSS Modules: ${stats.hex}`)
console.log(`  rgba() literals in CSS Modules: ${stats.rgba}`)
console.log(`  border-radius: 1px literals: ${stats.radius1px}`)
console.log(`  transition: all: ${stats.transitionAll}`)
console.log(`  :hover declarations inside @media (hover: hover): ${stats.hoverGuarded}`)
if (errors.length) {
  console.error(`\n${errors.length} problem${errors.length === 1 ? '' : 's'}:`)
  for (const e of errors) console.error('  ' + e)
  process.exit(1)
}
console.log('\nOK')
