import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { getApiBase } from '../lib/api'
import { billHref } from '../lib/billUrl'
import { Card, Skeleton, Tag } from './ui'
import styles from './FeaturedBills.module.css'

/**
 * "Moving this week" homepage section.
 *
 * Data source: GET /api/featured — refreshed hourly by a background job on the
 * backend that pulls recently-updated bills from Congress.gov (isolated from
 * the main feed's LegiScan quota).
 *
 * Relevance scoring has three tiers:
 *   1. No profile at all          → generic "Civic Impact" score from backend
 *   2. Anonymous + sessionStorage → would use personalize endpoint (TODO)
 *   3. Logged in                  → would use cached personalization (TODO)
 *
 * For now we show the backend's `civic_score` for everyone and a profile CTA
 * on anonymous cards. Personalized scoring can be layered in later without
 * changing the UI.
 */

const TOPIC_COLORS = {
  Education:      'var(--tag-education)',
  Healthcare:     'var(--tag-healthcare)',
  Environment:    'var(--tag-environment)',
  Economy:        'var(--tag-economy)',
  Housing:        'var(--tag-housing)',
  'Civil Rights': 'var(--tag-civil_rights)',
  Immigration:    'var(--tag-immigration)',
  Other:          'var(--tag-other)',
}

// Status kinds from /api/featured → Tag tones (same colors as before).
const STATUS_TONES = { active: 'error', committee: 'warning', passed: 'success' }

function StatusBadge({ label, kind }) {
  return <Tag tone={STATUS_TONES[kind] || 'neutral'} dot>{label}</Tag>
}

function TopicPill({ topic }) {
  return <Tag tone="navy" style={{ color: TOPIC_COLORS[topic] || TOPIC_COLORS.Other }}>{topic}</Tag>
}

function RelevanceBar({ score, isPersonalized }) {
  const pct = Math.max(0, Math.min(100, (score / 10) * 100))
  return (
    <div className={styles.relevanceWrap}>
      <span className={styles.relevanceLabel}>
        {isPersonalized ? 'Your match' : 'Civic impact'}
      </span>
      <div className={styles.relevanceBarWrap}>
        <div className={styles.relevanceBar}>
          <div className={styles.relevanceFill} style={{ width: `${pct}%` }} />
        </div>
        <span className={styles.relevanceScore}>{score}/10</span>
      </div>
    </div>
  )
}

function hasAnonymousProfile() {
  try {
    const raw = sessionStorage.getItem('civicProfile')
    return Boolean(raw && JSON.parse(raw)?.interests?.length)
  } catch {
    return false
  }
}

function relativeTime(iso) {
  if (!iso) return 'just now'
  const then = new Date(iso).getTime()
  const diff = Date.now() - then
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs} hr${hrs === 1 ? '' : 's'} ago`
  const days = Math.floor(hrs / 24)
  return `${days} day${days === 1 ? '' : 's'} ago`
}

export default function FeaturedBills() {
  const { user } = useAuth()
  const [bills, setBills] = useState([])
  const [rankedAt, setRankedAt] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)

  const isPersonalized = Boolean(user) || hasAnonymousProfile()

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const resp = await fetch(`${getApiBase()}/api/featured`)
        if (!resp.ok) throw new Error('fetch failed')
        const data = await resp.json()
        if (cancelled) return
        setBills(data.bills || [])
        setRankedAt(data.rankedAt || null)
      } catch {
        if (!cancelled) setError(true)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [])

  // Don't pass a skip flag in the link state. This used to send
  // `skipPersonalization` so profile-less visitors got the profile CTA
  // instead of a spinner, but the flag applied to everyone — students with a
  // saved profile clicked a featured bill and were told to build the profile
  // they already had. BillDetail makes that call itself, and it knows whether
  // a profile exists.

  // Don't render the section at all if the backend has nothing to show
  if (!loading && !error && bills.length === 0) return null

  return (
    <section className={styles.moving} aria-labelledby="moving-heading">
      <div className={styles.movingHead}>
        <h2 id="moving-heading" className={styles.movingTitle}>
          Moving <em>this week</em>
        </h2>
        <div className={styles.movingMeta}>
          <span className={styles.pulse} />
          {loading
            ? 'Loading from Congress.gov…'
            : error
            ? 'Congress.gov unavailable'
            : `Updated ${relativeTime(rankedAt)} · Congress.gov`}
        </div>
      </div>

      {loading ? (
        <div className={styles.billGrid}>
          {[0, 1, 2].map(i => (
            <Card key={i} variant="ruled" padding="md" className={styles.billCard} aria-hidden="true">
              <Skeleton width="40%" />
              <Skeleton width="80%" height="var(--leading-base)" />
              <Skeleton lines={2} />
            </Card>
          ))}
        </div>
      ) : (
        <div className={styles.billGrid}>
          {bills.map(row => {
            const bill = row.bill_data || {}
            const score = row.civic_score ?? 7
            return (
              // The title is the card's link; its ::after stretches over the
              // whole card so the card stays clickable, while crawlers and
              // "open in new tab" get a real href.
              <Card as="article" key={row.slot} variant="ruled" padding="md" interactive className={styles.billCard}>
                <div className={styles.billCardTop}>
                  <StatusBadge label={row.status_label} kind={row.status_kind} />
                  {row.topic_tag && <TopicPill topic={row.topic_tag} />}
                </div>
                <div className={styles.billId}>
                  {bill.type?.toUpperCase()} {bill.number} · {bill.congress}th Congress
                </div>
                {/* The 3-line clamp sits on a span inside the link, not on the
                    h3 around it: a clamped (overflow: hidden) ancestor
                    scrolled when the link took focus and cut the title. */}
                <h3 className={styles.billTitle}>
                  {bill.type && bill.number ? (
                    <Link className={styles.billLink} to={billHref(bill)} state={{ bill }}>
                      <span className={styles.billTitleText}>{bill.title}</span>
                    </Link>
                  ) : <span className={styles.billTitleText}>{bill.title}</span>}
                </h3>
                <div className={styles.impactLine}>
                  <span className={styles.ifPasses}>Latest action</span>
                  <span className={styles.actionText}>
                    {bill.latestAction}
                    {bill.latestActionDate && (
                      <span className={styles.actionDate}> · {bill.latestActionDate}</span>
                    )}
                  </span>
                </div>
                <div className={styles.billFooter}>
                  <RelevanceBar score={score} isPersonalized={isPersonalized} />
                  <span className={styles.readMore} aria-hidden="true">Read →</span>
                </div>
                {!isPersonalized && (
                  <Link className={styles.profileHint} to="/profile">
                    Build a profile for your personal match →
                  </Link>
                )}
              </Card>
            )
          })}
        </div>
      )}
    </section>
  )
}
