// Every URL the site answers. App.jsx renders these, vercel.json serves them,
// and scripts/test-routes.mjs fails if they disagree. A path that matches none
// of them is a 404, from the server and in the app.
//
// Written the way vercel.json writes them: `:name` is one path segment,
// `:name(...)` limits what it can be.
//
// Adding a page: add its <Route> in App.jsx, its path here, a rewrite in
// vercel.json, and its title in routeMeta.js.
import { TOPIC_SLUGS } from './topicsMeta.js'

export const ROUTE_PATHS = [
  '/',
  '/profile',
  '/results',
  '/search',
  '/ask',
  '/topics',
  // One each: vercel.json ignores case in a path but not in the file it names.
  ...TOPIC_SLUGS.map((slug) => `/topics/${slug}`),
  '/bill/:congress(\\d+)/:type/:number',
  '/states/:state([a-zA-Z]{2})/:session/:type/:number',
  '/states/:state([a-zA-Z]{2})/:type/:number',
  '/about',
  '/contact',
  '/support',
  '/bookmarks',
  '/privacy',
  '/terms',
  '/settings',
  '/admin',
  '/educators',
  '/classrooms',
  '/faq',
  '/classroom',
  '/classroom/join',
  '/classroom/join/:code',
  '/classroom/:id([0-9a-fA-F-]{36})',
  '/classroom/view/:code',
  '/__ui',
]

const PATTERNS = ROUTE_PATHS.map((path) => new RegExp(
  `^${path.replace(/:[a-z]+(\([^)]*\))?/gi, (_, limit) => limit || '[^/]+')}/?$`, 'i',
))

export function isKnownPath(pathname) {
  return PATTERNS.some((re) => re.test(pathname))
}
