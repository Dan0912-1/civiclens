import { useState, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { getBookmarks, removeBookmark, getNotificationPrefs, setNotificationPrefs } from '../lib/userProfile'
import { useToast } from '../context/ToastContext'
import { supabase, getSessionSafe } from '../lib/supabase'
import { initPushNotifications } from '../lib/pushNotifications'
import usePullToRefresh from '../hooks/usePullToRefresh'
import BillCard from '../components/BillCard.jsx'
import AuthModal from '../components/AuthModal.jsx'
import Icon from '../components/ui/Icon.jsx'
import styles from './Bookmarks.module.css'
import { stageDisplayLabel, endedCongressStatus } from '../lib/billStage'

function isNativePlatform() {
  try {
    // Dynamic import would be async; check the global instead
    return window.Capacitor?.isNativePlatform?.() ?? false
  } catch {
    return false
  }
}

// Turn status_stage enum values into human-readable labels for the staleness
// banner. Matches the 5-bucket scheme in api/server.js billStatusBucket.
// `versions` ({ textVersion, latestAction }) turns a bare "Passed both
// chambers" into "Senate amendment pending in the House" when the chambers
// passed different versions (HR 2347).
function prettyStage(stage, versions = null) {
  const amended = stageDisplayLabel(stage, versions)
  if (amended) return amended
  const map = {
    introduced: 'Introduced',
    in_committee: 'In Committee',
    floor_vote: 'Floor consideration',
    passed_one: 'Passed one chamber',
    passed_both: 'Passed both chambers',
    enacted: 'Enacted',
    vetoed: 'Vetoed',
    failed: 'Failed',
  }
  const normalized = stage == null ? null : String(stage).toLowerCase()
  return map[normalized] || stage || 'Unknown'
}

// A saved federal bill carries the stage it had when it was saved. Give the
// card today's, so a bill that has since become law isn't shown as one that
// died with its Congress.
function withCurrentStage(bm) {
  const bill = bm.bill_data.bill
  if (bill.isStateBill || !bm.current_status_stage) return bill
  const now = bm.current_stage_versions
  return {
    ...bill,
    statusStage: bm.current_status_stage,
    textVersion: now?.textVersion || null,
    ...(now?.latestAction ? { latestAction: now.latestAction, latestActionDate: now.latestActionDate || '' } : {}),
  }
}

function currentStageLabel(bm) {
  const bill = withCurrentStage(bm)
  const ended = bill.isStateBill ? null : endedCongressStatus({ ...bill, stage: bill.statusStage })
  return ended?.label || prettyStage(bm.current_status_stage, bm.current_stage_versions)
}

export default function Bookmarks() {
  const navigate = useNavigate()
  const { user, loading: authLoading } = useAuth()
  const { showToast } = useToast()
  const [bookmarks, setBookmarks] = useState([])
  const [loading, setLoading] = useState(true)
  const [showAuth, setShowAuth] = useState(false)
  const [emailNotif, setEmailNotif] = useState(false)
  const [pushNotif, setPushNotif] = useState(false)
  const [isNative] = useState(isNativePlatform)

  const refreshBookmarks = useCallback(async () => {
    if (!user) return
    const bm = await getBookmarks(user.id)
    setBookmarks(bm)
  }, [user])

  const { refreshing, pullProgress } = usePullToRefresh(refreshBookmarks)

  useEffect(() => {
    if (authLoading) return
    if (!user) {
      setLoading(false)
      return
    }
    getBookmarks(user.id).then(bm => {
      setBookmarks(bm)
      setLoading(false)
    }).catch(() => setLoading(false))
    // Load notification preferences
    if (supabase) {
      getSessionSafe().then((session) => {
        if (session?.access_token) {
          getNotificationPrefs(session.access_token).then(prefs => {
            setEmailNotif(prefs.email_notifications ?? false)
            setPushNotif(prefs.push_notifications ?? false)
          })
        }
      })
    }
  }, [user, authLoading])

  async function toggleEmailNotif() {
    const next = !emailNotif
    setEmailNotif(next)
    if (supabase) {
      const session = await getSessionSafe()
      const ok = session?.access_token
        ? await setNotificationPrefs(session.access_token, { email_notifications: next })
        : false
      if (!ok) {
        setEmailNotif(!next)
        showToast('Could not save that setting. Please try again.', 'error')
      }
    }
  }

  async function togglePushNotif() {
    const next = !pushNotif
    setPushNotif(next)
    if (supabase) {
      const session = await getSessionSafe()
      const ok = session?.access_token
        ? await setNotificationPrefs(session.access_token, { push_notifications: next })
        : false
      if (!ok) {
        setPushNotif(!next)
        showToast('Could not save that setting. Please try again.', 'error')
      } else if (next && user) {
        // The switch is the opt-in, so it also asks the device for permission
        // and registers it (the banner on the feed is the only other place).
        initPushNotifications(user.id, session.access_token).catch(() => {})
      }
    }
  }

  async function handleRemove(billId) {
    if (!user) return
    const prev = bookmarks
    setBookmarks(b => b.filter(bm => bm.bill_id !== billId))
    const ok = await removeBookmark(user.id, billId)
    if (ok) {
      showToast('Bookmark removed')
    } else {
      setBookmarks(prev) // rollback on failure
      showToast('Could not remove bookmark', 'error')
    }
    // BillCard plays the haptic for this outcome (error only; removing is silent).
    return ok ? 'removed' : 'failed'
  }

  if (authLoading || loading) {
    return (
      <main className={styles.page}>
        <div className={styles.container}>
          <div className={styles.loadingGrid}>
            {[...Array(3)].map((_, i) => (
              <div key={i} className={styles.skeleton} style={{ animationDelay: `${i * 0.1}s` }} />
            ))}
          </div>
        </div>
      </main>
    )
  }

  if (!user) {
    return (
      <main className={styles.page}>
        <div className={styles.container}>
          <div className={styles.empty}>
            <h2>Saved Bills</h2>
            <p>Sign in to save and view your bookmarked bills.</p>
            <button className={styles.ctaBtn} onClick={() => setShowAuth(true)}>
              Sign in
            </button>
          </div>
          <AuthModal isOpen={showAuth} onClose={() => setShowAuth(false)} />
        </div>
      </main>
    )
  }

  return (
    <main className={styles.page}>
      {(pullProgress > 0 || refreshing) && (
        <div className={styles.pullIndicator} style={{ opacity: refreshing ? 1 : pullProgress }}>
          <div className={refreshing ? styles.pullSpinnerActive : styles.pullSpinner}
               style={refreshing ? {} : { transform: `rotate(${pullProgress * 360}deg)` }} />
        </div>
      )}
      <div className={styles.container}>
        <div className={styles.header}>
          <h1 className={styles.heading}>Saved Bills</h1>
          <p className={styles.subhead}>
            {bookmarks.length} bookmarked bill{bookmarks.length !== 1 ? 's' : ''}
          </p>
        </div>

        {/* Notification preferences — hidden when empty since they're meaningless
            without saved bills to watch. Shown once the user has bookmarks. */}
        {bookmarks.length > 0 && isNative && (
          <div className={styles.notifBar}>
            <div>
              <div className={styles.notifLabel}>Push notifications</div>
              <div className={styles.notifDesc}>Get push alerts on your phone when a saved bill changes status</div>
            </div>
            <button
              className={styles.toggle}
              data-on={pushNotif}
              onClick={togglePushNotif}
              aria-label={pushNotif ? 'Disable push notifications' : 'Enable push notifications'}
            >
              <div className={styles.toggleKnob} />
            </button>
          </div>
        )}
        {bookmarks.length > 0 && (
          <div className={styles.notifBar}>
            <div>
              <div className={styles.notifLabel}>Email notifications</div>
              <div className={styles.notifDesc}>Get emailed when a saved bill changes status in Congress or your state legislature</div>
            </div>
            <button
              className={styles.toggle}
              data-on={emailNotif}
              onClick={toggleEmailNotif}
              aria-label={emailNotif ? 'Disable email notifications' : 'Enable email notifications'}
            >
              <div className={styles.toggleKnob} />
            </button>
          </div>
        )}

        {bookmarks.length === 0 ? (
          <div className={styles.empty}>
            <div className={styles.emptyIcon} aria-hidden="true">
              <Icon name="bookmark" size={28} />
            </div>
            <h2 className={styles.emptyTitle}>No saved bills yet</h2>
            <p className={styles.emptyBody}>
              Bookmark bills from your legislation feed to track them here. We'll let you know when their status changes.
            </p>
            <button className={styles.ctaBtn} onClick={() => navigate('/results')}>
              Browse legislation
            </button>
          </div>
        ) : (
          <div className={styles.grid}>
            {bookmarks.map(bm => (
              <div key={bm.bill_id}>
                {bm.is_stale && (
                  <div
                    role="status"
                    style={{
                      background: 'var(--warning-2)',
                      border: '1px solid var(--warning-9)',
                      borderRadius: 'var(--radius-card) var(--radius-card) 0 0',
                      padding: 'var(--space-2) var(--space-4)',
                      marginBottom: '-1px',
                      fontSize: 'var(--text-sm)',
                      color: 'var(--navy)',
                    }}
                  >
                    <Icon name="alert" size={16} className={styles.statusWarnIcon} />
                    Status changed from <strong>{prettyStage(bm.saved_status_stage)}</strong> to{' '}
                    <strong>{currentStageLabel(bm)}</strong> since you saved this. The
                    analysis below reflects the earlier status. Open the bill for the latest take.
                  </div>
                )}
                <BillCard
                  bill={withCurrentStage(bm)}
                  stageMayBeOld={!bm.current_status_stage}
                  analysis={bm.bill_data.analysis}
                  isBookmarked={true}
                  onToggleBookmark={() => handleRemove(bm.bill_id)}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </main>
  )
}
