#!/usr/bin/env node
// Draws public/og-classroom.png, the 1200x630 image a shared /classroom link
// shows. Run it again after changing the words here; the PNG is committed.
import { Resvg } from '@resvg/resvg-js'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const FONTS = ['PlayfairDisplay-Bold.ttf', 'SourceSans3-Regular.ttf', 'IBMPlexMono-Medium.ttf']
  .map((f) => join(ROOT, 'api', 'assets', 'fonts', f))
const logo = readFileSync(join(ROOT, 'public', 'logo-192.png')).toString('base64')

// src/index.css: --navy-9, --brass-9, --brass-8, --parchment.
const NAVY = '#0A1929'
const BRASS = '#A47E3B'
const BRASS_LIGHT = '#C7A979'
const PARCHMENT = '#F5F2EC'

const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1200" height="630">
  <rect width="1200" height="630" fill="${NAVY}"/>
  <image x="88" y="72" width="64" height="64" xlink:href="data:image/png;base64,${logo}"/>
  <text x="172" y="118" font-family="Playfair Display" font-weight="700" font-size="38" fill="${PARCHMENT}">CapitolKey</text>
  <rect x="88" y="200" width="96" height="2" fill="${BRASS}"/>
  <text x="88" y="308" font-family="Playfair Display" font-weight="700" font-size="84" fill="${PARCHMENT}">CapitolKey for classrooms</text>
  <g font-family="Source Sans 3" font-size="34" fill="${PARCHMENT}" fill-opacity="0.85">
    <text x="88" y="376">Assign real bills, share a join code, and see who has completed</text>
    <text x="88" y="422">each assignment.</text>
  </g>
  <text x="88" y="566" font-family="IBM Plex Mono" font-weight="500" font-size="25" fill="${BRASS_LIGHT}">capitolkey.org/classroom</text>
</svg>`

const png = new Resvg(svg, { font: { fontFiles: FONTS, loadSystemFonts: false } }).render().asPng()
writeFileSync(join(ROOT, 'public', 'og-classroom.png'), png)
console.log(`public/og-classroom.png ${Math.round(png.length / 1024)} KB`)
