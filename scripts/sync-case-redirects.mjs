#!/usr/bin/env node
// Rewrites the any-casing redirects in vercel.json. Run after changing a route.
import { readFileSync, writeFileSync } from 'node:fs'
import { caseRedirects, isCaseRedirect } from './lib/case-redirects.mjs'

const FILE = new URL('../vercel.json', import.meta.url)
const text = readFileSync(FILE, 'utf8')
const { redirects } = JSON.parse(text)
const generated = caseRedirects(redirects.filter((r) => !isCaseRedirect(r)))

const line = (r) => `    { "source": ${JSON.stringify(r.source)}, "destination": ${JSON.stringify(r.destination)}, "permanent": true }`
// Drop the old ones, then add the new ones at the end of the list. Text, not
// JSON.stringify, so the rest of the file keeps its layout.
const start = text.indexOf('"redirects": [')
const end = text.indexOf('\n  ],', start)
const kept = text.slice(start, end).split('\n').filter((l) => !l.startsWith('    { "source": "/((?!'))
const body = kept.join('\n').replace(/,?\s*$/, '')
writeFileSync(FILE, `${text.slice(0, start)}${body},\n${generated.map(line).join(',\n')}${text.slice(end)}`)
console.log(`[case-redirects] ${generated.length} written to vercel.json`)
