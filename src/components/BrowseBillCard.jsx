import { Link } from 'react-router-dom'
import { Tag } from './ui'
import { stateNameFor } from '../lib/usStates'
import styles from './BrowseBillCard.module.css'

// One bill in a browse list (topic pages, Search with no keyword). Takes the
// view object /api/bills/browse returns (api/billBrowse.js buildBillView).
// The jurisdiction tag comes first so every card says whose bill it is.
export default function BrowseBillCard({ bill }) {
  const isFederal = bill.jurisdiction === 'US'
  const where = bill.jurisdictionLabel || (isFederal ? 'U.S. Congress' : stateNameFor(bill.jurisdiction))
  return (
    <Link to={bill.path} className={styles.billCard}>
      <div className={styles.billMeta}>
        <Tag tone={isFederal ? 'navy' : 'brass'} className={styles.levelTag}>{where}</Tag>
        <span className={styles.billLabel}>{bill.billLabel}</span>
        {bill.statusLabel && (
          <>
            <span className={styles.metaDot}>·</span>
            <span className={styles.statusBadge}>{bill.statusLabel}</span>
          </>
        )}
        {bill.latestActionDate && (
          <>
            <span className={styles.metaDot}>·</span>
            <span>{bill.latestActionDate}</span>
          </>
        )}
      </div>
      <h2 className={styles.billTitle}>{bill.title}</h2>
      {bill.summary && <p className={styles.billSummary}>{bill.summary}</p>}
    </Link>
  )
}
