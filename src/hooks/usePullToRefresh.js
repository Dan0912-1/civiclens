import { useState, useEffect, useRef } from 'react'
import { haptic } from '../lib/haptics'

// Once armed, the pull must fall back below this much of the threshold before
// it can arm (and play the haptic) again, so finger jitter right at the
// threshold doesn't buzz repeatedly.
const DISARM_BELOW = 0.8

/**
 * Pull-to-refresh hook for native-feel refresh on scroll pages.
 * Returns { refreshing, pullProgress }; the page renders its own indicator
 * from them. Listens on window touch events.
 *
 * A Light haptic plays when the pull crosses the threshold: the moment when
 * letting go will refresh, like UIRefreshControl. Release refreshes exactly
 * when the pull is armed, so the haptic never promises a refresh that
 * doesn't come.
 *
 * @param {Function} onRefresh — async function to call when refresh triggers
 * @param {Object} options — { threshold: pixels to pull (default 80) }
 */
export default function usePullToRefresh(onRefresh, { threshold = 80 } = {}) {
  const [refreshing, setRefreshing] = useState(false)
  const [pullProgress, setPullProgress] = useState(0)
  const start = useRef({ x: 0, y: 0 })
  const pulling = useRef(false)
  const armed = useRef(false)
  const refreshingRef = useRef(false)
  const onRefreshRef = useRef(onRefresh)
  onRefreshRef.current = onRefresh

  useEffect(() => {
    function reset() {
      pulling.current = false
      armed.current = false
      setPullProgress(0)
    }

    function onTouchStart(e) {
      pulling.current = false
      armed.current = false
      if (window.scrollY > 0 || refreshingRef.current) return
      // A pinch, or any touch while a modal is open (backdrop included), is
      // not a pull on the page behind it.
      if (e.touches.length > 1 || document.querySelector('[aria-modal="true"]')) return
      start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
      pulling.current = true
    }

    function onTouchMove(e) {
      if (!pulling.current || refreshingRef.current) return
      const dx = e.touches[0].clientX - start.current.x
      const dy = e.touches[0].clientY - start.current.y
      // The page scrolled under the finger: this gesture is a scroll now, and
      // stays one until the finger lifts (so it can't re-arm and buzz again).
      if (window.scrollY > 0) {
        reset()
        return
      }
      // Back above the start point, or a mostly sideways drag (BillCard's
      // swipe-to-save): not pulling right now.
      if (dy < 0 || Math.abs(dx) > Math.abs(dy)) {
        armed.current = false
        setPullProgress(0)
        return
      }
      const progress = Math.min(dy / threshold, 1)
      if (progress >= 1 && !armed.current) {
        armed.current = true
        haptic.light()
      } else if (progress < DISARM_BELOW) {
        armed.current = false
      }
      setPullProgress(progress)
    }

    async function onTouchEnd() {
      if (!pulling.current) return
      const willRefresh = armed.current
      reset()
      if (!willRefresh || refreshingRef.current) return
      refreshingRef.current = true
      setRefreshing(true)
      try {
        await onRefreshRef.current()
      } finally {
        refreshingRef.current = false
        setRefreshing(false)
      }
    }

    // A system gesture cancelling the touch: clear the pull, don't refresh.
    function onTouchCancel() {
      if (pulling.current) reset()
    }

    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchmove', onTouchMove, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    window.addEventListener('touchcancel', onTouchCancel, { passive: true })
    return () => {
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
      window.removeEventListener('touchcancel', onTouchCancel)
    }
  }, [threshold])

  return { refreshing, pullProgress }
}
