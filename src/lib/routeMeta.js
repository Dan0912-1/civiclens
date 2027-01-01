// The <title>, description, canonical URL and share image of every page.
//
// Two readers, so a crawler, a link preview and a browser tab always agree:
//   - scripts/prerender.mjs writes them into each page's HTML at build time
//   - App.jsx applies them after a client-side navigation (applyRouteMeta)
//
// Bill pages are the exception: their title comes from the bill, so
// BillDetail sets it (pageMeta.js) and crawlers get api/billRenderer.js.
import { isKnownPath } from './routes.js'
import { topicBySlug } from './topicsMeta.js'

export const SITE_ORIGIN = 'https://capitolkey.org'
const DEFAULT_IMAGE = '/og-image.png'

const HOME = {
  title: 'CapitolKey: Legislation That Affects You',
  description: 'See how real legislation affects your life, personalized to your state, age, and interests.',
}

// Public pages. Each has its own HTML file (scripts/prerender.mjs).
export const PUBLIC_PAGES = {
  '/classroom': {
    title: 'CapitolKey for Classrooms',
    description: 'Create a class, share a join code, and assign real bills. See which students completed each assignment. Free and nonpartisan.',
    image: '/og-classroom.png',
    imageAlt: 'CapitolKey for classrooms. Assign real bills, share a join code, and see who has completed each assignment.',
  },
  '/about': {
    title: 'About CapitolKey',
    description: 'How CapitolKey explains bills from Congress and state legislatures in plain language, where its data comes from, and answers to common questions.',
  },
  '/ask': {
    title: 'Ask About a Bill | CapitolKey',
    description: 'Find a bill from Congress or a state legislature and ask what it says. Answers come from the bill’s text, in plain language and without taking a side.',
  },
  '/search': {
    title: 'Search Bills | CapitolKey',
    description: 'Search bills in Congress and state legislatures by keyword or bill number, or browse them by topic, stage, and latest action.',
  },
  '/topics': {
    title: 'Browse Bills by Topic | CapitolKey',
    description: 'Current bills in Congress by topic, explained in plain language: education, healthcare, the economy, climate, and more.',
  },
  '/contact': {
    title: 'Contact CapitolKey',
    description: 'Send feedback, report a problem, or ask a question about CapitolKey.',
  },
  '/privacy': {
    title: 'Privacy Policy | CapitolKey',
    description: 'What information CapitolKey collects, how it is used, and the choices you have.',
  },
  '/terms': {
    title: 'Terms of Service | CapitolKey',
    description: 'The terms for using CapitolKey, a free, nonpartisan tool that explains legislation in plain language.',
  },
}

// Pages that only make sense for one reader: their own title, the site's
// general description.
const PERSONAL_PAGES = {
  '/profile': 'Set Up Your Feed | CapitolKey',
  '/results': 'Your Legislation | CapitolKey',
  '/bookmarks': 'Saved Bills | CapitolKey',
  '/settings': 'Settings | CapitolKey',
  '/admin': 'Admin | CapitolKey',
  '/__ui': 'UI kit | CapitolKey',
}

// A join link is what a teacher shares, so it has its own preview.
const JOIN_PAGE = {
  title: 'Join your class | CapitolKey',
  description: 'Your teacher invited you to a class on CapitolKey. Enter the join code to read the bills your class is studying, explained in plain language.',
}

export const NOT_FOUND_META = {
  title: 'Page not found | CapitolKey',
  description: 'The page you’re looking for doesn’t exist.',
  canonical: null,
  image: DEFAULT_IMAGE,
  noindex: true,
}

/**
 * { title, description, canonical, image, imageAlt?, noindex } for a path.
 * `title` is null on bill pages: they set their own title and description.
 */
export function routeMeta(pathname) {
  const path = (String(pathname || '/').toLowerCase().replace(/\/+$/, '')) || '/'
  if (!isKnownPath(path)) return NOT_FOUND_META
  const page = (meta, canonicalPath = path) => ({
    image: DEFAULT_IMAGE,
    noindex: false,
    ...HOME,
    ...meta,
    canonical: `${SITE_ORIGIN}${canonicalPath}`,
  })

  if (path === '/') return page(HOME)
  if (PUBLIC_PAGES[path]) return page(PUBLIC_PAGES[path])
  if (path === '/support') return page(PUBLIC_PAGES['/contact'], '/contact')
  if (path.startsWith('/topics/')) {
    const topic = topicBySlug(path.slice('/topics/'.length))
    return page({ title: `${topic.title} | CapitolKey`, description: topic.metaDescription })
  }
  if (path.startsWith('/bill/') || path.startsWith('/states/')) {
    return page({ title: null, description: null })
  }
  if (path === '/classroom/join' || path.startsWith('/classroom/join/')) return page(JOIN_PAGE)
  if (PERSONAL_PAGES[path]) return page({ title: PERSONAL_PAGES[path] })
  if (path.startsWith('/classroom/')) return page({ title: 'Classroom | CapitolKey' })
  return page(HOME)
}
