import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { billHref } from '../lib/billUrl'
import { federalBillLabel } from '../lib/billLabel'
import BrowseBillCard, { BrowseBillCardSkeleton } from './BrowseBillCard'
import { ErrorState, Icon } from './ui'
import styles from './FeaturedBills.module.css'

/**
 * "Moving this week" on Home, and the bill in the hero card. Both read one
 * fetch of GET /api/featured (src/lib/useFeaturedBills.js): the hero shows
 * the first bill and this section the rest, so no bill appears twice.
 *
 * Every figure shown comes from that response. `civic_score` is the
 * backend's general "civic impact" score, the same for every reader, so it is
 * labelled that way for everyone and left out when the row has none.
 */

// A /api/featured row in the shape BrowseBillCard takes. The latest action is
// the summary line: it is what just happened to the bill.
function toCardBill(row) {
  const bill = row.bill_data || {}
  const label = federalBillLabel(bill.type, bill.number)
  return {
    path: bill.type && bill.number ? billHref(bill) : null,
    jurisdiction: 'US',
    jurisdictionLabel: 'U.S. Congress',
    billLabel: label,
    statusLabel: row.status_label || '',
    latestActionDate: bill.latestActionDate || '',
    title: bill.title || label,
    summary: bill.latestAction || '',
  }
}

function CivicScore({ score }) {
  const pct = Math.max(0, Math.min(100, (score / 10) * 100))
  return (
    <div className={styles.score}>
      <span className={styles.scoreLabel}>Civic impact</span>
      <span className={styles.scoreBar} aria-hidden="true">
        <span className={styles.scoreFill} style={{ width: `${pct}%` }} />
      </span>
      <span className={styles.scoreValue}>{score}/10</span>
    </div>
  )
}

const SCORE_SKELETON = <div className={styles.score} />

function FeaturedCard({ row }) {
  const score = typeof row.civic_score === 'number' ? row.civic_score : null
  return (
    <BrowseBillCard
      bill={toCardBill(row)}
      headingLevel={3}
      linkState={{ bill: row.bill_data }}
      clampSummary
      footer={score != null ? <CivicScore score={score} /> : null}
    />
  )
}

function relativeTime(iso) {
  if (!iso) return null
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return null
  const mins = Math.floor((Date.now() - then) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs} hr${hrs === 1 ? '' : 's'} ago`
  const days = Math.floor(hrs / 24)
  return `${days} day${days === 1 ? '' : 's'} ago`
}

const HERO_CAPTION = 'Top bill in Congress this week'

// The hero's card: the first bill from /api/featured, a skeleton while it
// loads, nothing when there is no bill (Home then lays the hero out as text
// only). Nothing here is a sample. The caption is the h2 the card's h3 sits
// under: first in the DOM, drawn under the card (column-reverse).
export function HeroBill({ featured }) {
  if (featured.status === 'loading') {
    return (
      <div className={`${styles.hero} ${featured.skeletonVisible ? '' : styles.waiting}`} aria-hidden="true">
        <p className={styles.heroCaption}>{HERO_CAPTION}</p>
        <BrowseBillCardSkeleton footer={SCORE_SKELETON} />
      </div>
    )
  }
  const lead = featured.bills[0]
  if (!lead) return null
  return (
    <div className={styles.hero}>
      <h2 className={styles.heroCaption}>{HERO_CAPTION}</h2>
      <FeaturedCard row={lead} />
    </div>
  )
}

export default function FeaturedBills({ featured, showProfileHint }) {
  const { status, bills, rankedAt, retry, skeletonVisible } = featured
  const rest = bills.slice(1)
  const headingRef = useRef(null)
  const retriedRef = useRef(false)

  // After "Try again", the button is gone: put focus on the section heading
  // once the retry lands, instead of dropping it to <body>.
  useEffect(() => {
    if (retriedRef.current && status !== 'loading') {
      retriedRef.current = false
      headingRef.current?.focus()
    }
  }, [status])

  // Nothing beyond the hero's bill: no section.
  if (status === 'ok' && rest.length === 0) return null

  const updated = status === 'ok' ? relativeTime(rankedAt) : null

  return (
    <section className={styles.moving} aria-labelledby="moving-heading">
      <div className={styles.movingHead}>
        <h2 id="moving-heading" ref={headingRef} tabIndex={-1} className={styles.movingTitle}>Moving this week</h2>
        {/* Always rendered, so its line is there before the data is. */}
        <p className={styles.movingMeta}>
          {status !== 'error' && <>U.S. Congress{updated && <> · Updated <span className={styles.updated}>{updated}</span></>}</>}
        </p>
      </div>

      {status === 'error' ? (
        <ErrorState
          title="This week’s bills didn’t load"
          body="Try again in a moment."
          onRetry={() => { retriedRef.current = true; retry() }}
          headingLevel={3}
        />
      ) : status === 'loading' ? (
        <div role="status">
          <span className={styles.srOnly}>Loading bills moving this week</span>
          <div className={`${styles.billGrid} ${skeletonVisible ? '' : styles.waiting}`} aria-hidden="true">
            {[0, 1].map(i => <BrowseBillCardSkeleton key={i} footer={SCORE_SKELETON} />)}
            {/* Holds the profile hint's line so it doesn't push Search down. */}
            {showProfileHint && <div className={styles.profileHintSpace} />}
          </div>
        </div>
      ) : (
        <>
          <div className={`${styles.billGrid} ${rest.length === 1 ? styles.billGridOne : ''}`}>
            {rest.map(row => <FeaturedCard key={row.slot} row={row} />)}
          </div>
          {showProfileHint && (
            <p className={styles.profileHint}>
              <Link className={styles.profileHintLink} to="/profile">
                Build a profile to see how each bill affects you
                <Icon name="arrowRight" size={16} />
              </Link>
            </p>
          )}
        </>
      )}
    </section>
  )
}
