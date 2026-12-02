import { useEffect, useState } from 'react'
import Skeleton from './ui/Skeleton.jsx'
import { SKELETON_SHOW_DELAY_MS, markSkeletonShown, markSkeletonHidden } from '../lib/routeLoader'
import styles from './PageSkeleton.module.css'

// Route Suspense fallback: a skeleton shaped like the page that is loading
// (a bill page, a list page, or a plain article), not a spinner. It waits
// SKELETON_SHOW_DELAY_MS before appearing and, once visible, stays at least
// SKELETON_MIN_VISIBLE_MS (src/lib/routeLoader.js).
function layoutFor(pathname) {
  if (/^\/(bill|states)\//.test(pathname)) return 'bill'
  if (/^\/(search|results|bookmarks|topics|ask)(\/|$)/.test(pathname)) return 'list'
  return 'article'
}

export default function PageSkeleton({ pathname = '/' }) {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => { markSkeletonShown(); setVisible(true) }, SKELETON_SHOW_DELAY_MS)
    return () => { clearTimeout(timer); markSkeletonHidden() }
  }, [])

  const layout = layoutFor(pathname)
  return (
    <main className={styles.page} aria-busy="true" aria-label="Loading page">
      {visible && (
        <div className={`${styles.container} ${layout === 'bill' ? styles.narrow : ''}`}>
          {layout === 'bill' ? (
            <>
              <Skeleton width="140px" height="44px" className={styles.back} />
              <Skeleton width="45%" className={styles.meta} />
              <Skeleton width="90%" height="40px" className={styles.heading} />
              <Skeleton width="60%" height="40px" className={styles.heading} />
              <div className={styles.card}><Skeleton lines={4} /></div>
              <div className={styles.card}><Skeleton width="30%" className={styles.meta} /><Skeleton height="12px" /></div>
            </>
          ) : layout === 'list' ? (
            <>
              <Skeleton width="40%" height="40px" className={styles.heading} />
              <Skeleton width="70%" className={styles.sub} />
              {[0, 1, 2].map(i => (
                <div key={i} className={styles.card}>
                  <Skeleton width="35%" className={styles.meta} />
                  <Skeleton width="85%" height="28px" className={styles.heading} />
                  <Skeleton lines={2} />
                </div>
              ))}
            </>
          ) : (
            <>
              <Skeleton width="55%" height="40px" className={styles.heading} />
              <Skeleton width="80%" className={styles.sub} />
              <div className={styles.card}><Skeleton lines={5} /></div>
              <div className={styles.card}><Skeleton lines={3} /></div>
            </>
          )}
        </div>
      )}
    </main>
  )
}
