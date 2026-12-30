import { lazy, useState } from 'react'
import { settleRouteModule } from './chunkRecovery'
import { holdForSkeleton } from './routeLoader'

// A page whose code loads on demand. It holds the Suspense loader if a
// stale-chunk reload is already on its way (settleRouteModule), and keeps the
// route skeleton up for its minimum time once it has appeared
// (routeLoader.js).
//
// `preload()` loads the chunk ahead of time. A page that mounts after that
// renders in the same pass, with no Suspense fallback.
export function lazyRoute(load) {
  let ready = null
  const loadModule = () => load().then(settleRouteModule).then((mod) => { ready = mod.default; return mod })
  const Lazy = lazy(() => loadModule().then((mod) => holdForSkeleton().then(() => mod)))
  function Page() {
    // Decided once per mount, so a chunk landing mid-visit can't remount it.
    const [Component] = useState(() => ready || Lazy)
    return <Component />
  }
  Page.preload = loadModule
  return Page
}
