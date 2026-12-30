// Redirects that send any other casing of a page's address to the page.
//
// Vercel matches paths case-sensitively, so vercel.json's rewrites only answer
// the lowercase address. For /classroom/join/:code this makes
//
//   source       /((?!classroom/join/)[cC][lL]...[/][jJ][oO][iI][nN])/:code
//   destination  /classroom/join/:code
//
// Only the page's own words are matched loosely. Codes, ids and the rest of a
// bill's address are passed on as they came, and Vercel adds the query string.
// The (?!...) leaves the correct address out, so a redirect can't repeat.
//
// Generated from src/lib/routes.js by `npm run sync:case-redirects`.
// scripts/test-routes.mjs fails if vercel.json is out of step.
import { ROUTE_PATHS } from '../../src/lib/routes.js'

const anyCase = (words) => words.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`)
const withoutLimits = (path) => path.replace(/\([^)]*\)/g, '')

export function isCaseRedirect(redirect) {
  return redirect.source.startsWith('/((?!') && !redirect.has
}

/** @param exact vercel.json's other redirects, such as /faq to /about#faq. */
export function caseRedirects(exact) {
  const moved = new Map(exact.filter((r) => !r.has).map((r) => [r.source, r.destination]))
  const paths = [...new Set([...ROUTE_PATHS, ...moved.keys()])].filter((path) => path !== '/')
  return paths.map((path) => {
    // Every route is its own words first, then any parameters.
    const [, words, params = ''] = /^\/([a-z_/-]*[a-z_-])(\/:.*)?$/.exec(path)
      || (() => { throw new Error(`case-redirects.mjs can't read the route ${path}`) })()
    return {
      source: `/((?!${words}${params ? '/' : '$'})${anyCase(words)})${params}`,
      // Straight to where an old address leads, not through it.
      destination: moved.get(path) || withoutLimits(path),
      permanent: true,
    }
  })
}
