import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import {
  saveProfile, getBookmarks, addBookmark, removeBookmarks,
  readCachedProfile, cacheProfile, isPersonalizable, getProfileAge,
  readProfileRow, PROFILE_READ_FAILED, unsavedProfile, retryUnsavedProfile,
} from '../lib/userProfile'
import { getApiBase } from '../lib/api'
import { trackInteraction, computeLocalSummary, getLocalInteractions, syncLocalInteractions } from '../lib/interactions'
import { phCapture } from '../lib/posthog'
import { haptic } from '../lib/haptics'
import { initPushNotifications } from '../lib/pushNotifications'
import PushPrompt from '../components/PushPrompt.jsx'
import { supabase, getSessionSafe } from '../lib/supabase'
import { getMyClassrooms, getAssignments, getJoinedClassrooms, peekClassroom } from '../lib/classroom'
import usePullToRefresh from '../hooks/usePullToRefresh'
import BillCard from '../components/BillCard.jsx'
import { makeBillId, savedBillIds, batchEntry, stripBillForPersonalize } from '../lib/billId'
import { getSessionNote } from '../lib/stateSessions'
import Icon from '../components/ui/Icon.jsx'
import styles from './Results.module.css'
import { formatBillNumber } from '../lib/pageMeta'
import { assignmentHref, assignmentBill } from '../lib/billUrl'

const API_BASE = getApiBase()
const BILLS_PER_PAGE = 3

// Read a valid profile synchronously from sessionStorage so Results can render
// its tabs + bill skeletons on the first paint. Returning users have their
// profile cached here (Results seeds sessionStorage on every successful load,
// and Profile.jsx writes to it on save). Without this, every navigation to
// /results hits a multi-hundred-ms blank window while we wait for Supabase —
// the tabs and skeletons don't render until profile state is non-null.
function readProfileSync() {
  const p = readCachedProfile()
  return isPersonalizable(p) ? p : null
}

export default function Results() {
  const navigate = useNavigate()
  const { user, loading: authLoading } = useAuth()
  const [profile, setProfile] = useState(readProfileSync)
  const [bills, setBills] = useState([])
  const [analyses, setAnalyses] = useState({}) // billId → analysis
  const [loadingBills, setLoadingBills] = useState(true)
  const [billError, setBillError] = useState('')
  const [activeFilter, setActiveFilter] = useState('All')
  const [settledBills, setSettledBills] = useState(new Set())
  const [failedBills, setFailedBills] = useState(new Set())
  const [bookmarks, setBookmarks] = useState([])
  // Anonymous users' interaction summary is computed synchronously from
  // sessionStorage so the FIRST feed fetch already carries it. Previously it
  // arrived via an effect after the first fetch had fired, triggering a
  // second /api/legislation call (and a second round of personalization
  // waves) on every visit. Logged-in users don't need a client summary at
  // all — /api/legislation reads their interaction history server-side.
  const [interactionSummary] = useState(() => {
    const local = getLocalInteractions()
    return local.length ? computeLocalSummary(local) : null
  })
  const [visibleCount, setVisibleCount] = useState(BILLS_PER_PAGE)
  const [activeTab, setActiveTab] = useState('federal') // 'federal' or 'state'
  // Backend may return _meta when the personalized pipeline fell back to a
  // broader query or when external sources failed entirely. Drives the
  // banner + empty-state copy below.
  const [billsMeta, setBillsMeta] = useState(null)
  const prevUserRef = useRef(null)

  const { refreshing, pullProgress } = usePullToRefresh(
    useCallback(async () => {
      if (profile) await fetchBills()
    }, [profile])
  )

  // Keep profile in sync with Supabase. On mount we've already seeded from
  // sessionStorage synchronously (see readProfileSync), so this effect's job
  // is:
  //   1. For logged-in users: refresh from Supabase in the background so any
  //      cross-device edit is eventually consistent. Don't block the UI — if
  //      we already have a cached profile, the tabs + skeletons are already
  //      painting by the time this resolves.
  //   2. For anyone without a cached profile: bounce to /profile.
  //   3. For a logged-in user whose Supabase row is missing or unfinished but
  //      session has a profile: write it back so their future devices see it.
  useEffect(() => {
    let cancelled = false
    async function sync() {
      const cached = readProfileSync()
      // Nothing cached and auth hasn't settled yet: wait. A signed-in student
      // in a fresh tab still has `user` null here, and their profile is in
      // Supabase. The effect re-runs when authLoading flips.
      if (!cached && authLoading) return
      if (user) {
        let cloud = await readProfileRow(user.id)
        if (cancelled) return
        if (cloud === PROFILE_READ_FAILED) {
          // One retry before we conclude anything. A read that merely timed
          // out used to be indistinguishable from an empty account, which
          // meant a slow network on a fresh tab sent a student who HAS a
          // profile to the questionnaire to build another one.
          cloud = await readProfileRow(user.id)
          if (cancelled) return
        }
        if (cloud === PROFILE_READ_FAILED) {
          // Still no answer. Show the cached profile if this tab has one and
          // otherwise leave the page as-is; never write in this state, since
          // the row we can't read may be better than anything we'd send.
          if (cached) setProfile(prev => prev || cached)
          return
        }
        // The questionnaire was just finished in this tab and its account
        // save hasn't landed (or failed): the account row is the older copy,
        // so keep this tab's answers and try the save again.
        const newer = unsavedProfile(user.id)
        if (newer) {
          cacheProfile(newer)
          setProfile(prev =>
            prev && JSON.stringify(prev) === JSON.stringify(newer) ? prev : newer
          )
          retryUnsavedProfile(user.id)
          return
        }
        // A new account's row holds only a name and email; that is not a
        // finished questionnaire.
        if (isPersonalizable(cloud)) {
          cacheProfile(cloud)
          // Keep the existing state identity when the cloud copy matches —
          // swapping in an identical-but-new object retriggers the feed
          // fetch effect for a second, redundant /api/legislation call.
          setProfile(prev =>
            prev && JSON.stringify(prev) === JSON.stringify(cloud) ? prev : cloud
          )
          return
        }
        if (cached) {
          // No finished cloud profile yet — persist the cached one so it syncs
          // across devices. Fire-and-forget so we don't block.
          setProfile(prev => prev || cached)
          saveProfile(user.id, { ...cloud, ...cached })
          return
        }
        // No profile anywhere — send to profile setup
        navigate('/profile')
        return
      }
      // Anonymous flow — the mount-time initializer already loaded this
      // profile; only set state if it's somehow still empty (prev || cached
      // preserves identity and avoids a redundant feed refetch).
      if (cached) {
        setProfile(prev => prev || cached)
        return
      }
      navigate('/profile')
    }
    sync()
    return () => { cancelled = true }
  }, [navigate, user, authLoading])

  // Sync anonymous local interactions up to the account on login. No summary
  // fetch-back needed: the feed endpoint scores signed-in users from
  // server-side history directly (see /api/legislation step 1).
  useEffect(() => {
    async function syncOnLogin() {
      if (user && supabase && !prevUserRef.current) {
        const session = await getSessionSafe()
        if (session?.access_token) {
          await syncLocalInteractions(user.id, session.access_token)
        }
      }
      prevUserRef.current = user
    }
    syncOnLogin()
  }, [user])

  // Load bookmarks for logged-in users
  useEffect(() => {
    if (!user) return
    getBookmarks(user.id).then(bms => setBookmarks(bms || []))
  }, [user])

  // Load pending classroom assignments for students (logged-in or anonymous).
  // Per-classroom fetches run in parallel — they used to await one classroom
  // at a time, which made this scale linearly with class count.
  const [pendingAssignments, setPendingAssignments] = useState([])
  useEffect(() => {
    let cancelled = false
    async function loadAssignments() {
      const allAssignments = []

      // Logged-in: fetch from server
      if (user) {
        const session = await getSessionSafe()
        const token = session?.access_token
        if (token) {
          const classrooms = await getMyClassrooms(token)
          const studentClasses = classrooms.filter(c => c.role === 'student')
          const perClass = await Promise.all(studentClasses.map(async cls => {
            try {
              const assignments = await getAssignments(token, cls.id)
              return assignments
                .filter(a => !a.completed)
                .map(a => ({ ...a, classroomName: cls.name, classroomId: cls.id }))
            } catch { return [] }
          }))
          for (const list of perClass) allAssignments.push(...list)
        }
      }

      // Anonymous: fetch from sessionStorage codes via peek
      const localJoined = getJoinedClassrooms()
      const perJoined = await Promise.all(localJoined.map(async cls => {
        try {
          const data = await peekClassroom(cls.code)
          return (data.assignments || []).map(a =>
            ({ ...a, classroomName: cls.name, classroomId: cls.classroomId }))
        } catch { return [] }
      }))
      for (const list of perJoined) allAssignments.push(...list)

      if (!cancelled) setPendingAssignments(allAssignments)
    }
    loadAssignments()
    return () => { cancelled = true }
  }, [user])

  // Fetch bills when profile is ready. interactionSummary is intentionally
  // NOT a dependency: it's set once at mount (anonymous users) or unused
  // (logged-in users get server-side scoring), so depending on it only
  // reintroduces the old double-fetch.
  //
  // Uses a cancelled flag so a stale fetchBills() can't corrupt state after
  // a newer one starts (e.g. profile updated from Supabase mid-flight).
  //
  // Keyed on the fields the feed request actually sends. QA saw the feed
  // personalize 3 bills and then swap in a different set: a profile object
  // that changed identity without changing anything the feed uses (the cloud
  // copy of a cached profile carries extra fields) fired a second request,
  // which can rank differently, and replaced the first set mid-read.
  const feedKey = profile ? JSON.stringify([
    [...(profile.interests || [])].sort(),
    getProfileAge(profile),
    profile.state || '',
    [...(profile.subInterests || [])].sort(),
    profile.career || '',
  ]) : null
  useEffect(() => {
    if (!feedKey) return
    let cancelled = false
    fetchBills({ cancelled: () => cancelled })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedKey])

  // Personalize a batch of bills in a single API call (all Claude calls run in parallel server-side).
  // Auto-retries any failed bills once to recover from transient errors before surfacing failure to the user.
  // Accepts an optional `isCancelled` function; when it returns true, state updates are skipped to
  // prevent a stale request from corrupting the current render cycle.
  async function personalizeBillsBatch(billsToPersonalize, { isCancelled } = {}) {
    if (!billsToPersonalize.length) return

    // One attempt against the batch endpoint. Returns { ok: Set<billId>, failed: Bill[] }.
    const attempt = async (bills) => {
      const ok = new Set()
      const failed = []
      try {
        const resp = await fetch(`${API_BASE}/api/personalize-batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bills: bills.map(stripBillForPersonalize), profile }),
          signal: AbortSignal.timeout(60000),
        })
        const data = await resp.json().catch(() => ({}))
        if (!resp.ok) throw new Error(data.error || `Server error ${resp.status}`)

        if (data.results) {
          if (isCancelled?.()) return { ok, failed: bills }
          setAnalyses(prev => {
            const next = { ...prev }
            for (const b of bills) {
              const result = batchEntry(data.results, b, bills)
              if (result?.analysis) next[makeBillId(b)] = result.analysis
            }
            return next
          })
          for (const b of bills) {
            if (batchEntry(data.results, b, bills)?.analysis) ok.add(makeBillId(b))
          }
        }

        // Anything reported as error OR missing from results = failed
        for (const b of bills) {
          const id = makeBillId(b)
          if (!ok.has(id)) failed.push(b)
        }
      } catch (err) {
        console.error('Batch personalization request failed:', err)
        // Whole request failed — every bill in this attempt is failed
        for (const b of bills) failed.push(b)
      }
      return { ok, failed }
    }

    // First attempt
    let { ok: okFirst, failed } = await attempt(billsToPersonalize)
    if (isCancelled?.()) return

    // Mark successes as settled immediately so the UI can render them
    if (okFirst.size) {
      setSettledBills(prev => {
        const next = new Set(prev)
        okFirst.forEach(id => next.add(id))
        return next
      })
      // Funnel step: AI personalization delivered (fires once per wave).
      phCapture('bills_personalized', { count: okFirst.size })
    }

    // Client-side retry pass for any bills that failed (server already retries 4x;
    // this catches network blips, cold-starts, and partial failures)
    if (failed.length) {
      if (import.meta.env.DEV) {
        console.log(`[personalize] retrying ${failed.length} failed bill(s) client-side`)
      }
      await new Promise(r => setTimeout(r, 1500))
      if (isCancelled?.()) return
      const second = await attempt(failed)
      if (isCancelled?.()) return

      if (second.ok.size) {
        setSettledBills(prev => {
          const next = new Set(prev)
          second.ok.forEach(id => next.add(id))
          return next
        })
      }

      // Anything still failing after retry → mark as failed + settled
      if (second.failed.length) {
        const stillFailedIds = second.failed.map(makeBillId)
        setFailedBills(prev => {
          const next = new Set(prev)
          stillFailedIds.forEach(id => next.add(id))
          return next
        })
        setSettledBills(prev => {
          const next = new Set(prev)
          stillFailedIds.forEach(id => next.add(id))
          return next
        })
      }
    }
  }

  async function fetchBills({ cancelled } = {}) {
    const isCancelled = cancelled ?? (() => false)
    setLoadingBills(true)
    setBillError('')
    setBillsMeta(null)
    setSettledBills(new Set())
    setFailedBills(new Set())
    setVisibleCount(BILLS_PER_PAGE)
    try {
      const body = {
        interests: profile.interests,
        age: getProfileAge(profile),
        grade: getProfileAge(profile), // compatibility with older API deployments
        state: profile.state,
        subInterests: profile.subInterests || [],
        career: profile.career || '',
      }
      if (interactionSummary && interactionSummary.totalInteractions > 0) {
        body.interactionSummary = interactionSummary
      }
      const headers = { 'Content-Type': 'application/json' }
      // Pass auth token so backend can score bills using interaction history
      const session = supabase ? await getSessionSafe() : null
      if (session?.access_token) headers['Authorization'] = `Bearer ${session.access_token}`

      const resp = await fetch(`${API_BASE}/api/legislation`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      })
      if (isCancelled()) return
      const data = await resp.json()
      if (isCancelled()) return
      if (data.bills) {
        setBills(data.bills)
        setBillsMeta(data._meta || null)

        // Two-wave personalization: render the first 3 federal + first 3 state
        // bills as quickly as possible, then personalize the next 3 per
        // category in a second request. Anything beyond that trickles in as
        // a third wave. The server returns federal bills first (indexes 0-5)
        // followed by state bills (indexes 6-11), so slicing by index gives
        // us the top N per category without re-filtering.
        const federal = data.bills.filter(b => !b.isStateBill)
        const stateBills = data.bills.filter(b => b.isStateBill)

        const wave1 = [...federal.slice(0, 3), ...stateBills.slice(0, 3)]
        const wave2 = [...federal.slice(3, 6), ...stateBills.slice(3, 6)]
        const wave3 = [...federal.slice(6),    ...stateBills.slice(6)]

        // Fire wave 1 immediately. Once it resolves the first 6 cards settle
        // and the user sees content; then wave 2 (and any tail) runs
        // sequentially so the server's concurrency pool isn't split between
        // waves and the first batch isn't slowed down by the second.
        // Each wave checks cancellation before starting.
        ;(async () => {
          if (wave1.length && !isCancelled()) await personalizeBillsBatch(wave1, { isCancelled })
          if (wave2.length && !isCancelled()) await personalizeBillsBatch(wave2, { isCancelled })
          if (wave3.length && !isCancelled()) await personalizeBillsBatch(wave3, { isCancelled })
        })()
      } else {
        setBillError('Could not load bills. Please try again.')
      }
    } catch (err) {
      if (!isCancelled()) {
        setBillError('Unable to connect. Please check your internet connection and try again.')
      }
    } finally {
      if (!isCancelled()) {
        setLoadingBills(false)
      }
    }
  }

  function handleLoadMore() {
    setVisibleCount(prev => prev + BILLS_PER_PAGE)
  }

  const handleTrackInteraction = useCallback(async ({ billId, actionType, topicTag }) => {
    let token = null
    if (user && supabase) {
      const session = await getSessionSafe()
      token = session?.access_token
    }
    trackInteraction(user?.id, token, { billId, actionType, topicTag })
  }, [user])

  // Stable handlers for BillCard. The cards are memo()ized, but inline arrow
  // props used to recreate on every render, so each personalization-wave
  // state update re-rendered every visible card anyway. Refs hold the
  // current bookmark set / busy flag so the callbacks never need to change
  // identity.
  const bookmarksRef = useRef(bookmarks)
  useEffect(() => { bookmarksRef.current = bookmarks }, [bookmarks])
  const bookmarkBusyRef = useRef(false)

  // Resolves 'added' | 'removed' | 'failed' so BillCard can pick the haptic
  // for the outcome (src/lib/haptics.js).
  const toggleBookmark = useCallback(async (billId, bill, analysis) => {
    if (!user || bookmarkBusyRef.current) return
    bookmarkBusyRef.current = true
    try {
      const savedIds = savedBillIds(bookmarksRef.current, bill)
      if (savedIds.length) {
        const removed = bookmarksRef.current.filter(b => savedIds.includes(b.bill_id))
        setBookmarks(prev => prev.filter(b => !savedIds.includes(b.bill_id)))
        const ok = await removeBookmarks(user.id, savedIds)
        if (!ok) setBookmarks(prev => [...prev, ...removed])
        return ok ? 'removed' : 'failed'
      } else {
        setBookmarks(prev => [...prev, { bill_id: billId, bill_data: { bill, analysis } }])
        const ok = await addBookmark(user.id, billId, { bill, analysis })
        if (!ok) setBookmarks(prev => prev.filter(b => b.bill_id !== billId))
        return ok ? 'added' : 'failed'
      }
    } finally { bookmarkBusyRef.current = false }
  }, [user])

  // "Latest ref" pattern: personalizeBillsBatch closes over the current
  // profile, so the retry handler calls through a ref instead of capturing
  // a stale closure.
  const personalizeRef = useRef(null)
  personalizeRef.current = personalizeBillsBatch
  const handleRetryPersonalize = useCallback((bill) => {
    const billId = makeBillId(bill)
    setFailedBills(prev => { const next = new Set(prev); next.delete(billId); return next })
    setSettledBills(prev => { const next = new Set(prev); next.delete(billId); return next })
    personalizeRef.current([bill])
  }, [])

  // Collect all topic tags for filter bar
  const topicTags = useMemo(() => ['All', ...new Set(
    Object.values(analyses).map(a => a.topic_tag).filter(Boolean)
  )], [analyses])

  // When the user's state isn't in session (adjourned for the year or biennial
  // off-year), the State tab shows an explanatory note instead of bills. See
  // src/lib/stateSessions.js for the 50-state status table.
  const stateSessionNote = useMemo(
    () => (profile?.state ? getSessionNote(profile.state) : null),
    [profile?.state]
  )
  const stateBillCount = useMemo(() => bills.filter(b => b.isStateBill).length, [bills])
  // The note replaces the list only when there's nothing to list.
  const hideStateList = activeTab === 'state' && !!stateSessionNote && !loadingBills && stateBillCount === 0

  const allFilteredBills = useMemo(() => {
    // First filter by tab (federal vs state). Suppress state bills entirely
    // when the user's state isn't in session — the note below explains why.
    let tabFiltered = bills.filter(b =>
      activeTab === 'federal' ? !b.isStateBill : b.isStateBill
    )
    // A state between sessions still has its most recent session's bills
    // (QA: Connecticut's tab was empty though recent CT bills exist, some
    // signed into law). They're shown under the session note.
    // Then filter by topic tag
    const filtered = activeFilter === 'All'
      ? tabFiltered
      : tabFiltered.filter(b => {
          const id = makeBillId(b)
          return analyses[id]?.topic_tag === activeFilter
        })
    // The server's ranking, and only that. The order used to blend in each
    // card's AI relevance as it arrived, so the top three reshuffled while
    // the reader was looking at them (QA: HR 9084, 10136, 1013 became 11057,
    // 9084, 1013). Relevance still shows on each card. Ties keep the order
    // the server sent.
    return filtered
      .map((bill, i) => ({ bill, i }))
      .sort((a, b) => ((b.bill.rankScore ?? 0.5) - (a.bill.rankScore ?? 0.5)) || (a.i - b.i))
      .map(x => x.bill)
  }, [activeTab, activeFilter, bills, analyses])

  const filteredBills = useMemo(() =>
    allFilteredBills.slice(0, visibleCount)
  , [allFilteredBills, visibleCount])

  const hasMore = allFilteredBills.length > visibleCount

  // Profile is still resolving (Supabase loadProfile for signed-in users can
  // take a few seconds on slow networks). Render the full page shell —
  // heading, Federal/State tab bar, and skeleton bill cards — so the
  // perceived layout is identical to the populated state instead of a blank
  // wait. Without this the first paint is empty until profile arrives.
  if (!profile) {
    return (
      <main className={styles.page}>
        <div className={styles.container}>
          <div className={styles.header}>
            <h1 className={styles.heading}>Your Legislation</h1>
            <p className={styles.subhead}>Real bills, explained for your life.</p>
          </div>
          <div className={styles.tabBar}>
            <button className={`${styles.tab} ${styles.tabActive}`} disabled>Federal</button>
            <button className={styles.tab} disabled>State</button>
          </div>
          <div className={styles.loadingGrid}>
            {[...Array(3)].map((_, i) => (
              <div key={i} className={styles.skeleton} style={{ animationDelay: `${i * 0.1}s` }} />
            ))}
          </div>
        </div>
      </main>
    )
  }

  return (
    <main className={styles.page}>
      {/* Pull-to-refresh indicator */}
      {(pullProgress > 0 || refreshing) && (
        <div className={styles.pullIndicator} style={{ opacity: refreshing ? 1 : pullProgress }}>
          <div className={refreshing ? styles.pullSpinnerActive : styles.pullSpinner}
               style={refreshing ? {} : { transform: `rotate(${pullProgress * 360}deg)` }} />
        </div>
      )}
      <div className={styles.container}>

        {/* Header */}
        <div className={styles.header}>
          <div className={styles.profilePill}>
            <Icon name="pin" size={16} label="Location" />
            {profile.state} · Age {getProfileAge(profile)}
            {profile.employment === 'retired'
              ? ' · Retired'
              : (profile.employment && profile.employment !== 'none' ? ' · Works' : '')}
          </div>
          <h1 className={styles.heading}>Your Legislation</h1>
          <p className={styles.subhead}>
            Real bills, explained for your life.
          </p>
          <Link className={styles.editBtn} to="/profile">
            ← Edit my profile
          </Link>
        </div>

        {/* Classroom assignments */}
        {pendingAssignments.length > 0 && (
          <div className={styles.assignmentsSection}>
            <div className={styles.assignmentsHeader}>
              <span className={styles.assignmentsLabel}>Assigned to You</span>
              <span className={styles.assignmentsCount}>{pendingAssignments.length}</span>
            </div>
            <div className={styles.assignmentsList}>
              {pendingAssignments.map(a => {
                const bd = a.bill_data || {}
                return (
                  <button
                    key={a.id}
                    className={styles.assignmentItem}
                    onClick={() => {
                      const href = assignmentHref(bd)
                      if (href) {
                        navigate(href, {
                          state: {
                            bill: assignmentBill(bd),
                            assignment: a.id,
                            classroom: a.classroomId,
                            assignmentInstructions: a.instructions || '',
                          },
                        })
                      }
                    }}
                  >
                    <span className={styles.assignmentBillNum}>
                      {formatBillNumber(bd.type || bd.bill_type, bd.number || bd.bill_number)}
                    </span>
                    <span className={styles.assignmentTitle}>
                      {(bd.title || a.bill_id).slice(0, 80)}
                    </span>
                    <span className={styles.assignmentClass}>{a.classroomName}</span>
                    {a.due_date && (
                      <span className={styles.assignmentDue}>
                        Due {new Date(a.due_date + 'T00:00').toLocaleDateString()}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* Federal / State tab switcher */}
        <div className={styles.tabBar}>
          <button
            className={`${styles.tab} ${activeTab === 'federal' ? styles.tabActive : ''}`}
            onClick={() => { if (activeTab !== 'federal') haptic.selection(); setActiveTab('federal'); setVisibleCount(BILLS_PER_PAGE); setActiveFilter('All') }}
          >
            Federal
          </button>
          <button
            className={`${styles.tab} ${activeTab === 'state' ? styles.tabActive : ''}`}
            onClick={() => { if (activeTab !== 'state') haptic.selection(); setActiveTab('state'); setVisibleCount(BILLS_PER_PAGE); setActiveFilter('All') }}
          >
            {profile.state || 'State'}
          </button>
        </div>

        {/* State-not-in-session notice — shown instead of the topic filter +
            bill list when the user's state is adjourned or off-year biennial. */}
        {activeTab === 'state' && stateSessionNote && (
          <div className={styles.sessionNotice} role="status">
            <strong>{stateSessionNote.title}</strong>
            <p>{stateSessionNote.body}</p>
            <p className={styles.sessionNoticeHint}>
              {stateBillCount > 0
                ? 'Below are bills from its most recent session, including any that became law.'
                : 'Switch to the Federal tab to see bills that are active right now.'}
            </p>
          </div>
        )}

        {/* Filter bar */}
        {!hideStateList && topicTags.length > 1 && (
          <div className={styles.filterBar}>
            {topicTags.map(tag => (
              <button
                key={tag}
                className={`${styles.filterBtn} ${activeFilter === tag ? styles.filterActive : ''}`}
                onClick={() => { if (activeFilter !== tag) haptic.selection(); setActiveFilter(tag) }}
              >
                {tag}
              </button>
            ))}
          </div>
        )}

        {/* Loading state */}
        {loadingBills && !hideStateList && (
          <div className={styles.loadingGrid}>
            {[...Array(3)].map((_, i) => (
              <div key={i} className={styles.skeleton} style={{ animationDelay: `${i * 0.1}s` }} />
            ))}
          </div>
        )}

        {/* Error */}
        {billError && !hideStateList && (
          <div className={styles.error}>
            <p>{billError}</p>
            <button className={styles.retryBtn} onClick={fetchBills}>Try again</button>
          </div>
        )}

        {/* Fallback / degraded banner — surfaces when the personalized pipeline
            fell back to broader results or when external sources failed. */}
        {!loadingBills && !billError && billsMeta?.fallback && (
          <div className={styles.fallbackBanner} role="status">
            <strong>Showing general legislation.</strong>{' '}
            {billsMeta.reason || 'Personalized matches were unavailable for your filters.'}
          </div>
        )}

        {/* Bill cards */}
        {!loadingBills && !billError && !hideStateList && (
          <>
            <div className={styles.meta}>
              Showing {filteredBills.length} of {allFilteredBills.length} bill{allFilteredBills.length !== 1 ? 's' : ''}
              {bills.some(b => !settledBills.has(makeBillId(b))) && (
                <span className={styles.analyzing}> · Personalizing remaining bills...</span>
              )}
            </div>
            <div className={styles.grid}>
              {filteredBills.map(bill => {
                const billId = makeBillId(bill)
                return (
                  <BillCard
                    key={billId}
                    bill={bill}
                    analysis={analyses[billId] || null}
                    personalizationFailed={failedBills.has(billId)}
                    onPersonalize={failedBills.has(billId) ? handleRetryPersonalize : undefined}
                    isBookmarked={savedBillIds(bookmarks, bill).length > 0}
                    onToggleBookmark={toggleBookmark}
                    onTrackInteraction={handleTrackInteraction}
                  />
                )
              })}
            </div>
            {hasMore && (
              <div className={styles.loadMoreWrap}>
                <button className={styles.loadMoreBtn} onClick={handleLoadMore}>
                  {`Show more bills (${allFilteredBills.length - visibleCount} remaining)`}
                </button>
              </div>
            )}
          </>
        )}

        {/* Empty state — three flavors:
            1. Service degraded (external sources failed) → show retry
            2. Topic filter narrowed everything out → suggest reset to "All"
            3. Nothing in this tab at all → suggest the other tab           */}
        {!loadingBills && !billError && filteredBills.length === 0 && !hideStateList && (
          <div className={styles.empty}>
            {billsMeta?.degraded ? (
              <>
                <p><strong>Bill data is temporarily unavailable.</strong></p>
                <p>{billsMeta.reason || 'Our data sources are not responding right now.'}</p>
                <button className={styles.retryBtn} onClick={() => fetchBills()}>Try again</button>
              </>
            ) : activeFilter !== 'All' ? (
              <>
                <p>No <strong>{activeFilter}</strong> bills in this view.</p>
                <button className={styles.retryBtn} onClick={() => setActiveFilter('All')}>
                  Show all topics
                </button>
              </>
            ) : allFilteredBills.length === 0 && bills.length > 0 ? (
              <>
                <p>No {activeTab === 'federal' ? 'federal' : (profile.state || 'state')} bills right now.</p>
                <p>Try the {activeTab === 'federal' ? (profile.state || 'state') : 'federal'} tab — your other view has results.</p>
              </>
            ) : (
              <>
                <p>No bills loaded yet.</p>
                <button className={styles.retryBtn} onClick={() => fetchBills()}>Refresh</button>
              </>
            )}
          </div>
        )}

        {/* Footer note */}
        <div className={styles.disclaimer}>
          <strong>CapitolKey is strictly nonpartisan.</strong> We explain impact, not position.
          Bill data from <a href="https://legiscan.com" target="_blank" rel="noopener noreferrer">LegiScan</a>.
          Personalizations generated by AI.
        </div>

      </div>

      {/* Soft push-notification primer (native, signed in, permission still
          undecided). The iOS system dialog only fires after the user accepts
          this banner — protecting our single shot at the real permission.
          Saved Bills has no notification switches until something is saved,
          so don't send anyone there before then. */}
      {user && bookmarks.length > 0 && (
        <PushPrompt
          onAccept={async () => {
            const session = await getSessionSafe()
            if (session?.access_token) {
              initPushNotifications(user.id, session.access_token)
            }
          }}
        />
      )}
    </main>
  )
}
