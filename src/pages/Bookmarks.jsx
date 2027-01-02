import { useState, useEffect, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { getBookmarks, removeBookmark, getNotificationPrefs, setNotificationPrefs } from '../lib/userProfile'
import { useToast } from '../context/ToastContext'
import { supabase, getSessionSafe } from '../lib/supabase'
import { initPushNotifications, lastRegistrationOutcome, pushPermissionState } from '../lib/pushNotifications'
import usePullToRefresh from '../hooks/usePullToRefresh'
import { haptic } from '../lib/haptics'
import BillCard from '../components/BillCard.jsx'
import AuthModal from '../components/AuthModal.jsx'
import Icon from '../components/ui/Icon.jsx'
import styles from './Bookmarks.module.css'
import { stageDisplayLabel, endedCongressStatus } from '../lib/billStage'

// "iPhone", "iPad" or "phone", for messages that send someone to Settings.
function deviceName() {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (/iPad/.test(ua)) return 'iPad'
  if (/iPhone/.test(ua)) return 'iPhone'
  return 'phone'
}
const pushBlockedNote = () =>
  `Notifications are turned off for CapitolKey on this ${deviceName()}. Open Settings, then Notifications, then CapitolKey, allow them, and switch this on again.`
const PUSH_FAILED_NOTE =
  'This device could not be registered for notifications. Check your connection and try again.'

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

// A saved bill carries the stage it had when it was saved. Give the card
// today's, so its dots, outcome labels and latest action match the banner (and
// a federal law isn't shown as a bill that died with its Congress).
function withCurrentStage(bm) {
  const bill = bm.bill_data.bill
  if (!bm.current_status_stage) return bill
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
  const [loadFailed, setLoadFailed] = useState(false)
  const [showAuth, setShowAuth] = useState(false)
  // null = not known (still loading, or the read failed)
  const [emailNotif, setEmailNotif] = useState(null)
  const [pushNotif, setPushNotif] = useState(null)
  const [prefsFailed, setPrefsFailed] = useState(false)
  // The push switch is locked while a change is being made. Turning it on can
  // take several seconds (permission prompt, device registration), and a tap
  // in that time used to show Off and then be saved as On when the
  // registration finished. The ref stops a second tap before the re-render.
  const [pushBusy, setPushBusy] = useState(false)
  const pushBusyRef = useRef(false)
  // Why the push switch went back to off (blocked on the device, or the
  // device could not be registered).
  const [pushNote, setPushNote] = useState('')
  const [isNative] = useState(isNativePlatform)

  // On a failed read, keep whatever list is already showing.
  const refreshBookmarks = useCallback(async () => {
    if (!user) return
    const bm = await getBookmarks(user.id)
    setLoadFailed(!bm)
    if (bm) setBookmarks(bm)
  }, [user])

  const { refreshing, pullProgress } = usePullToRefresh(refreshBookmarks)

  const loadPrefs = useCallback(async () => {
    setPrefsFailed(false)
    const session = supabase ? await getSessionSafe() : null
    const prefs = session?.access_token ? await getNotificationPrefs(session.access_token) : null
    setEmailNotif(prefs ? prefs.email_notifications === true : null)
    setPrefsFailed(!prefs)
    if (!prefs) return setPushNotif(null)
    // The push switch is about this device: it reads On only when the
    // account has push on, this device allows notifications and its last
    // registration did not fail. The saved preference is left alone.
    const wantsPush = prefs.push_notifications === true
    const permission = wantsPush ? await pushPermissionState() : 'unavailable'
    const blocked = wantsPush && permission === 'denied'
    const failed = wantsPush && !blocked && lastRegistrationOutcome() === 'failed'
    setPushNotif(wantsPush && !failed && (permission === 'granted' || permission === 'unavailable'))
    setPushNote(blocked ? pushBlockedNote() : failed ? PUSH_FAILED_NOTE : '')
  }, [])

  useEffect(() => {
    if (authLoading) return
    if (!user) {
      // Don't leave one account's list for the next one to see.
      setBookmarks([])
      setLoadFailed(false)
      setLoading(false)
      return
    }
    refreshBookmarks().finally(() => setLoading(false))
    loadPrefs()
  }, [user, authLoading, loadPrefs, refreshBookmarks])

  async function toggleEmailNotif() {
    const next = !emailNotif
    haptic.selection()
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
    if (pushBusyRef.current) return
    pushBusyRef.current = true
    haptic.selection()
    setPushBusy(true)
    try {
      await changePushNotif(!pushNotif)
    } finally {
      pushBusyRef.current = false
      setPushBusy(false)
    }
  }

  async function changePushNotif(next) {
    setPushNotif(next)
    setPushNote('')
    if (supabase) {
      const session = await getSessionSafe()
      if (next && user && session?.access_token) {
        // The switch is the opt-in, so turning it on first asks the device
        // for permission and registers it. If that doesn't work the switch
        // goes back to off and says why: it must never read On while no
        // notification can arrive.
        const result = await initPushNotifications(user.id, session.access_token).catch(() => 'failed')
        if (result === 'blocked' || result === 'failed') {
          setPushNotif(false)
          setPushNote(result === 'blocked'
            ? pushBlockedNote()
            : PUSH_FAILED_NOTE)
          return
        }
      }
      const ok = session?.access_token
        ? await setNotificationPrefs(session.access_token, { push_notifications: next })
        : false
      if (!ok) {
        setPushNotif(!next)
        showToast('Could not save that setting. Please try again.', 'error')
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

  function renderSwitch(value, onClick, name, busy = false) {
    if (value === null) {
      return prefsFailed ? (
        <div className={styles.notifStatus} role="status">
          Couldn't load this setting.{' '}
          <button className={styles.retryBtn} onClick={loadPrefs}>Try again</button>
        </div>
      ) : (
        <div className={styles.notifStatus}>Loading…</div>
      )
    }
    return (
      <button
        className={styles.toggle}
        data-on={value}
        onClick={onClick}
        disabled={busy}
        aria-busy={busy}
        role="switch"
        aria-checked={value}
        aria-label={`${name === 'push' ? 'Push' : 'Email'} notifications`}
      >
        <div className={styles.toggleKnob} />
      </button>
    )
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

  const noList = loadFailed && bookmarks.length === 0
  // The switches stay reachable when the list can't load, so nobody is stuck on.
  const showSwitches = bookmarks.length > 0 || loadFailed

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
          {!noList && (
            <p className={styles.subhead}>
              {bookmarks.length} bookmarked bill{bookmarks.length !== 1 ? 's' : ''}
            </p>
          )}
        </div>

        {/* Notification preferences — hidden when empty since they're meaningless
            without saved bills to watch. Shown once the user has bookmarks. */}
        {showSwitches && isNative && (
          <div className={styles.notifBar}>
            <div>
              <div className={styles.notifLabel}>Push notifications</div>
              <div className={styles.notifDesc}>Get push alerts on your phone when a saved bill changes status</div>
              {pushNote && <div className={styles.notifNote} role="alert">{pushNote}</div>}
            </div>
            {renderSwitch(pushNotif, togglePushNotif, 'push', pushBusy)}
          </div>
        )}
        {showSwitches && (
          <div className={styles.notifBar}>
            <div>
              <div className={styles.notifLabel}>Email notifications</div>
              <div className={styles.notifDesc}>Get emailed when a saved bill changes status in Congress or your state legislature</div>
            </div>
            {renderSwitch(emailNotif, toggleEmailNotif, 'email')}
          </div>
        )}

        {loadFailed && bookmarks.length > 0 && (
          <div className={styles.notifBar} role="alert">
            <div className={styles.notifDesc}>Couldn't load your saved bills. This list may be out of date.</div>
            <button className={styles.retryBtn} onClick={refreshBookmarks}>Try again</button>
          </div>
        )}

        {noList ? (
          <div className={styles.empty} role="alert">
            <h2 className={styles.emptyTitle}>Couldn't load your saved bills</h2>
            <p className={styles.emptyBody}>Check your connection and try again.</p>
            <button className={styles.ctaBtn} onClick={refreshBookmarks}>
              Try again
            </button>
          </div>
        ) : bookmarks.length === 0 ? (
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
