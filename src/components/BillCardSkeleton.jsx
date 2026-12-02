import { Skeleton } from './ui'
import styles from './BillCard.module.css'
import sk from './BillCardSkeleton.module.css'

// BillCard (the keyword-search and feed card) while it loads, built from the
// card's own classes so each line sits where the real one will: bill number
// and chamber, the stage dots, a two-line title, a three-line latest action
// (the median live card) and the Personalize button.
export default function BillCardSkeleton({ personalize = true }) {
  return (
    <div className={`${styles.card} ${sk.card}`} aria-hidden="true">
      <div className={styles.accentLine} />
      <div className={styles.cardHeader}>
        <Skeleton width="50%" className={sk.small} />
        <span className={`${styles.chamber} ${sk.ghost}`}>Senate</span>
      </div>
      <div className={styles.miniProgress}>
        <Skeleton width="35%" className={sk.small} />
      </div>
      <div className={`${styles.title} ${sk.title}`}><Skeleton lines={2} /></div>
      <div className={`${styles.action} ${sk.action}`}><Skeleton lines={3} /></div>
      {personalize && <Skeleton width="55%" height="var(--control-md)" className={styles.personalizeBtn} />}
    </div>
  )
}
