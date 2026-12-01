// Timing for the route skeleton (src/components/PageSkeleton.jsx), the
// Suspense fallback while a page's chunk loads.
//
// - Show delay: the skeleton appears only after 150ms, so a cached or fast
//   chunk swaps straight in with no flash.
// - Minimum visible: once shown, it stays at least 300ms, so a chunk that
//   lands at 160ms doesn't blink the skeleton for one frame.
//
// The minimum is enforced on the loading side: lazyRoute (App.jsx) awaits
// holdForSkeleton() before handing React the page module.
export const SKELETON_SHOW_DELAY_MS = 150
export const SKELETON_MIN_VISIBLE_MS = 300

let shownAt = 0

export function markSkeletonShown() { shownAt = performance.now() }
export function markSkeletonHidden() { shownAt = 0 }

export function holdForSkeleton() {
  if (!shownAt) return Promise.resolve()
  const left = shownAt + SKELETON_MIN_VISIBLE_MS - performance.now()
  return left > 0 ? new Promise(resolve => setTimeout(resolve, left)) : Promise.resolve()
}
