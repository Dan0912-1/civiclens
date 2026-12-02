import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getApiBase } from '../lib/api'
import { billHref } from '../lib/billUrl'
import { formatBillNumber } from '../lib/pageMeta'
import useSkeletonTiming from '../lib/useSkeletonTiming'
import BrowseBillCard, { BrowseBillCardSkeleton } from './BrowseBillCard'
import { ErrorState, Icon } from './ui'
import styles from './FeaturedBills.module.css'

/**
 * "Moving this week" on Home, and the bill in the hero card.
 *
 * Data source: GET /api/featured. The backend ranks the `curated_bills`
 * table, which a daily job (6:00 UTC, api/server.js refreshCuratedBills)
 * fills with recently updated bills from Congress.gov, and returns the top
 * three. Home fetches once (useFeaturedBills) and shows the first bill in
 * the hero and the rest in this section, so no bill appears twice.
 *
 * Every figure shown comes from that response. `civic_score` is the
 * backend's general "civic impact" score, the same for every reader, so it is
 * labelled that way for everyone and left out when the row has none.
 */

export function useFeaturedBills() {
  const [state, setState] = useState({ status: 'loading', bills: [], rankedAt: null })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const resp = await fetch(`${getApiBase()}/api/featured`)
        if (!resp.ok) throw new Error('fetch failed')
        const data = await resp.json()
        if (cancelled) return
        setState({ status: 'ok', bills: Array.isArray(data.bills) ? data.bills : [], rankedAt: data.rankedAt || null })
      } catch {
        if (!cancelled) setState({ status: 'error', bills: [], rankedAt: null })
      }
    }
    load()
    return () => { cancelled = true }
  }, [attempt])

  const retry = useCallback(() => {
    setState({ status: 'loading', bills: [], rankedAt: null })
    setAttempt(a => a + 1)
  }, [])

  return { ...state, retry }
}

// A /api/featured row in the shape BrowseBillCard takes. The latest action is
// the summary line: it is what just happened to the bill.
function toCardBill(row) {
  const bill = row.bill_data || {}
  const routable = Boolean(bill.type && bill.number)
  return {
    path: routable ? billHref(bill) : null,
    jurisdiction: 'US',
    jurisdictionLabel: 'U.S. Congress',
    billLabel: formatBillNumber(bill.type, bill.number),
    statusLabel: row.status_label || '',
    latestActionDate: bill.latestActionDate || '',
    title: bill.title || formatBillNumber(bill.type, bill.number),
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

function FeaturedCard({ row, className }) {
  const score = typeof row.civic_score === 'number' ? row.civic_score : null
  return (
    <BrowseBillCard
      bill={toCardBill(row)}
      headingLevel={3}
      linkState={{ bill: row.bill_data }}
      clampSummary
      className={className}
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

// The hero's card: the first bill moving this week, a skeleton while it
// loads, nothing when there is no bill (Home then lays the hero out as text
// only). Nothing here is a sample. Its caption is the h2 that the card's h3
// sits under; it comes first in the DOM and is drawn under the card.
export function HeroBill({ featured }) {
  const skeleton = useSkeletonTiming(featured.status === 'loading')
  if (featured.status === 'loading' || skeleton.pending) {
    return (
      <div className={styles.hero}>
        <h2 className={styles.heroCaption}>Moving in Congress this week</h2>
        <BrowseBillCardSkeleton
          footer={SCORE_SKELETON}
          className={skeleton.visible ? '' : styles.waiting}
        />
      </div>
    )
  }
  const lead = featured.bills[0]
  if (!lead) return null
  return (
    <div className={styles.hero}>
      <h2 className={styles.heroCaption}>Moving in Congress this week</h2>
      <FeaturedCard row={lead} />
    </div>
  )
}

// Whether HeroBill will draw a card (loading counts: its space is held).
export function heroHasBill(featured) {
  return featured.status === 'loading' || featured.bills.length > 0
}

export default function FeaturedBills({ featured, showProfileHint }) {
  const { status, bills, rankedAt, retry } = featured
  const skeleton = useSkeletonTiming(status === 'loading')
  const rest = bills.slice(1)

  // Nothing beyond the hero's bill: no section.
  if (status === 'ok' && !skeleton.pending && rest.length === 0) return null

  const updated = relativeTime(rankedAt)

  return (
    <section className={styles.moving} aria-labelledby="moving-heading">
      <div className={styles.movingHead}>
        <h2 id="moving-heading" className={styles.movingTitle}>Moving this week</h2>
        {status === 'ok' && !skeleton.pending && (
          <p className={styles.movingMeta}>
            U.S. Congress{updated && <> · Updated <span className={styles.updated}>{updated}</span></>}
          </p>
        )}
      </div>

      {status === 'error' && !skeleton.pending ? (
        <ErrorState
          title="This week’s bills didn’t load"
          body="Try again in a moment."
          onRetry={retry}
          headingLevel={3}
        />
      ) : status === 'loading' || skeleton.pending ? (
        <div className={`${styles.billGrid} ${skeleton.visible ? '' : styles.waiting}`} role="status" aria-label="Loading bills moving this week">
          {[0, 1].map(i => <BrowseBillCardSkeleton key={i} footer={SCORE_SKELETON} />)}
          {/* Holds the profile hint's line so it doesn't push Search down. */}
          {showProfileHint && <div className={styles.profileHintSpace} />}
        </div>
      ) : (
        <>
          <div className={styles.billGrid}>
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
