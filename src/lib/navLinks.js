// Which desktop nav link is the current page (Nav.jsx). Prefix match, so
// /classroom/abc and /topics/housing count; Search and Ask share /search and
// split on ?ask=1. QA: on /about the About link had no active state.
export function isCurrentLink(to, pathname, search = '') {
  const asking = new URLSearchParams(search).get('ask') === '1'
  if (to === '/search?ask=1') return pathname === '/search' && asking
  if (to === '/search') return pathname === '/search' && !asking
  const path = String(pathname || '').replace(/\/+$/, '') || '/'
  return path === to || path.startsWith(`${to}/`)
}
