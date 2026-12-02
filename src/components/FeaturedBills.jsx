import { useEffect, useRef } from 'react'
import useFocusAfterLoad from '../lib/useFocusAfterLoad'
import { Link } from 'react-router-dom'
import { billHref } from '../lib/billUrl'
import { federalBillLabel } from '../lib/billLabel'
import BrowseBillCard, { BrowseBillCardSkeleton } from './BrowseBillCard'
import { Button, ErrorState, Icon } from './ui'
import styles from './FeaturedBills.module.css'

/**
 * "Moving this week" on Home, and the bill in the hero card. Both read one
 * fetch of GET /api/featured (src/lib/useFeaturedBills.js): the hero shows
 * the first bill and this section the rest, so no bill appears twice.
 *
 * Every figure shown comes from that response. `civic_score` is the
 * backend's general "civic impact" score, the same for every reader, so it is
 * labelled that way for everyone and left out when the row has none.
 *
 * When every bill has the same score, the score says nothing (live data on
 * 2 Dec 2026: three bills, all 7), so no card shows it. The row's space is
 * still held, unseen, as it is in the skeleton, so a card is as tall as its
 * skeleton whether the scores tie or not.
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

// The score row's space, unseen: the skeleton's footer, and the card's when
// the scores tie. Same text metrics as the real row, so the same height.
const FOOTER_SPACE = (
  <div className={`${styles.score} ${styles.scoreSpace}`} aria-hidden="true">
    <span className={styles.scoreLabel}>Civic impact</span>
  </div>
)

// True when the scores can't tell the bills apart: two or more bills, every
// one with the same score (or none).
function scoresTie(bills) {
  if (bills.length < 2) return false
  return bills.every(b => b.civic_score === bills[0].civic_score)
}

function FeaturedCard({ row, showScore }) {
  const score = showScore && typeof row.civic_score === 'number' ? row.civic_score : null
  return (
    <BrowseBillCard
      bill={toCardBill(row)}
      headingLevel={3}
      linkState={{ bill: row.bill_data }}
      clampSummary
      footer={score != null ? <CivicScore score={score} /> : FOOTER_SPACE}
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

// What the hero's bill is, and no more: /api/featured only takes bills whose
// latest action is in the last 14 days, and the hero is the first of them by
// civic score, then by latest action (api/server.js buildFeaturedBills;
// src/lib/useFeaturedBills.js). Scores often tie, so "top" would claim a
// ranking the data doesn't make.
const HERO_CAPTION = 'Recent action in Congress'

// The hero's card: the first bill from /api/featured, a skeleton while it
// loads. Nothing here is a sample. The caption is the h2 the card's h3 sits
// under: first in the DOM, drawn under the card (column-reverse).
//
// With no bill (empty response) or a failed request the slot keeps the
// skeleton's exact size (the skeleton stays, unseen, under the message), so
// the hero doesn't reflow and the page below doesn't jump.
export function HeroBill({ featured }) {
  // "Try again" goes away while the request runs: focus then moves to the
  // "Moving this week" heading, or to this slot if that section is gone.
  const slotRef = useRef(null)
  const armFocus = useFocusAfterLoad(featured.status !== 'loading', () => document.getElementById('moving-heading') || slotRef.current)
  if (featured.status === 'loading') {
    return (
      <div className={`${styles.hero} ${featured.skeletonVisible ? '' : styles.waiting}`} aria-hidden="true">
        <p className={styles.heroCaption}>{HERO_CAPTION}</p>
        <BrowseBillCardSkeleton footer={FOOTER_SPACE} />
      </div>
    )
  }
  const lead = featured.bills[0]
  if (!lead) {
    const failed = featured.status === 'error'
    return (
      <div className={styles.hero} ref={slotRef}>
        <p className={styles.heroCaption} aria-hidden="true" />
        <div className={styles.heroFallback}>
          <BrowseBillCardSkeleton footer={FOOTER_SPACE} className={styles.heroFallbackFrame} />
          {/* No role=alert: the "Moving this week" ErrorState below already
              announces the failure. */}
          <div className={styles.heroFallbackBody}>
            {failed ? (
              <>
                <p className={styles.heroFallbackText}>This week’s bill isn’t available right now.</p>
                <Button variant="secondary" iconStart="refresh" onClick={() => { armFocus(); featured.retry() }}>Try again</Button>
              </>
            ) : (
              <p className={styles.heroFallbackText}>
                No bill to show here right now.{' '}
                <Link className={styles.heroFallbackLink} to="/search">
                  Search bills
                  <Icon name="arrowRight" size={16} />
                </Link>
              </p>
            )}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className={styles.hero} ref={slotRef}>
      <h2 className={styles.heroCaption}>{HERO_CAPTION}</h2>
      <FeaturedCard row={lead} showScore={!scoresTie(featured.bills)} />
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
            {[0, 1].map(i => <BrowseBillCardSkeleton key={i} footer={FOOTER_SPACE} />)}
            {/* Holds the profile hint's line so it doesn't push Search down. */}
            {showProfileHint && <div className={styles.profileHintSpace} />}
          </div>
        </div>
      ) : rest.length === 0 ? (
        // Nothing beyond the hero's bill: the heading stays, and the
        // skeleton grid's space is held (unseen) under one line, so the page
        // below doesn't jump up when the response is empty.
        <div className={styles.emptyGrid}>
          <div className={`${styles.billGrid} ${styles.emptyFrame}`} aria-hidden="true">
            {[0, 1].map(i => <BrowseBillCardSkeleton key={i} footer={FOOTER_SPACE} />)}
            {showProfileHint && <div className={styles.profileHintSpace} />}
          </div>
          <p className={styles.emptyText}>No other bills to show right now.</p>
        </div>
      ) : (
        <>
          <div className={`${styles.billGrid} ${rest.length === 1 ? styles.billGridOne : ''}`}>
            {rest.map(row => <FeaturedCard key={row.slot} row={row} showScore={!scoresTie(bills)} />)}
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
