import { Link, useLocation } from 'react-router-dom'
import { Card, Skeleton, Tag } from './ui'
import BillDate from './BillDate'
import { stateNameFor } from '../lib/usStates'
import styles from './BrowseBillCard.module.css'

// The one bill card for lists: Home ("Moving this week" and the hero), topic
// pages and Search with no keyword. Same order as the bill page header:
// jurisdiction Tag first, then bill label, status and date, then the title
// and an optional summary.
//
// `bill` is the view object /api/bills/browse returns (api/billBrowse.js
// buildBillView): { path, jurisdiction, jurisdictionLabel, billLabel,
// statusLabel, latestActionDate, title, summary }. Home maps /api/featured
// rows into the same shape (FeaturedBills.jsx toCardBill).
//
// The title is the card's link; its ::after stretches over the whole card so
// the card stays clickable while crawlers and "open in new tab" get a real
// href. The link carries returnTo (this page, query included) so the bill
// page's Back returns here, plus any `linkState` the caller passes.
export default function BrowseBillCard({ bill, headingLevel = 2, linkState, clampSummary = false, footer, className = '' }) {
  const location = useLocation()
  const H = `h${headingLevel}`
  const isFederal = bill.jurisdiction === 'US'
  const where = bill.jurisdictionLabel || (isFederal ? 'U.S. Congress' : stateNameFor(bill.jurisdiction))
  const state = { ...linkState, returnTo: `${location.pathname}${location.search}` }
  return (
    <Card as="article" variant="ruled" padding="md" interactive={Boolean(bill.path)} className={`${styles.billCard} ${className}`}>
      <div className={styles.billMeta}>
        <Tag tone={isFederal ? 'navy' : 'brass'} className={styles.levelTag}>{where}</Tag>
        {bill.billLabel && <span className={styles.billLabel}>{bill.billLabel}</span>}
        {/* Status and date wrap as one unit, so the dot between them is
            never stranded at the start of a line. */}
        {(bill.statusLabel || bill.latestActionDate) && (
          <span className={styles.when}>
            {bill.statusLabel && <span className={styles.status}>{bill.statusLabel}</span>}
            {bill.latestActionDate && (
              <span className={styles.date}><BillDate value={bill.latestActionDate} /></span>
            )}
          </span>
        )}
      </div>
      {/* The clamp sits on a span inside the link, not on the heading: a
          clamped (overflow: hidden) ancestor scrolled when the link took
          focus and cut the title. */}
      <H className={styles.billTitle}>
        {bill.path ? (
          <Link className={styles.billLink} to={bill.path} state={state}>
            <span className={styles.billTitleText}>{bill.title}</span>
          </Link>
        ) : <span className={styles.billTitleText}>{bill.title}</span>}
      </H>
      {bill.summary && (
        <p className={`${styles.billSummary} ${clampSummary ? styles.clamped : ''}`}>{bill.summary}</p>
      )}
      {footer}
    </Card>
  )
}

// Mirrors the card above line for line (meta row, a three-line title, a
// two-line summary: the typical /api/featured card) so the real card lands
// in the same space. `row` is the browse-list shape (topic pages, Search):
// no summary, a two-line title on phones and one line from 601px, the
// median rows measured on live lists.
export function BrowseBillCardSkeleton({ row = false, footer, className = '' }) {
  return (
    <Card variant="ruled" padding="md" className={`${styles.billCard} ${className}`} aria-hidden="true">
      <div className={`${styles.skeletonMeta} ${row ? styles.skeletonRowMeta : ''}`}>
        <Skeleton width="55%" />
        <Skeleton width="45%" className={styles.skeletonMetaWrap} />
      </div>
      <div className={styles.billTitle}>
        <span className={`${styles.skeletonTitle} ${styles.skeletonLines} ${row ? styles.skeletonRowTitle : ''}`}><Skeleton lines={row ? 2 : 3} /></span>
      </div>
      {!row && <div className={`${styles.billSummary} ${styles.skeletonLines}`}><Skeleton lines={2} /></div>}
      {footer}
    </Card>
  )
}
