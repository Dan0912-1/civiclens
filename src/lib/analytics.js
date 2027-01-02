// Google Analytics 4 (gtag.js) loader for the CapitolKey "web" data stream.
//
// We inject gtag.js at runtime from this bundled module instead of pasting
// Google's inline snippet into index.html, for two reasons:
//
//   1. CSP. index.html ships a strict policy with `script-src 'self'` and no
//      'unsafe-inline'. Google's stock snippet relies on an inline init script,
//      which would force us to weaken the policy to 'unsafe-inline' (a real XSS
//      regression). Loading the gtag.js library from this module — which IS
//      'self' — keeps inline scripts banned; only the googletagmanager.com
//      origin needs whitelisting (done in index.html's script-src/connect-src).
//
//   2. Scope. This is GA4's WEB stream for capitolkey.org. We gate on the live
//      hostname so localhost dev, Vercel preview deploys (*.vercel.app), and the
//      Capacitor native webview (capacitor://localhost) never report into the
//      web stream. Native-app usage, if we ever want it, belongs in a separate
//      Firebase/GA app stream rather than mixed in here.
//
// The Measurement ID is a public value — it ships in the client regardless — so
// hardcoding it is fine. VITE_GA_MEASUREMENT_ID can override it if needed.

import { analyticsOptedOut, hasJoinCode, isAgeLocked } from './analyticsPrivacy.js'

const MEASUREMENT_ID = import.meta.env.VITE_GA_MEASUREMENT_ID || 'G-9ZVHT046KN'

// Only the live website reports into the web stream.
const TRACKED_HOSTS = new Set(['capitolkey.org', 'www.capitolkey.org'])

export function initAnalytics() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  if (!TRACKED_HOSTS.has(window.location.hostname)) return
  if (window.__gaInitialized) return
  if (analyticsOptedOut()) return
  // gtag reads the address bar itself and takes no hook to rewrite it, so a
  // visit that arrives on a join code is not measured at all.
  if (hasJoinCode(window.location.href)) return
  window.__gaInitialized = true
  disableOnJoinCodes()

  const script = document.createElement('script')
  script.async = true
  script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`
  document.head.appendChild(script)

  // Standard gtag bootstrap. React Router navigations are captured by GA4's
  // Enhanced Measurement ("page changes based on browser history events"),
  // which is enabled on this stream — so no manual page_view calls are needed.
  window.dataLayer = window.dataLayer || []
  function gtag() {
    window.dataLayer.push(arguments)
  }
  window.gtag = gtag
  gtag('js', new Date())
  gtag('config', MEASUREMENT_ID, {
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    ...(hasJoinCode(document.referrer) && { page_referrer: window.location.origin }),
  })
}

// `ga-disable-<id>` is gtag's own off switch, read as it sends. It stays on
// once the app has shown a join code, because the next page view would carry
// that address as its referrer.
function disableOnJoinCodes() {
  let seen = false
  const check = () => { seen = seen || hasJoinCode(window.location.href) }
  // Wrapped before gtag loads, so the switch is set before gtag sees the change.
  for (const name of ['pushState', 'replaceState']) {
    const original = window.history[name]
    window.history[name] = function (...args) {
      const result = original.apply(this, args)
      check()
      return result
    }
  }
  window.addEventListener('popstate', check)
  Object.defineProperty(window, `ga-disable-${MEASUREMENT_ID}`, {
    get: () => { check(); return seen || isAgeLocked() },
  })
}
