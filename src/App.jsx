import { useEffect, useLayoutEffect, useRef, useState, Suspense } from 'react'
import { Routes, Route, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from './context/AuthContext'
import { supabase, getSessionSafe } from './lib/supabase'
import { initPushIfGranted, setPushNavigate } from './lib/pushNotifications'
import { flush as flushOfflineQueue } from './lib/offlineQueue'
import { getApiBase } from './lib/api'
import { applyRouteMeta } from './lib/pageMeta'
import { routeMeta } from './lib/routeMeta'
import { isKnownPath } from './lib/routes'
import { lazyRoute } from './lib/lazyRoute.jsx'
import { arrivedPrerendered } from './lib/prerendered'
import { IOS_APP_STORE_UPDATE_URL } from './lib/appStore'
import { takeReturnTo } from './lib/returnTo'
import { isNativePlatform } from './lib/haptics'
import Onboarding from './components/Onboarding.jsx'
import Nav from './components/Nav.jsx'
import OfflineScreen from './components/OfflineScreen.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import PageSkeleton from './components/PageSkeleton.jsx'
import { useViewTransitionLocation } from './lib/viewTransition'

// Home is imported statically: it's the most-visited route, and lazy-loading
// it put an extra network round trip (chunk fetch after React mounts) between
// the user and first meaningful paint. Costs ~10 KB gzip on the entry chunk.
import Home from './pages/Home.jsx'

// Lazy-loaded pages — reduces initial bundle size (src/lib/lazyRoute.jsx).
const Profile = lazyRoute(() => import('./pages/Profile.jsx'))
const Results = lazyRoute(() => import('./pages/Results.jsx'))
const BillDetail = lazyRoute(() => import('./pages/BillDetail.jsx'))
const About = lazyRoute(() => import('./pages/About.jsx'))
const Bookmarks = lazyRoute(() => import('./pages/Bookmarks.jsx'))
const Privacy = lazyRoute(() => import('./pages/Privacy.jsx'))
const Terms = lazyRoute(() => import('./pages/Terms.jsx'))
const Search = lazyRoute(() => import('./pages/Search.jsx'))
const Ask = lazyRoute(() => import('./pages/Ask.jsx'))
const TopicPage = lazyRoute(() => import('./pages/TopicPage.jsx'))
const TopicsIndex = lazyRoute(() => import('./pages/TopicsIndex.jsx'))
const Contact = lazyRoute(() => import('./pages/Contact.jsx'))
const Settings = lazyRoute(() => import('./pages/Settings.jsx'))
const Admin = lazyRoute(() => import('./pages/Admin.jsx'))
const TeacherDashboard = lazyRoute(() => import('./pages/TeacherDashboard.jsx'))
const JoinClassroom = lazyRoute(() => import('./pages/JoinClassroom.jsx'))
const ClassroomDetail = lazyRoute(() => import('./pages/ClassroomDetail.jsx'))
const ClassroomView = lazyRoute(() => import('./pages/ClassroomView.jsx'))
const NotFound = lazyRoute(() => import('./pages/NotFound.jsx'))
// Component sheet: unlinked and noindex (see UiDemo.jsx).
const UiDemo = lazyRoute(() => import('./pages/UiDemo.jsx'))

// Loads a page's chunk before the first render. main.jsx awaits it on pages
// that arrive with their HTML already in them, so React replaces that HTML
// with the finished page rather than a loading skeleton.
export function preloadPage(url) {
  const pathname = url.toLowerCase()
  const page = {
    '/classroom': TeacherDashboard, '/about': About, '/ask': Ask, '/search': Search,
    '/topics': TopicsIndex, '/contact': Contact, '/support': Contact, '/privacy': Privacy, '/terms': Terms,
  }[pathname] || (pathname.startsWith('/topics/') && isKnownPath(pathname) ? TopicPage : NotFound)
  return page.preload()
}

// /search?ask=1 was the Ask entry before /ask had a page of its own; old
// links and bookmarks land on /ask. Client-side only: vercel.json used to
// 301 /ask to /search?ask=1, and a browser that cached that 301 would loop
// if the server redirected back.
function SearchRoute() {
  const [params] = useSearchParams()
  if (params.get('ask') === '1') return <Navigate to="/ask" replace />
  return <Search />
}

export default function App() {
  const { user, loading } = useAuth()
  const { pathname } = useLocation()
  // The location the routes render: it trails the URL by one frame during a
  // route crossfade (src/lib/viewTransition.js).
  const routeLocation = useViewTransitionLocation()
  const navigate = useNavigate()
  // The welcome screen is for the native app's first launch only. On the web
  // it covered the homepage on a first visit (full screen on phones) with
  // different messaging from the hero right behind it (QA); the hero
  // introduces the site on its own.
  const [showOnboarding, setShowOnboarding] = useState(false)
  // Mounted once it has been shown, and kept mounted after it closes, so the
  // dialog can play its exit and hand focus back before it goes.
  const [onboardingMounted, setOnboardingMounted] = useState(false)
  useEffect(() => {
    let seen = true
    try { seen = !!localStorage.getItem('ck_onboarded_v2') } catch { /* storage blocked */ }
    if (seen) return
    let cancelled = false
    isNativePlatform().then(native => {
      if (native && !cancelled) { setShowOnboarding(true); setOnboardingMounted(true) }
    }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  // Inject navigate into push notification handler so it uses SPA routing
  useEffect(() => { setPushNavigate(navigate) }, [navigate])

  // Scroll to top on route change: when the new page renders, so the
  // crossfade starts from where the old page was. Not on the first render of a
  // page that arrived with its HTML: the reader may already be scrolling it.
  const firstPath = useRef(arrivedPrerendered() ? routeLocation.pathname : null)
  useLayoutEffect(() => {
    if (firstPath.current === routeLocation.pathname) return
    firstPath.current = null
    window.scrollTo(0, 0)
  }, [routeLocation.pathname])

  // After OAuth sign-in, return to where the user started (e.g. a student who
  // tapped "Sign in with Google" on a Google Classroom assignment). The OAuth
  // flow redirects to the app root, so we stash the origin URL and restore it
  // once the session lands.
  useEffect(() => {
    if (!user) return
    const target = takeReturnTo()
    if (target && target !== pathname + window.location.search) {
      navigate(target, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user])

  // Title, description, canonical and share tags for the page on screen
  // (src/lib/routeMeta.js). Keyed on the rendered location, not the URL, which
  // changes before a crossfade has swapped the page. A bill page then adds its
  // own title and description (BillDetail.jsx).
  useEffect(() => { applyRouteMeta(routeMeta(routeLocation.pathname)) }, [routeLocation.pathname])

  // Hide splash screen after a brief branded moment. No haptic here: nothing
  // the user did caused it (see src/lib/haptics.js).
  useEffect(() => {
    if (loading) return
    let cancelled = false

    async function splashSequence() {
      if (!cancelled) {
        try {
          const { SplashScreen } = await import('@capacitor/splash-screen')
          await SplashScreen.hide({ fadeOutDuration: 300 })
        } catch {}
      }
    }

    const timer = setTimeout(splashSequence, 200)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [loading])

  // Set status bar style — nav is always navy so text should be light (native only)
  useEffect(() => {
    import('@capacitor/core')
      .then(({ Capacitor }) => {
        if (!Capacitor.isNativePlatform()) return
        return import('@capacitor/status-bar').then(({ StatusBar, Style }) => {
          // Style.Dark means light text, for dark backgrounds.
          StatusBar.setStyle({ style: Style.Dark })
          // Native API takes a hex string, not a CSS variable: this is --navy-9.
          StatusBar.setBackgroundColor({ color: '#0A1929' }).catch(() => {})
        })
      })
      .catch(() => {})
  }, []) // style never varies — run once

  // Re-register push for logged-in native users who ALREADY granted
  // permission. First-time permission is requested via the PushPrompt soft
  // primer on the Results page — calling requestPermissions() here used to
  // fire the one-shot iOS system dialog contextless at login.
  useEffect(() => {
    if (!user || !supabase) return
    getSessionSafe().then((session) => {
      if (session?.access_token) {
        initPushIfGranted(user.id, session.access_token)
      }
    })
  }, [user])

  // Force-update check — compare installed version against server minimum
  useEffect(() => {
    async function checkVersion() {
      try {
        const { Capacitor } = await import('@capacitor/core')
        if (!Capacitor.isNativePlatform()) return
        const resp = await fetch(`${getApiBase()}/api/version`)
        if (!resp.ok) return
        const { minVersion } = await resp.json()
        // Injected by Vite at build time from package.json — see vite.config.js
        const installed = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0'
        if (compareVersions(installed, minVersion) < 0) {
          // User is running an outdated version — block usage
          document.getElementById('force-update')?.remove()
          const el = document.createElement('div')
          el.id = 'force-update'
          const overlay = document.createElement('div')
          Object.assign(overlay.style, { position: 'fixed', inset: '0', zIndex: '99999', background: 'var(--navy)', color: 'white', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: '2rem' })
          const h2 = document.createElement('h2')
          Object.assign(h2.style, { fontFamily: 'var(--font-display)', fontSize: 'var(--text-lg)', marginBottom: 'var(--space-4)' })
          h2.textContent = 'Update Required'
          const p = document.createElement('p')
          Object.assign(p.style, { color: 'var(--white-a11)', marginBottom: 'var(--space-5)', maxWidth: '300px' })
          p.textContent = 'A new version of CapitolKey is available. Please update to continue.'
          const a = document.createElement('a')
          a.href = IOS_APP_STORE_UPDATE_URL
          Object.assign(a.style, { background: 'var(--amber)', color: 'var(--navy)', padding: '0.75rem 2rem', borderRadius: '12px', fontWeight: '700', textDecoration: 'none' })
          a.textContent = 'Update Now'
          overlay.append(h2, p, a)
          el.appendChild(overlay)
          document.body.appendChild(el)
        }
      } catch {
        // version check is best-effort
      }
    }
    checkVersion()
  }, [])

  // Deep link handling — Capacitor App plugin listens for universal/app links
  useEffect(() => {
    let cleanup
    import('@capacitor/app')
      .then(({ App }) => {
        const listener = App.addListener('appUrlOpen', (event) => {
          const url = new URL(event.url)
          const path = url.pathname
          // Validate /bill/:congress/:type/:number — congress is numeric, type is alpha, number is numeric
          if (path.startsWith('/bill/')) {
            const parts = path.split('/')
            const congress = parts[2], type = parts[3], number = parts[4]
            if (/^\d+$/.test(congress) && /^[a-z]+$/i.test(type) && /^\d+$/.test(number)) {
              // The query carries the assignment id (?gcr=, ?assignment=).
              navigate(`/bill/${congress}/${type}/${number}${url.search}`)
            }
          } else if (path.startsWith('/classroom/join/')) {
            // Validate /classroom/join/:code — 6 alphanumeric chars
            const code = path.split('/')[3]
            if (/^[A-Z0-9]{6}$/i.test(code)) {
              navigate(`/classroom/join/${code.toUpperCase()}`)
            } else {
              navigate('/classroom/join')
            }
          } else if (path.startsWith('/classroom/view/')) {
            // Anonymous classroom view deep link
            const code = path.split('/')[3]
            if (/^[A-Z0-9]{6}$/i.test(code)) {
              navigate(`/classroom/view/${code.toUpperCase()}`)
            }
          } else if (url.protocol === 'https:' && isKnownPath(path)) {
            // Other universal links (/search, /bookmarks, /classroom/:id).
            // https only: the sign-in callback scheme is AuthContext's.
            navigate(path + url.search)
          }
        })
        cleanup = () => listener.then?.(l => l.remove()) || listener.remove?.()
      })
      .catch(() => {})
    return () => cleanup?.()
  }, [navigate])

  // Anything still queued from an earlier visit: the other flushes need the
  // connection to drop and return, or the app to resume, while the page is open.
  useEffect(() => {
    if (navigator.onLine !== false) flushOfflineQueue()
  }, [])

  // App foreground/background state — flush offline queue on resume and
  // dispatch a custom event so pages with in-flight API calls can recover
  // from zombie loading states (e.g. LLM personalization that finished while
  // the app was backgrounded and the frontend never got the response).
  useEffect(() => {
    let cleanup
    import('@capacitor/app')
      .then(({ App }) => {
        const listener = App.addListener('appStateChange', ({ isActive }) => {
          if (isActive) {
            // Flush any requests queued while offline/backgrounded
            flushOfflineQueue()
            // Notify pages so they can re-check pending operations
            window.dispatchEvent(new CustomEvent('ck:app-resumed'))
          }
        })
        cleanup = () => listener.then?.(l => l.remove()) || listener.remove?.()
      })
      .catch(() => {})
    return () => cleanup?.()
  }, [])

  function completeOnboarding() {
    try { localStorage.setItem('ck_onboarded_v2', '1') } catch {}
    setShowOnboarding(false)
  }

  return (
    <>
      {onboardingMounted && (
        <Onboarding open={showOnboarding && pathname === '/'} onClose={completeOnboarding} />
      )}
      <OfflineScreen />
      <Nav />
      {/* Each page renders its own <main>; this wrapper is only the skip
          link's target. It was a second <main> nested around every page's. */}
      <div id="main-content" tabIndex={-1}>
      <ErrorBoundary resetKey={routeLocation.pathname}>
      <Suspense fallback={<PageSkeleton pathname={routeLocation.pathname} />}>
        {/* The same list the server uses (src/lib/routes.js), so a URL it
            answers with a 404 is "Page not found" here too. */}
        {!isKnownPath(routeLocation.pathname) ? <NotFound /> : (
        <Routes location={routeLocation}>
          <Route path="/"          element={<Home />} />
          <Route path="/profile"   element={<Profile />} />
          <Route path="/results"   element={<Results />} />
          <Route path="/search"    element={<SearchRoute />} />
          <Route path="/ask"       element={<Ask />} />
          <Route path="/topics"    element={<TopicsIndex />} />
          <Route path="/topics/:slug" element={<TopicPage />} />
          <Route path="/bill/:congress/:type/:number" element={<BillDetail />} />
          <Route path="/states/:state/:session/:type/:number" element={<BillDetail />} />
          {/* No session: resolves to the latest session's bill and redirects
              to its full URL (BillDetail). */}
          <Route path="/states/:state/:type/:number" element={<BillDetail />} />
          <Route path="/about"     element={<About />} />
          <Route path="/contact"   element={<Contact />} />
          <Route path="/support"   element={<Contact />} />
          <Route path="/bookmarks" element={<Bookmarks />} />
          <Route path="/privacy"   element={<Privacy />} />
          <Route path="/terms"     element={<Terms />} />
          <Route path="/settings"  element={<Settings />} />
          <Route path="/admin"          element={<Admin />} />
          <Route path="/educators" element={<Navigate to="/classroom" replace />} />
          {/* Also 301s in vercel.json for direct visits and crawlers. */}
          <Route path="/classrooms" element={<Navigate to="/classroom" replace />} />
          <Route path="/faq" element={<Navigate to="/about#faq" replace />} />
          <Route path="/classroom"       element={<TeacherDashboard />} />
          <Route path="/classroom/join"  element={<JoinClassroom />} />
          <Route path="/classroom/join/:code" element={<JoinClassroom />} />
          <Route path="/classroom/:id"       element={<ClassroomDetail />} />
          <Route path="/classroom/view/:code" element={<ClassroomView />} />
          <Route path="/__ui" element={<UiDemo />} />
        </Routes>
        )}
      </Suspense>
      </ErrorBoundary>
      </div>
    </>
  )
}

// Semver comparison: returns -1, 0, or 1
function compareVersions(a, b) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) < (pb[i] || 0)) return -1
    if ((pa[i] || 0) > (pb[i] || 0)) return 1
  }
  return 0
}
