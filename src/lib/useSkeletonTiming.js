import { useEffect, useRef, useState } from 'react'
import { SKELETON_SHOW_DELAY_MS, SKELETON_MIN_VISIBLE_MS } from './routeLoader'

// The Phase 3 skeleton timing, for skeletons inside a page: a skeleton
// appears only after SKELETON_SHOW_DELAY_MS (a fast response swaps straight
// in) and, once shown, stays SKELETON_MIN_VISIBLE_MS (no one-frame blink).
// `pending` keeps the skeleton's space while waiting; `visible` shows it.
export default function useSkeletonTiming(active) {
  const [visible, setVisible] = useState(false)
  const shownAtRef = useRef(0)
  useEffect(() => {
    if (active) {
      if (visible) return
      const timer = setTimeout(() => { shownAtRef.current = performance.now(); setVisible(true) }, SKELETON_SHOW_DELAY_MS)
      return () => clearTimeout(timer)
    }
    if (!visible) return
    const left = Math.max(0, shownAtRef.current + SKELETON_MIN_VISIBLE_MS - performance.now())
    const timer = setTimeout(() => setVisible(false), left)
    return () => clearTimeout(timer)
  }, [active, visible])
  return { pending: active || visible, visible }
}
