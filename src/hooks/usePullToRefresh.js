import { useState, useEffect, useRef } from 'react'
import { haptic } from '../lib/haptics'

/**
 * Pull-to-refresh hook for native-feel refresh on scroll pages.
 * Returns { refreshing, pullProgress }; the page renders its own indicator
 * from them. Listens on window touch events.
 *
 * A Light haptic plays once per pull, at the moment the pull crosses the
 * threshold (the point where letting go will refresh), like UIRefreshControl.
 *
 * @param {Function} onRefresh — async function to call when refresh triggers
 * @param {Object} options — { threshold: pixels to pull (default 80) }
 */
export default function usePullToRefresh(onRefresh, { threshold = 80 } = {}) {
  const [refreshing, setRefreshing] = useState(false)
  const [pullProgress, setPullProgress] = useState(0)
  const startY = useRef(0)
  const pulling = useRef(false)
  const armed = useRef(false)

  useEffect(() => {
    function onTouchStart(e) {
      pulling.current = false
      armed.current = false
      if (window.scrollY > 0 || refreshing) return
      // A pinch, or a drag inside a modal (whose own content is what the
      // finger is scrolling), is not a pull on the page behind it.
      if (e.touches.length > 1 || e.target?.closest?.('[aria-modal="true"]')) return
      startY.current = e.touches[0].clientY
      pulling.current = true
    }

    function onTouchMove(e) {
      if (!pulling.current || refreshing) return
      const delta = e.touches[0].clientY - startY.current
      // Scrolled down into the page mid-drag: not a pull any more.
      if (delta < 0 || window.scrollY > 0) {
        armed.current = false
        setPullProgress(0)
        return
      }
      const progress = Math.min(delta / threshold, 1)
      if (progress >= 1 && !armed.current) {
        armed.current = true
        haptic.light()
      } else if (progress < 1) {
        armed.current = false
      }
      setPullProgress(progress)
    }

    async function onTouchEnd() {
      if (!pulling.current) return
      pulling.current = false
      armed.current = false
      if (pullProgress >= 1 && !refreshing) {
        setRefreshing(true)
        setPullProgress(0)
        try {
          await onRefresh()
        } finally {
          setRefreshing(false)
        }
      } else {
        setPullProgress(0)
      }
    }

    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchmove', onTouchMove, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    return () => {
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
    }
  }, [onRefresh, refreshing, pullProgress, threshold])

  return { refreshing, pullProgress }
}
