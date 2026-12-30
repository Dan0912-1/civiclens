// Answers "what would Vercel do with this request?" from vercel.json and
// dist/, using Vercel's own compiler for the config (@vercel/routing-utils).
// Covers what vercel.json uses: redirects, files, rewrites, `has` on host and
// user-agent, and 404.html. Paths are case-sensitive, as they are on Vercel
// (seen on the live site). Used by scripts/test-routes.mjs.
import { getTransformedRoutes } from '@vercel/routing-utils'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export function createResolver(root) {
  const config = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'))
  const dist = join(root, config.outputDirectory)
  const { routes, error } = getTransformedRoutes(config)
  if (error) throw new Error(`vercel.json: ${error.message}`)
  const files = routes.findIndex((r) => r.handle === 'filesystem')

  const file = (pathname) => {
    const p = join(dist, decodeURIComponent(pathname))
    if (!p.startsWith(dist)) return null
    if (existsSync(p) && statSync(p).isFile()) return p
    const index = join(p, 'index.html')
    return existsSync(index) ? index : null
  }

  // (?i) at the start of a `has` value is Vercel's (RE2) way to ignore case.
  const matches = (value, actual) => {
    if (actual === undefined) return false
    if (value === undefined) return true
    const flags = value.startsWith('(?i)') ? 'i' : ''
    return new RegExp(`^${value.replace(/^\(\?i\)/, '')}$`, flags).test(actual)
  }
  const hasAll = (route, { host, userAgent }) => (route.has || []).every((h) => {
    if (h.type === 'host') return matches(h.value, host)
    if (h.type === 'header' && h.key === 'user-agent') return matches(h.value, userAgent)
    throw new Error(`vercel-routes.mjs does not know has: ${JSON.stringify(h)}`)
  })
  const fill = (template, m) => template.replace(/\$(\d+|[a-zA-Z]+)/g, (_, k) => (/\d/.test(k) ? m[k] : m.groups?.[k]) ?? '')

  /**
   * @returns {{ status, location?, proxy?, file?, headers }}
   */
  return function resolve(url, { userAgent = 'Mozilla/5.0', host = 'capitolkey.org' } = {}) {
    const { pathname, search } = new URL(url, 'https://capitolkey.org')
    const headers = {}
    const ctx = { host, userAgent }
    for (const route of routes.slice(0, files < 0 ? routes.length : files)) {
      const m = new RegExp(route.src).exec(pathname)
      if (!m || !hasAll(route, ctx)) continue
      if (route.status >= 300 && route.status < 400) {
        const [target, hash] = fill(route.headers.Location, m).split('#')
        const merged = search ? target + (target.includes('?') ? '&' : '?') + search.slice(1) : target
        return { status: route.status, location: hash ? `${merged}#${hash}` : merged, headers }
      }
      for (const [k, v] of Object.entries(route.headers || {})) headers[k.toLowerCase()] = v
    }
    const direct = file(pathname)
    if (direct) return { status: 200, file: direct, headers }
    for (const route of files < 0 ? [] : routes.slice(files + 1)) {
      if (!route.src || !route.dest) continue
      const m = new RegExp(route.src).exec(pathname)
      if (!m || !hasAll(route, ctx)) continue
      const dest = fill(route.dest, m)
      if (/^https?:/.test(dest)) {
        const target = new URL(dest)
        for (const [k, v] of new URLSearchParams(search)) target.searchParams.append(k, v)
        return { status: 200, proxy: target.href, headers }
      }
      const rewritten = file(dest.split('?')[0])
      if (rewritten) return { status: 200, file: rewritten, headers }
      return { status: 404, file: join(dist, '404.html'), headers, missing: dest }
    }
    return { status: 404, file: join(dist, '404.html'), headers }
  }
}
