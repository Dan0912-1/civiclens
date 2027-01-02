import { useState, useEffect, useRef } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { getMyClassrooms, getJoinedClassrooms } from '../lib/classroom'
import { getGoogleStatus, getGoogleConnectUrl, finishGoogleConnect, disconnectGoogle, googleErrorMessage } from '../lib/googleClassroom'
import { parseGoogleReturn, takeGoogleReturn } from '../lib/googleReturn'
import { haptic } from '../lib/haptics'
import { setReturnTo, setSignupReturnTo, clearReturnTo } from '../lib/returnTo'
import AuthModal from '../components/AuthModal.jsx'
import ClassroomIntro from '../components/ClassroomIntro.jsx'
import CreateClassroomModal from '../components/CreateClassroomModal.jsx'
import { Capacitor } from '@capacitor/core'
import { Browser } from '@capacitor/browser'
import { App } from '@capacitor/app'
import styles from './TeacherDashboard.module.css'

const isNative = Capacitor.getPlatform() !== 'web'

// "Sign in to create a class" brings the teacher back here once signed in, by
// any route (src/lib/returnTo.js); ?create=1 then opens the create dialog.
const CREATE_PATH = '/classroom?create=1'

// Whether this browser might have classes to show: a saved sign-in, or classes
// joined by code. Everyone else gets the introduction at once, with nothing to
// wait for. (public/classroom-guard.js asks the same question of the page's
// built HTML.)
function mayHaveClasses() {
  try {
    return Object.keys(localStorage).some((k) => /^sb-.*-auth-token$/.test(k)) || getJoinedClassrooms().length > 0
  } catch { return false }
}

// Also written into the page's built HTML, for visitors who may have classes
// (scripts/prerender.mjs).
export function ClassroomsLoading() {
  return (
    <main className={styles.page}>
      <div className={styles.loading}>
        <div className={styles.spinner} />
        <span>Loading classrooms...</span>
      </div>
    </main>
  )
}

export default function TeacherDashboard() {
  const navigate = useNavigate()
  const { user, loading: authLoading, getToken } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const [classrooms, setClassrooms] = useState([])
  const [anonClassrooms, setAnonClassrooms] = useState([])
  const [loading, setLoading] = useState(true)
  const [expectClasses] = useState(mayHaveClasses)
  const [loadError, setLoadError] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [showAuth, setShowAuth] = useState(false)
  const [codeCopied, setCodeCopied] = useState(null)
  const [googleStatus, setGoogleStatus] = useState(null)
  const [googleBusy, setGoogleBusy] = useState(false)
  const [googleNotice, setGoogleNotice] = useState(null)

  // Keyed on the id: Supabase hands out a new user object on every token
  // refresh and tab switch, and reloading then closed a half-filled dialog.
  const userId = user?.id
  const userIdRef = useRef(userId)
  userIdRef.current = userId
  useEffect(() => {
    // Signed out, or another account: never leave the last teacher's classes
    // and join codes on screen.
    setClassrooms([])
    if (!userId) setShowCreate(false)
    loadClassrooms()
  }, [userId])

  // Back from an abandoned Google sign-in: that return is stale.
  useEffect(() => {
    if (!authLoading && !userId) clearReturnTo(CREATE_PATH)
  }, [authLoading, userId])

  const wantsCreate = searchParams.get('create') === '1'
  useEffect(() => {
    if (!user) return
    setShowAuth(false)
    if (!wantsCreate) return
    setShowCreate(true)
    setSearchParams((prev) => { prev.delete('create'); return prev }, { replace: true })
  }, [user, wantsCreate, setSearchParams])

  function openSignIn() {
    setReturnTo(CREATE_PATH)
    setShowAuth(true)
  }

  // Backing out of the dialog drops the return, so a later sign-in from the
  // nav doesn't open the create dialog. An email sign-in also closes the
  // dialog, before App.jsx has necessarily read the return, so that one keeps it.
  function closeSignIn(result) {
    if (!result?.signedIn) clearReturnTo(CREATE_PATH)
    setShowAuth(false)
  }

  async function loadClassrooms() {
    setLoading(true)

    // Load anonymous joined classrooms from sessionStorage
    const localJoined = getJoinedClassrooms()
    setAnonClassrooms(localJoined)

    // Load server-side classrooms for logged-in users
    // Strict: a failed load shows an error with a retry, not the "Welcome to
    // Classrooms" empty state, which led teachers to recreate their classes.
    setLoadError('')
    if (user) {
      try {
        const token = await getToken()
        if (token) {
          const data = await getMyClassrooms(token, { strict: true })
          if (userIdRef.current !== userId) return
          setClassrooms(data)
        }
      } catch (err) {
        if (userIdRef.current !== userId) return
        setLoadError(err?.message || 'Could not load your classrooms.')
      }
    }
    setLoading(false)
  }

  // ─── Google Classroom connection ───────────────────────────────────────────
  // Status for logged-in users (teachers connect; students just won't bother).
  useEffect(() => {
    if (!user) { setGoogleStatus(null); return }
    // Back from Google's consent page: finish connecting first.
    const googleReturn = takeGoogleReturn()
    if (googleReturn) finishConnect(googleReturn)
    else refreshGoogleStatus()
  }, [user])

  // Surface a failed OAuth return on web (?google=error&reason=), and
  // ?google=connected from a server that hasn't been updated yet.
  // Native is handled by the deep-link listener below.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const g = params.get('google')
    if (!g) return
    if (g === 'connected') setGoogleNotice({ type: 'success', msg: 'Google Classroom connected.' })
    else setGoogleNotice({ type: 'error', msg: googleErrorMessage(params.get('reason')) })
    window.history.replaceState(null, '', window.location.pathname)
  }, [])

  // Native: catch the custom-scheme deep link after the in-app browser flow.
  useEffect(() => {
    if (!isNative) return
    let handle
    App.addListener('appUrlOpen', async (event) => {
      const url = event?.url || ''
      if (!url.includes('google-connected')) return
      try { await Browser.close() } catch {}
      const params = new URLSearchParams(url.split('?')[1] || '')
      const googleReturn = parseGoogleReturn(params)
      if (googleReturn) { finishConnect(googleReturn); return }
      setGoogleNotice({ type: 'error', msg: googleErrorMessage(params.get('reason')) })
      refreshGoogleStatus()
    }).then(h => { handle = h })
    return () => { handle?.remove() }
  }, [])

  async function finishConnect(googleReturn) {
    setGoogleBusy(true)
    try {
      const token = await getToken()
      if (!token) {
        setGoogleNotice({ type: 'error', msg: 'Please sign in first.' })
      } else {
        await finishGoogleConnect(token, googleReturn)
        setGoogleNotice({ type: 'success', msg: 'Google Classroom connected.' })
      }
    } catch (err) {
      setGoogleNotice({ type: 'error', msg: googleErrorMessage(err.code) })
    }
    await refreshGoogleStatus()
    setGoogleBusy(false)
  }

  async function refreshGoogleStatus() {
    try {
      const token = await getToken()
      if (!token) return
      setGoogleStatus(await getGoogleStatus(token))
    } catch {}
  }

  async function handleConnectGoogle() {
    setGoogleBusy(true)
    setGoogleNotice(null)
    try {
      const token = await getToken()
      if (!token) {
        setGoogleNotice({ type: 'error', msg: 'Please sign in first.' })
        setGoogleBusy(false)
        return
      }
      const url = await getGoogleConnectUrl(token, { platform: isNative ? 'native' : 'web', returnTo: '/classroom' })
      if (isNative) {
        await Browser.open({ url })
        setGoogleBusy(false) // deep-link listener finishes the flow
      } else {
        window.location.href = url // full navigation to Google consent
      }
    } catch (err) {
      setGoogleNotice({ type: 'error', msg: err.message || 'Could not start Google connect.' })
      setGoogleBusy(false)
    }
  }

  async function handleDisconnectGoogle() {
    if (!window.confirm('Disconnect Google Classroom? Assignments already pushed stay in Google Classroom, but CapitolKey can no longer send grades.')) return
    setGoogleBusy(true)
    try {
      const token = await getToken()
      if (token) {
        const { revoked } = await disconnectGoogle(token)
        setGoogleNotice(revoked === false
          ? { type: 'error', msg: 'CapitolKey deleted its connection, but Google did not confirm that our access ended. To finish, remove CapitolKey at myaccount.google.com/permissions.' }
          : { type: 'success', msg: 'Google Classroom disconnected.' })
      }
      await refreshGoogleStatus()
    } catch (err) {
      setGoogleNotice({ type: 'error', msg: err.message || 'Could not disconnect.' })
    } finally {
      setGoogleBusy(false)
    }
  }

  function handleCreated() {
    setShowCreate(false)
    loadClassrooms()
  }

  async function copyCode(code, id) {
    try {
      await navigator.clipboard.writeText(code)
      haptic.success()
      setCodeCopied(id)
      setTimeout(() => setCodeCopied(null), 2000)
    } catch {}
  }

  const teacherClasses = classrooms.filter(c => c.role === 'teacher')
  const studentClasses = classrooms.filter(c => c.role === 'student')
  const hasAnything = classrooms.length > 0 || anonClassrooms.length > 0

  // Wait for the session check too, or a signed-in teacher's refresh flashes
  // the signed-out page first.
  if ((loading || authLoading) && (expectClasses || user)) {
    return <ClassroomsLoading />
  }

  if (!user && !hasAnything) {
    return (
      <main className={styles.page}>
        <div className={`${styles.container} ${styles.containerWide}`}>
          <ClassroomIntro onSignIn={openSignIn} />
        </div>
        <AuthModal isOpen={showAuth} onClose={closeSignIn} onSignUp={() => setSignupReturnTo(CREATE_PATH)} />
      </main>
    )
  }

  return (
    <main className={styles.page}>
      <div className={styles.container}>

        {googleNotice && (
          <div className={`${styles.notice} ${googleNotice.type === 'success' ? styles.noticeSuccess : styles.noticeError}`}>
            {googleNotice.msg}
          </div>
        )}

        <div className={styles.header}>
          <h1>Classrooms</h1>
          <div className={styles.actions}>
            {user && (
              <button className={styles.btnPrimary} onClick={() => setShowCreate(true)}>
                Create Class
              </button>
            )}
            <button className={styles.btnSecondary} onClick={() => navigate('/classroom/join')}>
              Join a Class
            </button>
          </div>
        </div>

        {user && googleStatus?.configured && (
          <div className={styles.googleCard}>
            <div className={styles.googleInfo}>
              <span className={styles.googleTitle}>Google Classroom</span>
              {googleStatus.connected ? (
                <span className={styles.googleMeta}>
                  {/* A stored token Google has since rejected — usually the
                      teacher removed CapitolKey in their Google account. The
                      card used to keep saying "Connected" while every assign
                      and grade sync silently failed. */}
                  {googleStatus.needsReconnect
                    ? `Your Google connection stopped working${googleStatus.email ? ` (${googleStatus.email})` : ''}. Reconnect to post assignments and send grades again.`
                    : `Connected${googleStatus.email ? ` as ${googleStatus.email}` : ''}.${googleStatus.needsReconsent ? ' Reconnect to finish enabling grade passback.' : ''}`}
                </span>
              ) : (
                <span className={styles.googleMeta}>
                  Push CapitolKey bills into your classes as graded assignments.
                </span>
              )}
            </div>
            <div className={styles.googleActions}>
              {googleStatus.connected ? (
                <>
                  {(googleStatus.needsReconsent || googleStatus.needsReconnect) && (
                    <button className={styles.btnPrimary} disabled={googleBusy} onClick={handleConnectGoogle}>
                      Reconnect
                    </button>
                  )}
                  <button className={styles.googleDisconnect} disabled={googleBusy} onClick={handleDisconnectGoogle}>
                    Disconnect
                  </button>
                </>
              ) : (
                <button className={styles.btnPrimary} disabled={googleBusy} onClick={handleConnectGoogle}>
                  {googleBusy ? 'Connecting...' : 'Connect Google Classroom'}
                </button>
              )}
            </div>
          </div>
        )}

        {loadError && (
          <div className={`${styles.notice} ${styles.noticeError}`} role="alert">
            {loadError}{' '}
            <button className={styles.btnSecondary} onClick={loadClassrooms}>Try again</button>
          </div>
        )}

        {!hasAnything && !loadError && (
          <div className={styles.empty}>
            <h2>Welcome to Classrooms</h2>
            <p>Join a class with a code from your teacher to see assigned bills. Teachers can sign in to create classes and track engagement.</p>
            <div className={styles.emptyActions}>
              <button className={styles.btnSecondary} onClick={() => navigate('/classroom/join')}>
                Join with Code
              </button>
            </div>
          </div>
        )}

        {teacherClasses.length > 0 && (
          <section>
            <h2 className={styles.sectionTitle}>Your Classes</h2>
            <div className={styles.grid}>
              {teacherClasses.map(c => (
                <button
                  key={c.id}
                  className={styles.card}
                  onClick={() => navigate(`/classroom/${c.id}`)}
                >
                  <div className={styles.cardTop}>
                    <span className={styles.cardName}>{c.name}</span>
                    {c.archived && <span className={styles.archiveBadge}>Archived</span>}
                  </div>
                  <div className={styles.cardStats}>
                    <span>{c.studentCount} student{c.studentCount !== 1 ? 's' : ''}</span>
                    <span>{c.assignmentCount} assignment{c.assignmentCount !== 1 ? 's' : ''}</span>
                  </div>
                  <div className={styles.cardCode}>
                    <span className={styles.codeLabel}>Join code</span>
                    <span
                      className={styles.code}
                      onClick={e => { e.stopPropagation(); copyCode(c.join_code, c.id) }}
                    >
                      {c.join_code}
                      <span className={styles.copyHint}>
                        {codeCopied === c.id ? 'Copied' : 'Copy'}
                      </span>
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {studentClasses.length > 0 && (
          <section>
            <h2 className={styles.sectionTitle}>Classes You've Joined</h2>
            <div className={styles.grid}>
              {studentClasses.map(c => (
                <button
                  key={c.id}
                  className={styles.card}
                  onClick={() => navigate(`/classroom/${c.id}`)}
                >
                  <div className={styles.cardTop}>
                    <span className={styles.cardName}>{c.name}</span>
                  </div>
                  <div className={styles.cardStats}>
                    <span>{c.assignmentCount} assignment{c.assignmentCount !== 1 ? 's' : ''}</span>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Anonymous joined classrooms (via code, no account) */}
        {anonClassrooms.length > 0 && studentClasses.length === 0 && (
          <section>
            <h2 className={styles.sectionTitle}>Your Classes</h2>
            <div className={styles.grid}>
              {anonClassrooms.map(c => (
                <button
                  key={c.code}
                  className={styles.card}
                  onClick={() => navigate(`/classroom/view/${c.code}`)}
                >
                  <div className={styles.cardTop}>
                    <span className={styles.cardName}>{c.name}</span>
                  </div>
                  <div className={styles.cardStats}>
                    <span>Joined via code</span>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}

      </div>

      {/* Not over a failed load: a teacher who can't see their classes would
          make them again. */}
      {showCreate && !loadError && (
        <CreateClassroomModal
          onClose={() => setShowCreate(false)}
          onCreated={handleCreated}
        />
      )}
    </main>
  )
}
