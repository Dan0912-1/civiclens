import { useState, useRef, memo } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import SharePostModal from './SharePostModal'
import { makeBillId } from '../lib/billId'
import { stateNameFor } from '../lib/usStates'
import { billHref, isRepFinderUrl, dropLinks } from '../lib/billUrl'
import RepsPanel from './RepsPanel'
import { stageToDot, stageLabels, outcomeLabels, endedCongressStatus } from '../lib/billStage'
import { haptic } from '../lib/haptics'
import { nameBillTitle } from '../lib/viewTransition'
import { splitActionText } from '../lib/actionLinks'
import { relevanceTone } from '../lib/relevance'
import { describeLatestAction } from '../lib/actionDate'
import BillDate from './BillDate'
import { Button, Icon, Skeleton } from './ui'
import styles from './BillCard.module.css'
import { formatBillNumber } from '../lib/pageMeta'
import { ordinal } from '../lib/ordinal'

const TAG_COLORS = {
  Education:    'blue',
  Healthcare:   'green',
  Economy:      'purple',
  Environment:  'teal',
  Technology:   'red',
  Housing:      'orange',
  'Civil Rights':'violet',
  Immigration:  'amber',
  Community:    'slate',
  Other:        'gray',
}

function RelevanceMeter({ score }) {
  const pct = Math.round((score / 10) * 100)
  const tone = relevanceTone(score)
  return (
    <div className={styles.relevance}>
      <div className={styles.relevanceBar}>
        <div
          className={styles.relevanceFill}
          style={{ width: `${pct}%`, background: tone.fill }}
        />
      </div>
      <span className={styles.relevanceLabel} style={{ color: tone.text }}>
        {tone.label}
      </span>
    </div>
  )
}

// Production web origin used when the app runs inside Capacitor (whose own
// origin is capacitor://localhost, not a shareable URL). Falls back to the
// current origin on web.
const WEB_ORIGIN = 'https://capitolkey.org'
// The app's own origin is capacitor://localhost on iPhone and https://localhost
// on Android; neither is a link anyone else can open.
const isNativeApp = () =>
  Boolean(window.Capacitor?.isNativePlatform?.()) || window.location.origin.startsWith('capacitor://')

// Resolves true only when the link was actually copied to the clipboard (no
// Web Share API), so the caller can confirm the copy with a success haptic.
// The share sheet gives its own feedback.
function shareBill(bill, analysis) {
  const text = `${bill.title}: ${analysis?.headline || ''}`
  // Always use the production web URL so shared links work for recipients.
  // billHref emits the clean /states/... canonical for state bills, /bill/... for federal.
  const origin = isNativeApp() ? WEB_ORIGIN : window.location.origin
  const url = `${origin}${billHref(bill, { canonical: true })}`
  if (navigator.share) {
    navigator.share({ title: bill.title, text, url }).catch(() => {})
    return Promise.resolve(false)
  }
  try {
    const copied = navigator.clipboard?.writeText(`${text}\n${url}`)
    return copied ? copied.then(() => true, () => false) : Promise.resolve(false)
  } catch {
    return Promise.resolve(false)
  }
}


// Memoized — parents pass stable callback references so cards don't
// re-render on every personalization-wave state update. Callbacks receive
// (billId, bill, analysis) / (bill) so parents don't need per-card closures.
export default memo(function BillCard({ bill, analysis, isBookmarked = false, onToggleBookmark, onTrackInteraction, personalizationFailed = false, onPersonalize, personalizing = false, stageMayBeOld = false }) {
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [repsOpen, setRepsOpen] = useState(false)
  const [swipeOffset, setSwipeOffset] = useState(0)
  const swipeStart = useRef(null)
  const location = useLocation()
  const { user } = useAuth()
  const billId = makeBillId(bill)
  const tagColor = TAG_COLORS[analysis?.topic_tag] || 'gray'
  const isLoading = !analysis
  // Feed rows carry bills.text_version, so a bill passed in different
  // versions reads "Passed both, versions differ" (src/lib/billStage.js).
  const versions = bill.textVersion
    ? { textVersion: bill.textVersion, latestAction: bill.latestAction?.text ?? bill.latestAction }
    : null
  // A federal bill whose Congress ended without it becoming law. Not claimed
  // from a saved copy of the stage (`stageMayBeOld`): it may be law by now.
  const ended = bill.isStateBill || stageMayBeOld ? null : endedCongressStatus({
    congress: bill.congress,
    type: bill.type,
    stage: bill.statusStage,
    textVersion: bill.textVersion,
    latestAction: bill.latestAction?.text ?? bill.latestAction,
  })
  const outcomes = ended?.outcomes || outcomeLabels(bill.statusStage, versions)
  const contactLabel = bill.isStateBill
    ? 'Contact state legislators'
    : String(bill.type || '').toLowerCase().startsWith('s')
      ? 'Contact senators'
      : 'Contact representative'

  // Swipe-to-bookmark: swipe left to toggle bookmark
  function onTouchStart(e) {
    if (!user || !onToggleBookmark || !analysis) return
    swipeStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
  }

  function onTouchMove(e) {
    if (!swipeStart.current) return
    const dx = e.touches[0].clientX - swipeStart.current.x
    const dy = e.touches[0].clientY - swipeStart.current.y
    // Only track horizontal swipes (ignore vertical scroll)
    if (Math.abs(dy) > Math.abs(dx)) { swipeStart.current = null; setSwipeOffset(0); return }
    if (dx < 0) setSwipeOffset(Math.max(dx, -80))
  }

  function onTouchEnd() {
    if (swipeOffset < -50 && onToggleBookmark) {
      // The commit itself gets Medium; only a failed save adds a second one.
      haptic.medium()
      if (!isBookmarked && onTrackInteraction) {
        onTrackInteraction({ billId, actionType: 'bookmark', topicTag: analysis?.topic_tag })
      }
      Promise.resolve(onToggleBookmark(billId, bill, analysis))
        .then(result => { if (result === 'failed') haptic.error() })
        .catch(() => {})
    }
    setSwipeOffset(0)
    swipeStart.current = null
  }

  // Real links (crawlable, open in a new tab, copyable). billHref gives the
  // clean /states/... URL for state bills and /bill/...?legiscan_id= for
  // federal ones; the router state carries what's already loaded so an
  // in-app click doesn't refetch it. `#ask` lands on Ask CapitolKey.
  const detailHref = billHref(bill)
  const detailState = { bill, analysis, returnTo: `${location.pathname}${location.search}` }

  // The title morphs into the bill page's heading on the route crossfade.
  // A modified click opens a new tab, so there is no transition to name.
  function onTitleClick(e) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    nameBillTitle(e.currentTarget.closest('h3'))
  }

  return (
    <div
      className={`${styles.card} ${styles[`tag_${tagColor}`]}`}
      style={swipeOffset ? { transform: `translateX(${swipeOffset}px)` } : undefined}
      onTouchStart={onTouchStart}
      onTouchMove={onTouchMove}
      onTouchEnd={onTouchEnd}
    >
      {/* Swipe-to-bookmark hint (shows behind card when swiping) */}
      {swipeOffset < -10 && (
        <div className={styles.swipeHint}>
          {isBookmarked ? 'Unbookmark' : 'Bookmark'}
        </div>
      )}

      {/* Top accent line via tag color */}
      <div className={styles.accentLine} />

      {/* Header */}
      <div className={styles.cardHeader}>
        <div className={styles.headerLeft}>
          {analysis?.topic_tag && (
            <span className={`${styles.tag} ${styles[`tag_${tagColor}`]}`}>
              {analysis.topic_tag}
            </span>
          )}
          {bill.recommendReason && (
            <span className={styles.recommendReason}>{bill.recommendReason}</span>
          )}
          <span className={styles.billNum}>
            {formatBillNumber(bill.type, bill.number)}{bill.isStateBill ? ` · ${stateNameFor(bill.state) || bill.state} legislature` : ` · ${ordinal(bill.congress)} Congress`}
          </span>
        </div>
        {(bill.originChamber || !bill.isStateBill) && (
          <span className={styles.chamber}>
            {bill.originChamber || 'Congress'}
          </span>
        )}
      </div>

      {/* Mini progress dots. Uses the canonical statusStage string; see
          src/lib/billStage.js. Terminal states (vetoed/failed) show on dot 5
          with their own label so we never mislabel a vetoed bill "Signed". */}
      {stageToDot(bill.statusStage) > 0 && (() => {
        const n = stageToDot(bill.statusStage)
        const labels = stageLabels(bill.statusStage, bill.originChamber || bill.type, versions)
        const label = ended?.label || labels[n - 1]
        return (
          <div className={styles.miniProgress} title={label}>
            {[1,2,3,4,5].map(s => (
              <div key={s} className={`${styles.miniDot} ${n >= s ? styles.miniDotReached : ''} ${n === s ? styles.miniDotCurrent : ''}`} />
            ))}
            <span className={`${styles.miniStageLabel} ${ended ? styles.miniStageLabelLong : ''}`}>{label}</span>
          </div>
        )
      })()}

      {/* Title — clickable to detail page */}
      <h3 className={styles.title}>
        <Link className={styles.titleLink} to={detailHref} state={detailState} onClick={onTitleClick}>
          {bill.title}
        </Link>
      </h3>

      {/* Latest action. A future date is an effective date or a scheduled
          event, so it isn't labeled as the last thing that happened. */}
      {(() => {
        const action = describeLatestAction(bill.latestAction, bill.latestActionDate)
        return (
          <p className={styles.action}>
            <span className={styles.actionLabel}>{action.label}:</span>{' '}
            {action.text}
            {action.date && (
              <span className={styles.actionDate}> · <BillDate value={action.date} /></span>
            )}
          </p>
        )
      })()}

      {/* Analysis — on-demand personalize button (search page) */}
      {isLoading && !personalizationFailed && onPersonalize && !personalizing && (
        // Secondary: a results grid shows one per card, so it can't be the
        // page's primary action.
        <Button variant="secondary" className={styles.personalizeBtn} onClick={() => onPersonalize(bill)}>
          Personalize this bill
        </Button>
      )}

      {/* Analysis — personalizing in progress */}
      {isLoading && !personalizationFailed && personalizing && (
        <div className={styles.analyzing}>
          <span>Personalizing for you…</span>
          <Skeleton lines={3} className={styles.analyzeLines} />
        </div>
      )}

      {/* Analysis — auto-personalizing (Results page only: no onPersonalize prop) */}
      {isLoading && !personalizationFailed && !onPersonalize && (
        <div className={styles.analyzing}>
          <span>Personalizing for you…</span>
          <Skeleton lines={3} className={styles.analyzeLines} />
        </div>
      )}

      {/* Analysis — failed */}
      {isLoading && personalizationFailed && (
        <div className={styles.analyzeFailed}>
          <span>Personalization unavailable</span>
          {onPersonalize ? (
            <button className={styles.retryBtn} onClick={() => onPersonalize(bill)}>
              Try again
            </button>
          ) : (
            <p className={styles.failedSubtext}>You can still read the full bill details.</p>
          )}
        </div>
      )}

      {/* Analysis — loaded */}
      {analysis && (
        <>
          <div className={styles.headline}>
            {analysis.headline}
          </div>

          <RelevanceMeter score={analysis.relevance} />

          <p className={styles.summary}>{analysis.summary}</p>

          {/* Expandable detail */}
          {expanded && (
            <div className={styles.detail}>
              <div className={styles.scenario}>
                <div className={styles.scenarioLabel}>{outcomes.passes}</div>
                <p>{analysis.if_it_passes}</p>
              </div>
              <div className={styles.scenario}>
                <div className={styles.scenarioLabel}><Icon name="pause" size={14} className={styles.scenarioIcon} />{outcomes.fails}</div>
                <p>{analysis.if_it_fails}</p>
              </div>

              {analysis.civic_actions?.length > 0 && (
                <div className={styles.actions}>
                  <div className={styles.actionsHeading}>Take action</div>
                  {analysis.civic_actions.map((a, i) => {
                    // Same as the detail page: a generic rep-finder link is
                    // answered by our own panel, which knows the student's
                    // state and can name the member from a ZIP.
                    const parts = splitActionText(a.how)
                    const hasFinder = parts.some(p => p.href && isRepFinderUrl(p.href))
                    const shown = hasFinder
                      ? dropLinks(parts, isRepFinderUrl)
                      : dropLinks(parts, () => false)
                    return (
                    <div key={i} className={styles.actionItem}>
                      <div className={styles.actionTitle}>{a.action}</div>
                      <p className={styles.actionHow}>{
                        shown.map((part, j) =>
                          part.href
                            ? <span key={j}><a
                                href={part.href}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={e => e.stopPropagation()}
                                style={{ color: 'var(--brass-11)', textDecoration: 'underline' }}
                              >{part.text}</a>{part.trailing}</span>
                            : part.text
                        )
                      }</p>
                      {hasFinder && (
                        <button
                          className={styles.actionRepBtn}
                          onClick={e => { e.stopPropagation(); setRepsOpen(true) }}
                        >
                          Find and contact your lawmakers →
                        </button>
                      )}
                      {a.time && <span className={styles.actionTime}><Icon name="clock" size={14} className={styles.actionTimeIcon} />{a.time}</span>}
                    </div>
                    )
                  })}
                </div>
              )}

              {/* The footer row is already full on a phone, so the way into
                  Ask CapitolKey from the feed lives in the expanded view. */}
              <Link
                className={styles.askLink}
                to={`${detailHref}#ask`}
                state={detailState}
                onClick={e => e.stopPropagation()}
              >
                <span className={styles.askLinkIcon} aria-hidden="true">?</span>
                <span>Have a question about this bill? <strong>Ask CapitolKey →</strong></span>
              </Link>
            </div>
          )}

          <div className={styles.cardFooter}>
            <button
              className={styles.expandBtn}
              onClick={() => {
                const next = !expanded
                setExpanded(next)
                if (next && onTrackInteraction) {
                  onTrackInteraction({ billId, actionType: 'expand_card', topicTag: analysis?.topic_tag })
                }
              }}
            >
              {expanded ? 'Show less \u2191' : 'See full impact \u2193'}
            </button>
            <div className={styles.footerActions}>
              {user && onToggleBookmark && (
                <button
                  className={`${styles.iconBtn} ${isBookmarked ? styles.bookmarkActive : ''}`}
                  onClick={e => {
                    e.stopPropagation()
                    if (!isBookmarked && onTrackInteraction) {
                      onTrackInteraction({ billId, actionType: 'bookmark', topicTag: analysis?.topic_tag })
                    }
                    // Haptic on the outcome, not the tap: success once the
                    // save lands, error if it doesn't. Removing is silent.
                    Promise.resolve(onToggleBookmark(billId, bill, analysis))
                      .then(result => {
                        if (result === 'added') haptic.success()
                        else if (result === 'failed') haptic.error()
                      })
                      .catch(() => {})
                  }}
                  aria-label="Bookmark this bill"
                  aria-pressed={isBookmarked}
                >
                  <Icon name={isBookmarked ? 'bookmarkFilled' : 'bookmark'} size={20} />
                </button>
              )}
              <button
                className={styles.iconBtn}
                onClick={e => {
                  e.stopPropagation()
                  // With an analysis loaded we open the advocacy-post composer
                  // so the user shares THEIR take, not just a link. Without an
                  // analysis there's nothing to advocate about yet, so fall
                  // back to the plain link share.
                  if (analysis) {
                    setShareOpen(true)
                  } else {
                    shareBill(bill, analysis).then(copied => { if (copied) haptic.success() })
                    setCopied(true)
                    setTimeout(() => setCopied(false), 2000)
                  }
                  if (onTrackInteraction) {
                    onTrackInteraction({ billId, actionType: 'share', topicTag: analysis?.topic_tag })
                  }
                }}
                aria-label="Share bill"
              >
                <Icon name={copied ? 'check' : 'share'} size={20} />
              </button>
              <button
                className={styles.contactRepBtn}
                onClick={e => {
                  e.stopPropagation()
                  // Opens in-app rather than punting to a third-party
                  // directory: the panel knows which chamber decides this bill
                  // and names the members when a state code is enough to.
                  setRepsOpen(true)
                  if (onTrackInteraction) {
                    onTrackInteraction({ billId, actionType: 'contact_rep', topicTag: analysis?.topic_tag })
                  }
                }}
              >
                <span className={styles.contactRepLabel}>{contactLabel}</span>
              </button>
            </div>
          </div>
        </>
      )}

      {repsOpen && (
        <RepsPanel bill={bill} onClose={() => setRepsOpen(false)} />
      )}

      <SharePostModal
        isOpen={shareOpen}
        onClose={() => setShareOpen(false)}
        bill={bill}
        analysis={analysis}
      />
    </div>
  )
})
