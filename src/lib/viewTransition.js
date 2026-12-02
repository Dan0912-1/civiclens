import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useLocation } from 'react-router-dom'

// Route crossfade with the View Transitions API (Safari 18+, Chrome 111+).
// Elsewhere, and under prefers-reduced-motion, the page just swaps.
//
// The app uses <BrowserRouter>, whose <Link viewTransition> needs a data
// router, so App renders <Routes location={useViewTransitionLocation()}>:
// when the path changes it keeps showing the old page until the browser has
// captured it, then swaps inside document.startViewTransition(). The
// crossfade timing is in src/index.css (::view-transition-*: --dur-base).
// Query-string changes (search filters, ?q=) swap at once: only a new page
// crossfades.

export function canViewTransition() {
  if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function') return false
  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false
  } catch { /* old browsers: no matchMedia, no view transitions either */ }
  return true
}

export function useViewTransitionLocation() {
  const location = useLocation()
  const [shown, setShown] = useState(location)
  const running = useRef(null)
  const latest = useRef(location)
  latest.current = location
  const animate = location.pathname !== shown.pathname && canViewTransition()

  useLayoutEffect(() => {
    if (location.key === shown.key) return
    if (!animate) { setShown(location); return }
    // A second navigation mid-crossfade: finish the first one now.
    running.current?.skipTransition?.()
    let swapped = false
    // Always swap to the newest location, so a skipped earlier crossfade
    // that finishes late can't put an old page back.
    const swap = () => { if (!swapped) { swapped = true; flushSync(() => setShown(latest.current)) } }
    let t
    try {
      t = document.startViewTransition(swap)
    } catch {
      swap()
      return
    }
    running.current = t
    // The browser runs swap even when it skips the animation; this is a
    // belt for an engine that doesn't.
    t.updateCallbackDone?.catch(() => {}).finally(swap)
    t.finished?.catch(() => {}).finally(() => {
      if (running.current === t) running.current = null
      clearBillTitle()
    })
    // `shown` is deliberately left out: this reacts to navigations only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location])

  return animate ? shown : location
}

// Shared element: the bill title morphs from the tapped feed card into the
// bill page's <h1> (BillDetail.module.css .title). Only the tapped card's
// title carries the name, so it stays unique on the old page.
let named = null
function clearBillTitle() {
  if (named) named.style.viewTransitionName = ''
  named = null
}

// Named on click; cleared when the crossfade ends, or on the next click if
// the click didn't navigate (a link to the page already open).
export function nameBillTitle(el) {
  if (!el || !canViewTransition()) return
  if (named && named !== el) named.style.viewTransitionName = ''
  el.style.viewTransitionName = 'bill-title'
  named = el
}
