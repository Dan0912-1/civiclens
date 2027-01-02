import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { getSessionSafe } from '../lib/supabase'
import { getApiBase } from '../lib/api'
import { haptic, hapticsEnabled, setHapticsEnabled, isNativePlatform } from '../lib/haptics'
import styles from './Settings.module.css'

const API_BASE = getApiBase()

// Safari 17.4+ draws <input type="checkbox" switch> as a system switch, and
// from iOS 18 the system plays its own haptic on a real tap (iOS controls that
// one, so it plays even with this toggle off). Where the attribute isn't
// supported we draw the switch in CSS. No JS haptic either way.
const NATIVE_SWITCH = typeof HTMLInputElement !== 'undefined' && 'switch' in HTMLInputElement.prototype

// Per-device setting, so it lives outside the account sections and shows to
// signed-out students too. Only on the native app: the web has no haptics.
function DeviceSettings() {
  const [native, setNative] = useState(false)
  const [on, setOn] = useState(hapticsEnabled)

  useEffect(() => {
    let cancelled = false
    isNativePlatform().then(n => { if (!cancelled) setNative(n) })
    return () => { cancelled = true }
  }, [])

  if (!native) return null

  return (
    <div className={styles.section}>
      <h2>This device</h2>
      <label className={styles.toggleRow}>
        <span className={styles.toggleText}>
          <span id="haptics-label" className={styles.toggleLabel}>Haptics</span>
          <span id="haptics-hint" className={styles.toggleHint}>
            A tap you can feel when you save a bill, copy a link, switch tabs, or when something fails.
          </span>
        </span>
        {/* No JS haptic on the switch itself (see NATIVE_SWITCH above). */}
        <input
          type="checkbox"
          switch=""
          role="switch"
          aria-labelledby="haptics-label"
          aria-describedby="haptics-hint"
          className={NATIVE_SWITCH ? styles.switch : `${styles.switch} ${styles.switchDrawn}`}
          checked={on}
          onChange={e => {
            setHapticsEnabled(e.target.checked)
            setOn(e.target.checked)
          }}
        />
      </label>
    </div>
  )
}

export default function Settings() {
  const navigate = useNavigate()
  const { user, loading, signOut } = useAuth()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')

  if (loading) {
    return (
      <main className={styles.page}>
        <div className={styles.container}>
          <div className={styles.loading}>
            <div className={styles.spinner} />
          </div>
        </div>
      </main>
    )
  }

  if (!user) {
    return (
      <main className={styles.page}>
        <div className={styles.container}>
          <button className={styles.backBtn} onClick={() => navigate(-1)}>
            ← Back
          </button>
          <h1>Settings</h1>
          <p className={`${styles.muted} ${styles.signedOutNote}`}>Sign in to manage your account settings.</p>
          <DeviceSettings />
        </div>
      </main>
    )
  }

  async function handleDeleteAccount() {
    setDeleting(true)
    setError('')
    try {
      // getSessionSafe bypasses Supabase's orphaned LocalLock (see
      // src/lib/supabase.js) so the button can't silently hang.
      const session = await getSessionSafe()
      if (!session?.access_token) {
        setError('Please sign in again to delete your account.')
        setDeleting(false)
        return
      }

      // Bound the request so a stalled backend can't leave the button on
      // "Deleting..." forever. 15s covers the worst realistic cascade-
      // delete path (Supabase admin API + related-table cleanup) with
      // margin.
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 15000)
      let resp
      try {
        resp = await fetch(`${API_BASE}/api/account`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${session.access_token}` },
          signal: controller.signal,
        })
      } finally {
        clearTimeout(timeoutId)
      }

      if (resp.ok) {
        // signOut() now clears user state synchronously before its async
        // teardown — no need to fire-and-forget or await completion.
        signOut()
        navigate('/')
      } else {
        const data = await resp.json().catch(() => ({}))
        console.error('[delete-account] server error:', resp.status, data)
        haptic.error()
        setError(data.error || `Failed to delete account (${resp.status}). Please try again.`)
        setDeleting(false)
      }
    } catch (err) {
      console.error('[delete-account] error:', err)
      haptic.error()
      if (err?.name === 'AbortError') {
        setError('The request timed out. Please try again.')
      } else {
        setError('Network error. Please check your connection and try again.')
      }
      setDeleting(false)
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <button className={styles.backBtn} onClick={() => navigate(-1)}>
          ← Back
        </button>

        <h1>Settings</h1>

        <div className={styles.section}>
          <h2>Account</h2>
          <div className={styles.infoRow}>
            <span className={styles.label}>Email</span>
            <span className={styles.value}>{user.email}</span>
          </div>
        </div>

        <div className={styles.section}>
          <h2>Your profile</h2>
          <p className={styles.muted}>
            Update your state, age, interests, and situation — the answers behind your personalized bills.
          </p>
          <button className={styles.linkBtn} onClick={() => navigate('/profile')}>
            Edit my profile →
          </button>
          <button className={styles.linkBtn} onClick={() => navigate('/bookmarks')}>
            Saved bills →
          </button>
        </div>

        <DeviceSettings />

        <div className={styles.section}>
          <h2>Legal</h2>
          <button className={styles.linkBtn} onClick={() => navigate('/privacy')}>
            Privacy Policy
          </button>
        </div>

        <div className={styles.dangerZone}>
          <h2>Delete Account</h2>
          <p>
            This permanently deletes your profile, bookmarks, interaction
            history, and notification settings. This action cannot be undone.
          </p>
          <p>
            If you are a teacher, this also deletes your classes, their
            assignments and your students' completion records.
          </p>

          {!confirmDelete ? (
            <button
              className={styles.deleteBtn}
              onClick={() => setConfirmDelete(true)}
            >
              Delete my account
            </button>
          ) : (
            <div className={styles.confirmBox}>
              <p className={styles.confirmText}>
                Are you sure? All your data will be permanently removed. If you
                are a teacher, that includes your classes, their assignments and
                your students' completion records.
              </p>
              {error && <p className={styles.error}>{error}</p>}
              <div className={styles.confirmActions}>
                <button
                  className={styles.confirmDeleteBtn}
                  onClick={handleDeleteAccount}
                  disabled={deleting}
                >
                  {deleting ? 'Deleting...' : 'Yes, delete everything'}
                </button>
                <button
                  className={styles.cancelBtn}
                  onClick={() => { setConfirmDelete(false); setError('') }}
                  disabled={deleting}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </main>
  )
}
