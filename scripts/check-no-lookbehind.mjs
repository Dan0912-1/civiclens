// Safari before 16.4 (iOS 15 and early 16, which the app still supports)
// cannot parse a regex lookbehind. The pattern throws when it is built, and
// one in a render path takes the whole page down with it. This fails the
// build if one appears in code that ships to the browser.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LOOKBEHIND = /\(\?<[=!]/

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(full)
    else if (/\.(js|jsx|mjs)$/.test(entry.name)) yield full
  }
}

const hits = []
for (const file of [...walk(path.join(root, 'src')), ...walk(path.join(root, 'public'))]) {
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (LOOKBEHIND.test(line)) hits.push(`${path.relative(root, file)}:${i + 1}: ${line.trim().slice(0, 120)}`)
  })
}

if (hits.length) {
  console.error('Regex lookbehind in browser code (breaks Safari before 16.4):')
  for (const hit of hits) console.error('  ' + hit)
  console.error('Capture the character before the match and put it back instead.')
  process.exit(1)
}
console.log('check-no-lookbehind: OK')
