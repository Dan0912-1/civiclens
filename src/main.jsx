// Must stay the first import: fills browser gaps before any other module runs.
import './lib/polyfills'
// Next: takes Google's one-time code out of the address before analytics load.
import './lib/googleReturn'
import React, { useEffect } from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { Analytics } from '@vercel/analytics/react'
import { SpeedInsights } from '@vercel/speed-insights/react'
import { AuthProvider } from './context/AuthContext'
import { ToastProvider } from './context/ToastContext'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import { initAnalytics } from './lib/analytics'
import { initPostHog } from './lib/posthog'
import { beforeSend } from './lib/sentryFilters'
import { preloadErrorAction, markReloadPending } from './lib/chunkRecovery'
import { installDomResilience } from './lib/domResilience'
import { startBillRequest } from './lib/billRequest'
import { markPrerendered, arrivedPrerendered, keepTypedInput } from './lib/prerendered'
import App, { preloadPage } from './App.jsx'

// Bill pages: ask for the bill now, not once their code has loaded. On the
// website the page's HTML has already done it (src/bill-request.js).
startBillRequest(window.location)

// Before the first render, so a translated page can't crash React's commits.
installDomResilience()

// Self-hosted fonts (latin subsets), replacing the render-blocking Google
// Fonts stylesheet. Bundling the woff2 means the Capacitor app gets correct
// typography on cold starts and offline launches instead of depending on a
// network fetch to fonts.gstatic.com.
import '@fontsource/playfair-display/latin-600.css'
import '@fontsource/playfair-display/latin-700.css'
import '@fontsource/source-sans-3/latin-400.css'
import '@fontsource/source-sans-3/latin-500.css'
import '@fontsource/source-sans-3/latin-600.css'
import '@fontsource/source-sans-3/latin-700.css'
import '@fontsource/source-serif-4/latin-400.css'
import '@fontsource/source-serif-4/latin-600.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import '@fontsource/ibm-plex-mono/latin-600.css'

import './index.css'

// A deploy rotates the hashed filenames of lazily-loaded route chunks. A tab
// that loaded the page before the deploy asks for the old chunk names and gets a
// 404 (an HTML page), which the browser refuses to execute — surfacing as "'text/html' is not a valid
// JavaScript MIME type" / "Failed to fetch dynamically imported module". Vite
// fires `vite:preloadError` for exactly this; reload once to pull the fresh
// manifest. A repeat JS failure within 10s is NOT prevented, so a genuinely
// broken deploy still throws through to the ErrorBoundary + Sentry instead of
// reload-looping. A repeat that is only a stylesheet lets the module load
// unstyled rather than crash the page (see src/lib/chunkRecovery.js).
window.addEventListener('vite:preloadError', (event) => {
  const KEY = 'ck-preload-reload-at'
  let last = 0
  try { last = Number(sessionStorage.getItem(KEY) || 0) } catch {}
  const action = preloadErrorAction(event.payload, last)
  if (action === 'throw') return
  event.preventDefault()
  if (action === 'continue') return
  try { sessionStorage.setItem(KEY, String(Date.now())) } catch {}
  markReloadPending()
  window.location.reload()
})

// Non-critical third parties — error monitoring (Sentry) and analytics
// (GA4 + PostHog) — are deferred to the browser's first idle window AFTER paint
// instead of firing during entry-chunk evaluation. On throttled mobile, gtag.js
// (~160 KB) and the Sentry chunk (~150 KB) were fetching inside the boot window
// and starving the app's own JS for bandwidth, pushing LCP past 8s. Loading
// them on idle keeps the critical path lean. Errors/events in the brief
// pre-init window are dropped — the same trade Sentry and PostHog already made
// to be lazy chunks. requestIdleCallback yields until the initial render is
// done; the setTimeout fallback covers Safari < 16.4 and the native webview.
function onIdle(fn) {
  if (typeof window === 'undefined') return
  if ('requestIdleCallback' in window) {
    window.requestIdleCallback(fn, { timeout: 3000 })
  } else {
    setTimeout(fn, 1500)
  }
}

onIdle(() => {
  // Sentry — async chunk, never pulled into the entry bundle. ErrorBoundary's
  // captureException imports the SDK on demand too, so render errors thrown
  // before this init still report.
  const sentryDsn = import.meta.env.VITE_SENTRY_DSN
  if (sentryDsn) {
    import('@sentry/react')
      .then((Sentry) => {
        Sentry.init({
          dsn: sentryDsn,
          environment: import.meta.env.MODE,
          integrations: [
            Sentry.browserTracingIntegration(),
          ],
          tracesSampleRate: 0.2,
          replaysSessionSampleRate: 0,
          replaysOnErrorSampleRate: 0, // disabled — error replays could capture student profile data
          // Known-benign noise that isn't actionable per-event. Keep this list
          // tight — anything here is invisible to us forever.
          ignoreErrors: [
            // Capacitor's web Haptics shim on Safari (no navigator.vibrate).
            // Belt-and-suspenders behind the native gate in src/lib/haptics.js,
            // for stale web bundles + older native builds still in the wild.
            'Browser does not support the vibrate API',
            // supabase-js coordinates token refresh across tabs via the Web Locks
            // API. During a navigation/redirect (e.g. the /classroom OAuth bounce)
            // a held lock gets stolen and the loser rejects — the session is fine.
            /another request stole it/i,
            "Lock broken by another request with the 'steal' option",
            // Stale lazy-route chunks after a deploy. The vite:preloadError handler
            // above reloads to recover; this filters variants that slip past it.
            /Failed to fetch dynamically imported module/i,
            /error loading dynamically imported module/i,
            /Importing a module script failed/i,
            "'text/html' is not a valid JavaScript MIME type",
            // vite-plugin-pwa's generated registerSW.js calls
            // navigator.serviceWorker.register() with no .catch(), so a failed
            // registration surfaces as an unhandled rejection. This is Chrome's
            // wording for a sw.js fetch that never completed (offline mid-load,
            // connection reset, a blocking extension or proxy); the browser
            // retries on the next navigation and there is nothing a user or we
            // can do about it. Deliberately scoped to the fetch-failure variant:
            // a genuinely broken sw.js reports a different message (a bad HTTP
            // response code, or an unsupported MIME type) and still comes through.
            /An unknown error occurred when fetching the script/i,
            // Same registerSW.js unhandled rejection, Chrome's wording when the
            // registration is cut off by a navigation or tab close mid-fetch
            // (JAVASCRIPT-REACT-1V). Scoped to AbortError: other registration
            // failures still report.
            /AbortError: Failed to register a ServiceWorker/i,
            // Outlook / Microsoft Defender SafeLinks scanners open emailed links
            // in a headless browser and reject a promise with this exact
            // non-Error value (JAVASCRIPT-REACT-1W). Not a real user.
            /Object Not Found Matching Id/,
          ],
          // Separates the iOS/Android app from the website in Sentry.
          initialScope: {
            tags: { app_platform: window.Capacitor?.getPlatform?.() || 'web' },
          },
          // Drops CSP eval blocks that originate entirely outside our bundle
          // (bots, extensions). Stack-aware, so it can't live in ignoreErrors.
          beforeSend,
        })
      })
      .catch(() => {})
  }

  // Google Analytics 4 — no-ops off the live web host (see src/lib/analytics.js).
  initAnalytics()

  // PostHog product analytics — dormant until VITE_POSTHOG_KEY is set, and like
  // GA4 no-ops off the live web host (see src/lib/posthog.js).
  initPostHog()
})

const root = document.getElementById('root')
markPrerendered(root)

// Last in the tree, so its effect runs after every page's own first effects.
// Once per page load: the pages remount when the tab changes accounts, and
// what was typed before the first render is not for the new account.
let ranAfterFirstRender = false
function AfterFirstRender({ run }) {
  useEffect(() => {
    if (ranAfterFirstRender) return
    ranAfterFirstRender = true
    run()
  }, [run])
  return null
}

function start() {
  const restoreInput = arrivedPrerendered() ? keepTypedInput(root) : null
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <ErrorBoundary>
        <BrowserRouter>
          <AuthProvider>
            <ToastProvider>
            <App />
            <Analytics />
            <SpeedInsights />
            {restoreInput && <AfterFirstRender run={restoreInput} />}
            </ToastProvider>
          </AuthProvider>
        </BrowserRouter>
      </ErrorBoundary>
    </React.StrictMode>
  )
}

// A page with its HTML already on screen waits for its own code, then swaps
// once. If that fails, start anyway: the route's normal error handling applies.
if (arrivedPrerendered()) preloadPage(window.location.pathname).then(start, start)
else start()
