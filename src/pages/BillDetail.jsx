import { useState, useEffect, useRef, useMemo } from 'react'
import { useParams, useNavigate, useLocation } from 'react-router-dom'
import { billDetailUrl, fetchBillDetail } from '../lib/billRequest'
import { billPageTitle, billPageDescription, setPageMeta, applyRouteMeta, formatBillNumber } from '../lib/pageMeta'
import { routeMeta } from '../lib/routeMeta'
import { useAuth } from '../context/AuthContext'
import { supabase, getSessionSafe } from '../lib/supabase'
import { getApiBase } from '../lib/api'
import { trackInteraction } from '../lib/interactions'
import { haptic } from '../lib/haptics'
import {
  addBookmark, removeBookmarks, getBookmarks,
  readCachedProfile, resolveProfile, isPersonalizable,
} from '../lib/userProfile'
import { useToast } from '../context/ToastContext'
import { relevanceTone } from '../lib/relevance'
import { markComplete, markCompleteAnon, getMyClassrooms, createAssignment } from '../lib/classroom'
import { completeGoogleAssignment, gradeReasonMessage, googleErrorMessage, getGoogleAssignmentMeta } from '../lib/googleClassroom'
import GoogleAssignModal from '../components/GoogleAssignModal.jsx'
import { makeBillId, makeCongressBillId, sameBillId, savedBillIds } from '../lib/billId'
import { billHref, congressGovUrl, congressGovTextUrl, isRepFinderUrl, dropLinks } from '../lib/billUrl'
import RepsPanel from '../components/RepsPanel'
import BillQA from '../components/BillQA'
import OfficialSummary, { OfficialSummarySkeleton } from '../components/OfficialSummary'
import { stageToDot, stageLabels, outcomeLabels, billWithDetailStage, endedCongressStatus } from '../lib/billStage'
import { isReadBillAction, splitActionText } from '../lib/actionLinks'
import { describeLatestAction } from '../lib/actionDate'
import { formatBillText } from '../lib/billText'
import { officialSummaryExcerpt } from '../lib/billSummary'
import { billSources, describeSource } from '../lib/billSources'
import { formatSessionYears } from '../lib/sessionLabel'
import useSkeletonTiming from '../lib/useSkeletonTiming'
import BillDate from '../components/BillDate'
import { Button, Card, EmptyState, ErrorState, Icon, IconButton, Skeleton, Tag } from '../components/ui'
import OfficialLink from '../components/OfficialLink'
import styles from './BillDetail.module.css'
import { ordinal } from '../lib/ordinal'

const API_BASE = getApiBase()

// Topic tag text color: a class per topic (the --tag-* tokens in
// src/index.css). Topic hues, not party hues.
const TOPIC_CLASS = {
  Education:      'topic_education',
  Healthcare:     'topic_healthcare',
  Economy:        'topic_economy',
  Environment:    'topic_environment',
  Technology:     'topic_technology',
  Housing:        'topic_housing',
  'Civil Rights': 'topic_civil_rights',
  Immigration:    'topic_immigration',
  Community:      'topic_community',
  Other:          'topic_other',
}

function relevanceClass(score) {
  if (score >= 7) return 'relevance_high'
  if (score >= 4) return 'relevance_mid'
  return 'relevance_low'
}

/**
 * One block of the bill as its official printing sets it.
 *
 * The printed document carries its structure entirely through layout — the
 * masthead, the centered display lines, the section rules, and above all the
 * indentation ladder that shows which clause sits inside which subsection.
 * formatBillText recovers that structure from the collapsed text; this renders
 * it back with real typography instead of a monospace column.
 */
function BillTextBlock({ block, showDeleted, styles }) {
  // States mark repealed language by bracketing it mid-sentence. Hiding it
  // shows the statute as the bill would leave it; the reader's toggle strikes
  // it through instead.
  const body = block.runs
    ? block.runs
      .filter(run => showDeleted || !run.struck)
      .map((run, index) => (run.struck
        ? <del key={index} className={styles.billTextStruck}>{run.text}</del>
        : <span key={index}>{run.text}</span>))
    : block.text

  const deletedClass = block.deleted ? styles.billTextDeleted : ''

  if (block.type === 'masthead') {
    return <p className={styles.billTextMasthead}>{block.text}</p>
  }

  if (block.type === 'display') {
    return <h3 className={`${styles.billTextDisplay} ${deletedClass}`}>{block.text}</h3>
  }

  if (block.type === 'heading') {
    return (
      <h4 className={`${styles.billTextDocumentHeading} ${deletedClass}`}>
        {block.marker && <span className={styles.billTextSectionNumber}>{block.marker}</span>}
        {block.text && <span className={styles.billTextSectionTitle}>{block.text}</span>}
      </h4>
    )
  }

  if (block.type === 'enacting') {
    return <p className={`${styles.billTextEnacting} ${deletedClass}`}>{body}</p>
  }

  if (block.type === 'provision') {
    return (
      <p
        className={[
          styles.billTextProvision,
          block.quoted ? styles.billTextQuoted : '',
          deletedClass,
        ].filter(Boolean).join(' ')}
        style={{ '--depth': block.depth || 0 }}
      >
        <span className={styles.billTextMarker}>{block.marker}</span>
        <span className={styles.billTextProvisionBody}>{body}</span>
      </p>
    )
  }

  return <p className={`${styles.billTextParagraph} ${deletedClass}`}>{body}</p>
}

// Personalization request limits (see requestPersonalization).
const PERSONALIZE_ATTEMPTS = 2
const PERSONALIZE_ATTEMPT_TIMEOUT_MS = 20000
const PERSONALIZE_SLOW_MS = 8000
const PROFILE_LOOKUP_TIMEOUT_MS = 8000
// Close the reader anyway if its exit animation never reports an end
// (ui/Dialog uses the same bound).
const READER_EXIT_FALLBACK_MS = 400

// The Bill progress card while it loads: heading, the row of dots, and the
// stage line under them (phones) or the labels under each dot (wider).
function ProgressSkeleton({ className = '' }) {
  return (
    <Card variant="ruled" className={`${styles.progressSection} ${className}`} aria-hidden="true">
      <Skeleton width="35%" height="var(--leading-lg)" className={styles.skeletonHeading} />
      <Skeleton height="12px" className={styles.skeletonDots} />
      <Skeleton width="40%" height="var(--leading-xs)" className={styles.skeletonStage} />
      <Skeleton width="40%" height="var(--leading-xs)" className={styles.skeletonStage} />
    </Card>
  )
}

export default function BillDetail() {
  // This component backs two routes:
  //   federal  /bill/:congress/:type/:number
  //   state    /states/:state/:session/:type/:number   (params.state is set)
  const params = useParams()
  const isStateRoute = Boolean(params.state)
  const state = params.state || null
  const session = params.session || null
  const type = params.type
  const number = params.number
  // State routes have no congress; use a stable synthetic so the
  // makeCongressBillId-based identity checks and effect deps still line up.
  const congress = params.congress ?? '0'
  const navigate = useNavigate()
  const location = useLocation()
  const { user, loading: authLoading, signInWithGoogle } = useAuth()
  const { showToast } = useToast()
  const trackedRef = useRef(false)
  const billTextTriggerRef = useRef(null)
  const billTextDialogRef = useRef(null)
  const billTextCloseRef = useRef(null)
  // The bill's page, one id per URL. type + number + congress isn't enough:
  // congress is "0" for every state bill, so CT and VA HB 5001 would match.
  const routeCongressId = makeCongressBillId(type, number, congress)
  const currentRouteId = [routeCongressId, state, session].filter(Boolean).join('|')
  const currentRouteIdRef = useRef(currentRouteId)
  currentRouteIdRef.current = currentRouteId
  // The route the per-bill state below belongs to. It trails currentRouteId for
  // one render after a navigation, while `bill` is still the previous bill.
  const [stateRouteId, setStateRouteId] = useState(currentRouteId)
  // Route id we've already POSTed to /api/personalize for. The effect below
  // re-runs when auth resolves (null → signed-in user), and without this a
  // request already in flight would be duplicated.
  const requestedRef = useRef(null)

  // Data passed from Results page via router state. For deep links (push
  // notification, shared URL) location.state is null; fall back to query
  // params so the "Mark as Read" button + assignment banner still render.
  const passedBill = location.state?.bill || null
  const passedAnalysis = location.state?.analysis || null
  const returnTo = location.state?.returnTo || '/results'
  const searchParams = new URLSearchParams(location.search)
  const assignmentId = location.state?.assignment || searchParams.get('assignment') || null
  const assignmentClassroomId = location.state?.classroom || searchParams.get('classroom') || null
  const assignmentInstructions = location.state?.assignmentInstructions || ''
  // Google Classroom student flow: the Classroom Link points here with ?gcr=<assignmentId>.
  const gcrAssignmentId = searchParams.get('gcr') || null

  const [bill, setBill] = useState(passedBill)
  const [analysis, setAnalysis] = useState(passedAnalysis)
  const [detail, setDetail] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notFound, setNotFound] = useState(false)
  const [personalizationError, setPersonalizationError] = useState(false)
  const [personalizeSlow, setPersonalizeSlow] = useState(false)
  const [noProfile, setNoProfile] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [savedIds, setSavedIds] = useState([]) // ids this bill is bookmarked under
  const bookmarked = savedIds.length > 0
  const [bookmarkBusy, setBookmarkBusy] = useState(false)
  const [shareMsg, setShareMsg] = useState('')
  const [assignmentCompleted, setAssignmentCompleted] = useState(false)
  const [markCompleteBusy, setMarkCompleteBusy] = useState(false)
  const assignmentTimerRef = useRef(null)
  const [assignOpen, setAssignOpen] = useState(false)
  const [assignClassrooms, setAssignClassrooms] = useState([])
  const [assignLoading, setAssignLoading] = useState(false)
  const assignRef = useRef(null)
  const [showGoogleAssign, setShowGoogleAssign] = useState(false)
  const [gcrCompleted, setGcrCompleted] = useState(false)
  const [gcrBusy, setGcrBusy] = useState(false)
  // The signed-in user teaches this class: show a note, never submit.
  const [gcrPreview, setGcrPreview] = useState(false)
  const [gcrError, setGcrError] = useState(false)
  // Why the grade didn't reach Google, when it didn't. Kept separate from
  // gcrError: the work IS recorded, so this is a status note, not a failure.
  const [gcrGradeNote, setGcrGradeNote] = useState('')
  const [gcrNeedsSchoolAccount, setGcrNeedsSchoolAccount] = useState(false)
  // The teacher's per-assignment settings. null while loading; auto-submit is
  // assumed until we know otherwise, matching how every assignment behaved
  // before the setting existed.
  const [gcrMeta, setGcrMeta] = useState(null)
  const gcrAutoRef = useRef(false)
  const gassignPendingRef = useRef(false)
  const [fullText, setFullText] = useState(null) // { text, wordCount, version }
  const [fullTextLoading, setFullTextLoading] = useState(false)
  const [fullTextUnavailable, setFullTextUnavailable] = useState(false)
  const [fullTextOpen, setFullTextOpen] = useState(false)
  // The reader's exit is playing (ui/Dialog's pattern): it unmounts when the
  // exit animation ends.
  const [readerClosing, setReaderClosing] = useState(false)
  // Whatever opened the reader ("Read full text", or the Ask section), so
  // focus goes back there; and whether a route change closed it, in which
  // case focus isn't moved at all (it would scroll the new bill).
  const readerOpenerRef = useRef(null)
  const readerResetRef = useRef(false)
  const [showDeletedText, setShowDeletedText] = useState(false)
  const [repsOpen, setRepsOpen] = useState(false)
  // Bumped by the error state's "Try again" to re-run the detail fetch.
  const [detailAttempt, setDetailAttempt] = useState(0)

  // Reset per-bill state whenever the route params change so navigating from
  // Bill A → Bill B doesn't show stale A data for a frame.
  useEffect(() => {
    trackedRef.current = false
    requestedRef.current = null
    setStateRouteId(currentRouteId)
    setAnalysis(passedAnalysis)
    setBill(passedBill)
    setDetail(null)
    setError('')
    setNotFound(false)
    setPersonalizationError(false)
    setPersonalizeSlow(false)
    setNoProfile(false)
    setShareMsg('')
    setSavedIds([])
    setBookmarkBusy(false)
    setHistoryOpen(false)
    setFullText(null)
    setFullTextLoading(false)
    setFullTextUnavailable(false)
    if (fullTextOpen) readerResetRef.current = true
    setFullTextOpen(false)
    setReaderClosing(false)
    setShowDeletedText(false)
    setRepsOpen(false)
    // intentionally excluding passedBill/passedAnalysis — they're read as
    // initial snapshots, not reactive dependencies. Re-running on route
    // param change is what we want.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [congress, type, number, state, session])

  // The full text is long enough to deserve a focused reading surface rather
  // than a nested accordion. Lock page scroll, support Escape, keep keyboard
  // focus inside the dialog, then return focus to the launch button on close.
  useEffect(() => {
    if (!fullTextOpen) return
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    billTextCloseRef.current?.focus()

    function handleReaderKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        setReaderClosing(true)
        return
      }
      if (event.key !== 'Tab' || !billTextDialogRef.current) return
      const focusable = [...billTextDialogRef.current.querySelectorAll(
        'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      )]
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleReaderKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      document.removeEventListener('keydown', handleReaderKeyDown)
      if (readerResetRef.current) {
        readerResetRef.current = false
        return
      }
      const opener = readerOpenerRef.current
      const target = opener?.isConnected && opener !== document.body ? opener : billTextTriggerRef.current
      target?.focus({ preventScroll: true })
    }
  }, [fullTextOpen])

  // Closing plays the exit (faster than the enter, Phase 3 dialog tokens; see
  // ui/Dialog), then unmounts the reader, which returns focus to its trigger
  // through the effect above. A fallback timer closes it if animationend
  // never fires (animations off, element gone).
  useEffect(() => {
    if (!readerClosing) return
    const el = billTextDialogRef.current
    let done = false
    const finish = () => {
      if (done) return
      done = true
      setReaderClosing(false)
      setFullTextOpen(false)
    }
    const onEnd = event => { if (event.target === el) finish() }
    el?.addEventListener('animationend', onEnd)
    const timer = setTimeout(finish, READER_EXIT_FALLBACK_MS)
    return () => {
      el?.removeEventListener('animationend', onEnd)
      clearTimeout(timer)
    }
  }, [readerClosing])

  // The id this bill is saved, assigned and tracked under (the same one its
  // card uses), and the bill it is built from.
  const identityBill = bill?.legiscan_bill_id ? bill : {
    type, number, congress,
    state: bill?.state || bill?.jurisdiction || state,
    session: bill?.session || detail?.session || session,
  }
  const pageBillId = makeBillId(identityBill)

  // Track view_detail interaction once we have analysis (for topic_tag)
  useEffect(() => {
    if (trackedRef.current || !analysis || stateRouteId !== currentRouteId) return
    trackedRef.current = true
    const doTrack = async () => {
      let token = null
      if (user && supabase) {
        const session = await getSessionSafe()
        token = session?.access_token
      }
      trackInteraction(user?.id, token, {
        billId: pageBillId,
        actionType: 'view_detail',
        topicTag: analysis.topic_tag,
      })
    }
    doTrack()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, user, currentRouteId, stateRouteId])

  // Check if bill is bookmarked
  useEffect(() => {
    if (!user) return
    let cancelled = false
    getBookmarks(user.id).then(bms => {
      if (!cancelled) setSavedIds(savedBillIds(bms || [], identityBill))
    })
    return () => { cancelled = true }
    // identityBill is rebuilt every render; pageBillId changes when it does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, pageBillId, currentRouteId])

  // Assignment completion: start timer when page loads with assignment context.
  // Anonymous students need the timer too so the teacher's "avg time" metric
  // reflects their sessions.
  useEffect(() => {
    if (!assignmentId || !assignmentClassroomId) return
    assignmentTimerRef.current = Date.now()
    return () => { assignmentTimerRef.current = null }
  }, [assignmentId, assignmentClassroomId])

  // A teacher who connected Google from inside the assign modal comes back to
  // this same bill carrying ?gassign=1. Record the intent and strip the OAuth
  // params immediately so a refresh doesn't reopen the modal forever.
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (params.get('gassign') !== '1') return
    if (params.get('google') === 'error') showToast(googleErrorMessage(params.get('reason')), 'error')
    else gassignPendingRef.current = true
    params.delete('gassign'); params.delete('google'); params.delete('reason')
    const qs = params.toString()
    window.history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : ''))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Open it only once auth has actually rehydrated. Supabase restores the
  // session asynchronously after the OAuth redirect, so opening on mount raced
  // it and greeted the returning teacher with "Please sign in again" — and it
  // popped the modal for anonymous visitors who happened to hit the URL.
  useEffect(() => {
    if (!gassignPendingRef.current || !user) return
    gassignPendingRef.current = false
    setShowGoogleAssign(true)
  }, [user])

  // Same time-on-task timer for the Google Classroom (?gcr=) flow.
  useEffect(() => {
    if (!gcrAssignmentId) return
    assignmentTimerRef.current = Date.now()
    return () => { assignmentTimerRef.current = null }
  }, [gcrAssignmentId])

  // Load the teacher's settings for this assignment before deciding whether to
  // submit on the student's behalf.
  useEffect(() => {
    if (!gcrAssignmentId) { setGcrMeta(null); return }
    let cancelled = false
    ;(async () => {
      const session = await getSessionSafe()
      const meta = await getGoogleAssignmentMeta(gcrAssignmentId, session?.access_token)
      if (cancelled) return
      setGcrMeta(meta || { autoSubmit: true })
      setGcrPreview(!!meta?.preview)
      if (meta?.completed) setGcrCompleted(true)
    })()
    return () => { cancelled = true }
  }, [gcrAssignmentId, user])

  // Auto-submit a Google Classroom assignment for credit once the student has
  // received the bill (their personalization loaded, or the page settled with no
  // profile). No "I'm done" click required — fires once per visit.
  useEffect(() => {
    if (!gcrAssignmentId || !user || gcrCompleted || gcrBusy || gcrAutoRef.current) return
    // Wait for the teacher's setting rather than racing it — firing first and
    // asking later would hand out automatic credit on an assignment the teacher
    // explicitly set to require a deliberate submit.
    if (!gcrMeta || gcrMeta.autoSubmit === false || gcrMeta.preview) return
    const received = analysis || (!loading && (personalizationError || noProfile))
    if (!received) return
    gcrAutoRef.current = true
    handleGcrComplete()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gcrAssignmentId, user, analysis, loading, personalizationError, noProfile, gcrCompleted, gcrMeta])

  // Close assign dropdown on outside click
  useEffect(() => {
    if (!assignOpen) return
    function handleClick(e) {
      if (assignRef.current && !assignRef.current.contains(e.target)) {
        setAssignOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [assignOpen])

  async function handleAssignOpen() {
    if (assignOpen) { setAssignOpen(false); return }
    setAssignLoading(true)
    setAssignOpen(true)
    try {
      const session = await getSessionSafe()
      const token = session?.access_token
      if (!token) { setAssignLoading(false); return }
      const rooms = await getMyClassrooms(token)
      // Only show classrooms where user is a teacher
      setAssignClassrooms(rooms.filter(r => r.role === 'teacher'))
    } catch {
      setAssignClassrooms([])
    }
    setAssignLoading(false)
  }

  async function handleAssignToClassroom(classroom) {
    const session = await getSessionSafe()
    const token = session?.access_token
    if (!token) return
    try {
      await createAssignment(token, classroom.id, {
        billId: pageBillId,
        billData: { ...bill, analysis },
      })
      showToast(`Assigned to ${classroom.name}`)
      setAssignOpen(false)
    } catch (err) {
      showToast(err.message || 'Failed to assign', 'error')
    }
  }

  // Load the full bill text from our own storage (bill_text_cache + bills
  // table populated by our scrapers). If we don't have it locally, we'll
  // surface a fallback CTA pointing at the authoritative source on
  // Congress.gov or the state legislature. This keeps the reading flow in the
  // app instead of bouncing users out to a third-party site.
  async function handleOpenFullText() {
    readerOpenerRef.current = document.activeElement
    if (fullText || fullTextUnavailable) {
      setFullTextOpen(true)
      return
    }
    // The text for this route only: a response that lands after the student
    // moved to another bill is dropped.
    const routeId = currentRouteIdRef.current
    const isCurrent = () => currentRouteIdRef.current === routeId
    setFullTextOpen(true)
    setFullTextLoading(true)
    setFullTextUnavailable(false)
    try {
      const legiscanId = bill?.legiscan_bill_id
        || new URLSearchParams(window.location.search).get('legiscan_id')
        || ''
      const url = legiscanId
        ? `${API_BASE}/api/bill/${congress}/${type}/${number}/text?legiscan_id=${legiscanId}`
        : `${API_BASE}/api/bill/${congress}/${type}/${number}/text`
      const resp = await fetch(url, { signal: AbortSignal.timeout(15000) })
      if (!isCurrent()) return
      if (resp.ok) {
        const data = await resp.json()
        if (!isCurrent()) return
        if (data?.text) {
          setFullText({ text: data.text, wordCount: data.wordCount || 0, version: data.version || '' })
        } else {
          setFullTextUnavailable(true)
        }
      } else {
        // 404 = no local text available; anything else = transient. Either way
        // we surface the external link as the fallback.
        setFullTextUnavailable(true)
      }
    } catch {
      if (isCurrent()) setFullTextUnavailable(true)
    } finally {
      if (isCurrent()) setFullTextLoading(false)
    }
  }

  async function handleMarkComplete() {
    if (!assignmentId || !assignmentClassroomId || assignmentCompleted || markCompleteBusy) return
    setMarkCompleteBusy(true)
    try {
      const elapsed = assignmentTimerRef.current
        ? Math.round((Date.now() - assignmentTimerRef.current) / 1000)
        : null
      if (user) {
        const session = await getSessionSafe()
        const token = session?.access_token
        if (!token) {
          showToast('Please sign in to mark this complete', 'error')
          return
        }
        await markComplete(token, assignmentClassroomId, assignmentId, elapsed)
      } else {
        // Anonymous student: the join-anon flow already created a member row
        // keyed on the localStorage anonymous_id, so the server can attribute
        // this completion back to the teacher's roster.
        await markCompleteAnon(assignmentClassroomId, assignmentId, elapsed)
      }
      setAssignmentCompleted(true)
      showToast('Assignment marked done — your teacher can see it')
    } catch (err) {
      showToast(err.message || 'Could not mark assignment done', 'error')
    } finally {
      setMarkCompleteBusy(false)
    }
  }

  // Student arrived from a Google Classroom assignment link and isn't signed in
  // yet. Stash where they are so we can bring them back after the one-tap Google
  // sign-in (which redirects to the app root).
  async function handleGoogleSignInForCredit() {
    try { sessionStorage.setItem('ck_return_to', location.pathname + location.search) } catch {}
    await signInWithGoogle()
  }

  async function handleGcrComplete() {
    if (!gcrAssignmentId || gcrBusy || gcrCompleted || gcrPreview) return
    setGcrBusy(true)
    setGcrError(false)
    try {
      const session = await getSessionSafe()
      const token = session?.access_token
      if (!token) { showToast('Please sign in first', 'error'); setGcrBusy(false); return }
      const elapsed = assignmentTimerRef.current
        ? Math.round((Date.now() - assignmentTimerRef.current) / 1000)
        : null
      const res = await completeGoogleAssignment(token, gcrAssignmentId, elapsed)
      if (res.preview) { setGcrPreview(true); return }
      setGcrCompleted(true)
      if (res.graded) {
        setGcrGradeNote('')
        setGcrNeedsSchoolAccount(false)
        showToast('Submitted! Your grade is in Google Classroom.')
      } else {
        // "Your grade will sync shortly" was a lie when the real problem was a
        // personal Gmail that isn't on the class roster — nothing would ever
        // sync. Say which case it is, and keep it on screen rather than in a
        // toast the student can miss.
        const note = gradeReasonMessage(res.gradeReason)
        setGcrGradeNote(note)
        setGcrNeedsSchoolAccount(!!res.studentActionable)
        showToast(note, res.studentActionable ? 'error' : 'success')
      }
    } catch (err) {
      setGcrError(true)
      showToast(err.message || 'Could not submit for credit', 'error')
    } finally {
      setGcrBusy(false)
    }
  }

  // Fetch bill detail when route params change. Guarded by a cancelled flag
  // so that if the user navigates away (or to a different bill) mid-fetch we
  // drop the stale response on the floor instead of calling setState on an
  // unmounted component or overwriting the new bill's data.
  useEffect(() => {
    let cancelled = false
    async function run() {
      setLoading(true)
      try {
        const url = billDetailUrl({
          congress, state: isStateRoute ? state : undefined, session, type, number,
          legiscanId: passedBill?.legiscan_bill_id
            || new URLSearchParams(window.location.search).get('legiscan_id')
            || '',
        })
        // Bounded (billRequest.js) like the full-text fetch: personalization waits for this
        // request to settle (it carries the stored stage), so a request that
        // never answers would leave the spinner up forever. A timeout lands
        // in the catch below, loading ends, and personalization goes ahead
        // with the bill already on screen. The error message only replaces
        // the page when there's no bill to show (see `error && !bill`).
        const resp = await fetchBillDetail(url)
        if (cancelled) return
        if (resp.ok) {
          const data = await resp.json()
          if (cancelled) return
          setDetail(data.bill || data)
          // /states/ct/sb/89 (no session) resolves to the latest session's
          // bill; move to its full URL so it can be shared and indexed.
          if (isStateRoute && !session && data.bill?.session) {
            const full = billHref({ ...data.bill, state: data.bill.state || state, isStateBill: true })
            if (full.startsWith('/states/')) navigate(`${full}${window.location.hash}`, { replace: true, state: location.state })
          }
          // A stored state bill reached at /bill/0/<type>/<n>?legiscan_id=...
          // moves to its clean /states/... URL (same page, no reload).
          const canonicalPath = data.bill?.canonicalPath
          if (!isStateRoute && typeof canonicalPath === 'string' && canonicalPath.startsWith('/states/')) {
            navigate(`${canonicalPath}${window.location.hash}`, { replace: true, state: location.state })
          }
          // Functional update: the /states/ct/sb/89 → /states/ct/2026/sb/89
          // redirect re-runs the reset effect above, which puts `bill` back
          // to null after this closure captured the old value, so a plain
          // `!bill` check skipped setting it and the Ask button stayed
          // hidden until a reload.
          if (data.bill) {
            const b = data.bill
            // A bill passed in from search or the feed keeps its fields, but
            // takes the detail payload's stored stage (billWithDetailStage).
            setBill(prev => prev ? billWithDetailStage(prev, b) : {
              congress: b.congress,
              type: b.type,
              number: b.number,
              title: b.title,
              originChamber: b.originChamber,
              latestAction: b.latestAction?.text || 'No recent action',
              latestActionDate: b.latestAction?.actionDate || '',
              url: b.url,
              legiscan_bill_id: b.legiscan_bill_id,
              state: b.state,
              session: b.session,
              isStateBill: b.state && b.state !== 'US',
              statusStage: b.statusStage,
            })
          }
        } else {
          setNotFound(resp.status === 404)
          setError('Could not load bill details.')
        }
      } catch (err) {
        if (!cancelled) setError(err?.name === 'TimeoutError' ? 'Bill details took too long to load. Try again in a moment.' : 'Network error loading bill details.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    run()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [congress, type, number, state, session, detailAttempt])

  function retryDetail() {
    setError('')
    setNotFound(false)
    applyRouteMeta(routeMeta(window.location.pathname))
    setLoading(true)
    setDetailAttempt(n => n + 1)
  }

  // Personalization. QA saw "Personalizing this bill for you..." for 45+
  // seconds on HR 2347's first load. Two causes: a request had no retry and
  // only gave up after 30s, and if sign-in finished while it was in flight,
  // the effect's cleanup dropped its response while requestedRef stopped the
  // re-run from asking again, so the spinner never ended. Now a request is
  // tied to the route (currentRouteIdRef) instead of an effect run: a
  // response for the bill on screen is always used. Each attempt has its own
  // timeout, a timeout or server error gets one retry, a "still working" note
  // shows after a few seconds, and a failure ends in a message with a retry.
  async function requestPersonalization(billArg, routeId) {
    const isCurrent = () => currentRouteIdRef.current === routeId
    // A profile lookup that waits on the network can't hold the page hostage.
    const profile = await Promise.race([
      resolveProfile(user, isPersonalizable),
      new Promise(r => setTimeout(() => r(isPersonalizable(readCachedProfile()) ? readCachedProfile() : null), PROFILE_LOOKUP_TIMEOUT_MS)),
    ])
    if (!isCurrent()) return
    if (!profile) {
      setNoProfile(true)
      // Let the effect ask again once the student signs in.
      requestedRef.current = null
      return
    }
    setNoProfile(false)
    setPersonalizationError(false)
    setPersonalizeSlow(false)
    const slowTimer = setTimeout(() => { if (isCurrent()) setPersonalizeSlow(true) }, PERSONALIZE_SLOW_MS)
    try {
      for (let attempt = 0; attempt < PERSONALIZE_ATTEMPTS; attempt++) {
        try {
          const resp = await fetch(`${API_BASE}/api/personalize`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // A state number repeats each session, and a passed-in bill may lack one.
            body: JSON.stringify({ bill: { ...billArg, session: [billArg.session, detail?.session, session].find(s => s && typeof s === 'string') }, profile }),
            signal: AbortSignal.timeout(PERSONALIZE_ATTEMPT_TIMEOUT_MS),
          })
          if (!isCurrent()) return
          if (resp.ok) {
            const data = await resp.json()
            if (!isCurrent()) return
            if (data.analysis) { setAnalysis(data.analysis); return }
            break // an answer without an analysis won't improve on a retry
          }
          // Client errors won't change on a retry; server errors and rate
          // limits might.
          if (resp.status < 500 && resp.status !== 429) break
        } catch {
          if (!isCurrent()) return
          // Timeout or network error: retry once.
        }
        if (attempt + 1 < PERSONALIZE_ATTEMPTS) await new Promise(r => setTimeout(r, 800))
      }
      if (isCurrent()) setPersonalizationError(true)
    } finally {
      clearTimeout(slowTimer)
      if (isCurrent()) setPersonalizeSlow(false)
    }
  }

  // Ask for personalization once bill data loads.
  useEffect(() => {
    if (!bill || analysis || stateRouteId !== currentRouteId) return
    // Abort if the loaded bill doesn't match the current route — can happen
    // mid-navigation before the route-param effect has reset bill state.
    // Compare on the Congress (type/number/congress) axis, not makeBillId,
    // because LegiScan-backed bills return `ls-<id>` from makeBillId while
    // the route only carries Congress params — they'd never match and the
    // fetch would silently never fire. This used to strand classroom
    // students on an endless "Personalizing this bill for you..." spinner.
    const billCongressId = makeCongressBillId(
      bill.type ?? bill.bill_type,
      bill.number ?? bill.bill_number,
      bill.congress,
    )
    if (!sameBillId(billCongressId, routeCongressId)) return
    if (requestedRef.current === currentRouteId) return
    // Wait for the detail payload: its stored stage decides the tense the
    // summary is written in, and a bill passed in from search may carry a
    // stage guessed from its latest action. If the detail request fails,
    // loading ends and the bill goes as it is.
    if (!detail && loading) return

    // Nothing usable cached and auth hasn't settled yet: wait. Declaring "no
    // profile" while `user` is still null would prompt a signed-in student to
    // build the profile they already have. The effect re-runs when authLoading
    // flips.
    if (!isPersonalizable(readCachedProfile()) && authLoading) return

    requestedRef.current = currentRouteId
    requestPersonalization(billWithDetailStage(bill, detail), currentRouteId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bill, detail, loading, analysis, currentRouteId, stateRouteId, user, authLoading])

  // Manual retry handler used by the "Try again" button in the UI.
  function retryPersonalization() {
    if (!bill) return
    requestedRef.current = currentRouteIdRef.current
    requestPersonalization(billWithDetailStage(bill, detail), currentRouteIdRef.current)
  }

  // Mobile resilience: if the app was backgrounded while a personalization
  // request was in-flight, the JS execution pauses and the response may be
  // lost. On resume, retry if we still have no analysis and no error.
  useEffect(() => {
    function onResume() {
      if (!bill || analysis || personalizationError || noProfile) return
      retryPersonalization()
    }
    window.addEventListener('ck:app-resumed', onResume)
    return () => window.removeEventListener('ck:app-resumed', onResume)
  }, [bill, analysis, personalizationError, noProfile])

  const topicClass = styles[TOPIC_CLASS[analysis?.topic_tag] || 'topic_other']
  // The teacher asked students to submit deliberately rather than being graded
  // the moment the page finishes loading.
  const gcrManual = !!gcrAssignmentId && gcrMeta?.autoSubmit === false

  const displayTitle = bill?.title || detail?.title || `${type.toUpperCase()} ${number}`

  // "CT SB 89 · 2026 Session" for a state bill, "HR 2347 · 119th Congress"
  // federally. The state page read "SB 89 · 0th Congress": it keyed off
  // bill.isStateBill, which is unset until the bill loads (and on some
  // payloads), while the route already says it's a state bill.
  const isStateBillPage = isStateRoute || Boolean(bill?.isStateBill || detail?.isStateBill)
  const headerState = String(state || bill?.state || detail?.state || '').toUpperCase()
  const rawSession = formatSessionYears([bill?.session, detail?.session, session].find(s => s && typeof s === 'string')).trim()
  const sessionLabel = !rawSession ? ''
    : /session|assembly|legislature|general court/i.test(rawSession) ? rawSession
    : `${rawSession.replace(/-/g, '–')} Session`
  // The latest action from whichever copy has it. The state page lost the
  // line when the bill object came without one (QA, CT SB 89).
  const headerAction = (bill?.latestAction && bill.latestAction !== 'No recent action')
    ? { text: bill.latestAction, date: bill.latestActionDate }
    : (detail?.latestAction?.text ? { text: detail.latestAction.text, date: detail.latestAction.actionDate } : null)
  const billHeaderLabel = isStateBillPage
    ? [`${headerState ? `${headerState} ` : ''}${formatBillNumber(type, number)}`, sessionLabel].filter(Boolean).join(' · ')
    : `${formatBillNumber(type, number)} · ${ordinal(congress)} Congress`

  // A unique <title> and description per bill ("HR 2347: Bipartisan American
  // Affordability and Jobs Act of 2026 | CapitolKey"). Every bill page used
  // to read "CapitolKey". Same text for every reader: nothing from the
  // profile or the personalized summary.
  const metaTitle = bill?.title || detail?.title || ''
  const metaState = isStateRoute ? state : (bill?.isStateBill ? bill?.state : null)
  const metaAction = [bill?.latestAction, detail?.latestAction?.text].find(a => a && a !== 'No recent action') || ''
  useEffect(() => {
    const meta = { type, number, title: metaTitle, state: metaState, congress: isStateRoute ? null : congress, latestAction: metaAction }
    // og:title / twitter:title and the descriptions follow, so a shared
    // link previews this bill, not the homepage. Nothing to undo on the way
    // out: App sets the next page's tags, often before this page unmounts.
    setPageMeta({ title: billPageTitle(meta), description: billPageDescription(meta) })
  }, [type, number, metaTitle, metaState, congress, isStateRoute, metaAction])
  // We have no such bill: nothing here to index.
  const noRecord = notFound && !bill
  useEffect(() => {
    if (noRecord) applyRouteMeta({ ...routeMeta(window.location.pathname), canonical: null, noindex: true })
  }, [noRecord])

  // Sponsors. The API now returns a display-ready `name` plus the pieces that
  // identify the seat, so the page no longer stitches a name out of
  // firstName/lastName and renders "(D-)" when the source has no state on the
  // record — or, on federal bills, shows nothing at all because we never asked
  // Congress.gov for the sponsor in the first place.
  const allSponsors = detail?.sponsors || []
  const leadSponsors = allSponsors.filter(s => s.isPrimary)
  // Older payloads had no isPrimary flag; treat the first entry as the lead.
  const shownSponsors = leadSponsors.length ? leadSponsors : allSponsors.slice(0, 1)
  const sponsorLine = shownSponsors.map(s => {
    const name = s.name || `${s.firstName || ''} ${s.lastName || ''}`.trim()
    if (!name) return ''
    // A committee has no party or district. Federal districts are bare
    // numbers and need the state to mean anything ("CO-3"); state districts
    // already carry their own chamber prefix ("SD-005"), so they stand alone.
    const district = /^\d+$/.test(String(s.district || ''))
      ? [s.state, s.district].filter(Boolean).join('-')
      : (s.district || s.state || '')
    const seat = [s.party, district].filter(Boolean).join('-')
    const title = s.role ? `${s.role}. ` : ''
    return seat ? `${title}${name} (${seat})` : `${title}${name}`
  }).filter(Boolean).join(', ')
  // The bill's own page, as the API gave it. API-style URLs (api.congress.gov)
  // aren't pages a student can read. No URL is guessed here: the old fallback
  // built a LegiScan address from this year's date and a congress.gov search,
  // and a link the source didn't give us is a link we can't vouch for.
  const rawUrl = passedBill?.url || detail?.url || ''
  const isApiUrl = rawUrl.includes('api.congress.gov') || rawUrl.includes('api.legiscan.com')
  const givenUrl = (rawUrl && !isApiUrl) ? rawUrl : null
  // congress.gov's page for a federal bill (congressGovUrl maps the eight
  // federal types exactly and returns null for anything else).
  const federalPage = isStateBillPage ? null : congressGovUrl(congress, type, number)

  // Where the reader's "Original" link goes. The bill's landing page is NOT
  // that place: congress.gov opens on the Summary tab and LegiScan on an
  // overview. The API hands us a URL that opens on the document itself —
  // congress.gov's /text tab federally, and the state legislature's own copy
  // of the bill for state bills.
  const billTextUrl = detail?.textUrl
    || (isStateBillPage ? givenUrl : (congressGovTextUrl(congress, type, number) || givenUrl))
    || null

  // Official sources, named by the site each URL is on (Congress.gov, the
  // state legislature, or a data provider such as LegiScan).
  const sourceStateCode = isStateBillPage ? headerState : ''
  // The reader's link, named by its site: a data provider is never called the
  // original source.
  const readerSource = billTextUrl ? describeSource(billTextUrl, { stateCode: sourceStateCode }) : null
  const sources = billSources([federalPage, givenUrl, detail?.textUrl], { stateCode: sourceStateCode })
  // Where "read the full summary" and the empty summary point: the bill's own
  // page when we have one.
  const billPageSource = billSources([federalPage, givenUrl], { stateCode: sourceStateCode })[0]
    || sources[0] || null
  // Where an Ask answer's quote links: the bill's official text, else its
  // official page (Congress.gov or the legislature, never a data provider).
  // None: BillQA opens the in-app reader instead.
  const quoteSource = [readerSource, billPageSource].find(source => source?.kind === 'official') || null
  const civicActions = analysis?.civic_actions?.filter(action => !isReadBillAction(action)) || []
  const fullTextBlocks = fullText ? formatBillText(fullText.text) : []
  // Congress marks a whole provision as removed; states strike words inside an
  // otherwise current sentence. Both feed the same reader toggle.
  const billTextHasDeletions = fullTextBlocks.some(block => (
    block.deleted || block.runs?.some(run => run.struck)
  ))
  const visibleFullTextBlocks = fullTextBlocks.filter(block => (
    block.type !== 'metadata' && (showDeletedText || !block.deleted)
  ))

  // What the dots and outcome labels need to tell "passed both chambers"
  // from "passed in different versions" (src/lib/billStage.js amendedStage).
  // The text version only comes from the detail payload.
  const stageVersions = detail?.textVersion
    ? { textVersion: detail.textVersion, latestAction: detail.latestAction?.text ?? detail.latestAction }
    : null
  // A federal bill whose Congress ended without it becoming law.
  const endedStatus = isStateBillPage ? null : endedCongressStatus({
    congress: detail?.congress || bill?.congress || congress,
    type: detail?.type || type,
    stage: detail?.statusStage || bill?.statusStage,
    textVersion: detail?.textVersion,
    // LegiScan's short status ("Engrossed") can stand in for the latest
    // action, so the newest history entry goes along.
    latestAction: [detail?.history?.slice(-1)[0]?.action, detail?.latestAction?.text, headerAction?.text].filter(Boolean).join(' '),
  })
  const outcomes = endedStatus?.outcomes || outcomeLabels(detail?.statusStage || bill?.statusStage, stageVersions)

  // "What this bill does" for every visitor, profile or not: a few sentences
  // of the official summary the detail API already sends. Personalization
  // needs a profile, so before this a signed-out visitor saw no plain-language
  // text about the bill at all.
  const summaryTitle = detail?.title || bill?.title || ''
  const officialSummary = useMemo(
    () => (detail ? officialSummaryExcerpt(detail.description, { title: summaryTitle }) : null),
    [detail, summaryTitle],
  )

  // Skeletons with the Phase 3 timing: the whole page on a deep link (no bill
  // yet), the summary card when the bill came from the feed.
  const pageSkeleton = useSkeletonTiming(loading && !bill && !error)
  // Only when the bill is already on screen (tapped in the feed): a deep link
  // has the page skeleton above, and two timers would end a frame apart.
  const summarySkeleton = useSkeletonTiming(loading && !detail && Boolean(bill))

  if (pageSkeleton.pending) {
    // Mirrors the page: back link, bill number, title, status line, then the
    // summary and progress cards. Space is held from the first frame; the
    // shimmer itself waits 150ms (useSkeletonTiming).
    return (
      <main className={styles.page} aria-busy="true" aria-label="Loading bill">
        <div className={`${styles.container} ${pageSkeleton.visible ? '' : styles.skeletonWaiting}`} aria-hidden="true">
          <Skeleton width="140px" height="var(--control-md)" className={styles.skeletonBack} />
          <div className={styles.header}>
            <Skeleton width="92%" height="var(--leading-2xl)" className={styles.skeletonTitleLine} />
            <Skeleton width="70%" height="var(--leading-2xl)" className={styles.skeletonTitleLine} />
            <Skeleton width="60%" className={styles.skeletonStatus} />
            <Skeleton width="45%" className={styles.skeletonMeta} />
          </div>
          <OfficialSummarySkeleton />
          <ProgressSkeleton />
        </div>
      </main>
    )
  }

  if (error && !bill) {
    return (
      <main className={styles.page}>
        <div className={styles.container}>
          <ErrorState
            headingLevel={1}
            title={noRecord ? 'Bill not found' : 'This bill didn’t load'}
            body={noRecord
              ? 'We don’t have this bill. The number may be mistyped, or the bill may be too new.'
              : error}
            onRetry={retryDetail}
          />
          <div className={styles.errorBack}>
            <Button variant="quiet" iconStart="arrowLeft" onClick={() => navigate(returnTo)}>
              Go back
            </Button>
          </div>
        </div>
      </main>
    )
  }

  return (
    <main className={styles.page}>
      <div className={styles.container}>
        {/* Named for where it goes: a card on Home, a topic page or Search
            passes its own page as returnTo. */}
        <Button variant="quiet" iconStart="arrowLeft" className={styles.backBtn} onClick={() => navigate(returnTo)}>
          {returnTo.startsWith('/results') ? 'Back to results' : 'Back'}
        </Button>

        {gcrAssignmentId && (
          <div className={styles.assignmentBanner}>
            <div className={styles.assignmentBannerMain}>
              <span className={styles.assignmentBannerText}>
                {gcrCompleted && <Icon name="check" size={16} className={styles.bannerCheck} />}
                {gcrPreview
                  ? 'You’re previewing this assignment as the teacher. Students who open this link get credit; you won’t be recorded.'
                  : gcrCompleted
                  ? (gcrGradeNote || 'Submitted for credit in Google Classroom')
                  : !user
                    ? 'This is your Google Classroom assignment. Sign in with your school Google account to get credit.'
                    : gcrError
                      ? 'We could not submit your credit automatically.'
                      : gcrBusy
                        ? 'Submitting for credit...'
                        : gcrManual
                          ? 'This is your Google Classroom assignment. Read it, then submit for credit when you are done.'
                          : 'This is your Google Classroom assignment. We submit it for credit automatically as you read.'}
              </span>
              {!gcrCompleted && !gcrPreview && (!user ? (
                <Button variant="primary" className={styles.markCompleteBtn} onClick={handleGoogleSignInForCredit}>
                  Sign in with Google
                </Button>
              ) : (gcrError || gcrManual) ? (
                <Button
                  variant="primary"
                  className={styles.markCompleteBtn}
                  onClick={handleGcrComplete}
                  loading={gcrBusy}
                >
                  Submit for credit
                </Button>
              ) : null)}
              {/* The one failure the student can fix themselves: they're signed
                  in with an account that isn't on the Google Classroom roster.
                  Re-running Google sign-in lets them pick the school one. */}
              {gcrCompleted && gcrNeedsSchoolAccount && (
                <Button variant="secondary" className={styles.markCompleteBtn} onClick={handleGoogleSignInForCredit}>
                  Switch Google account
                </Button>
              )}
            </div>
          </div>
        )}

        {showGoogleAssign && bill && (
          <GoogleAssignModal
            bill={{
              ...bill,
              type: bill.type ?? type,
              number: bill.number ?? number,
              congress: bill.congress ?? (isStateRoute ? undefined : congress),
              state: bill.state ?? (isStateRoute ? state : undefined),
              session: bill.session ?? session,
            }}
            onClose={() => setShowGoogleAssign(false)}
          />
        )}

        {assignmentId && (
          <div className={styles.assignmentBanner}>
            <div className={styles.assignmentBannerMain}>
              <span className={styles.assignmentBannerText}>
                {assignmentCompleted && <Icon name="check" size={16} className={styles.bannerCheck} />}
                {assignmentCompleted
                  ? 'You finished this assignment'
                  : 'Assigned by your class — mark done when you finish reading'}
              </span>
              {!assignmentCompleted && (
                <Button
                  variant="primary"
                  className={styles.markCompleteBtn}
                  onClick={handleMarkComplete}
                  loading={markCompleteBusy}
                  title="Tells your teacher you've read the bill"
                >
                  Mark assignment done
                </Button>
              )}
            </div>
            {assignmentInstructions && (
              <p className={styles.assignmentBannerInstructions}>
                <strong>Your teacher's note:</strong> {assignmentInstructions}
              </p>
            )}
          </div>
        )}

        <div className={styles.header}>
          <h1 className={styles.title}>{displayTitle}</h1>
          {headerAction && (() => {
            // A future date is an effective date or a scheduled event, not the last action.
            const action = describeLatestAction(headerAction.text, headerAction.date)
            return (
              <p className={styles.action}>
                <span className={styles.actionLabel}>{action.label}:</span> {action.text}
                {action.date && <> · <span className={styles.date}><BillDate value={action.date} /></span></>}
              </p>
            )
          })()}
          {/* Which bill, after the title rather than as a label over it. The
              chamber stays neutral: no House red or Senate blue here. */}
          <div className={styles.headerMeta}>
            <span className={styles.billId}>
              {billHeaderLabel}
            </span>
            <Tag tone="neutral">
              {bill?.originChamber || detail?.originChamber || (isStateBillPage ? 'State' : 'Congress')}
            </Tag>
            {analysis && (
              <Tag tone="navy" className={topicClass}>
                {analysis.topic_tag}
              </Tag>
            )}
          </div>
        </div>

        {/* What this bill does: the official summary, no profile needed.
            While the detail request loads (a bill tapped in the feed), the
            summary card and, when the bill has a stage, the progress card
            hold their typical space so nothing below jumps. */}
        {summarySkeleton.pending ? (
          <>
            <OfficialSummarySkeleton
              visible={summarySkeleton.visible}
              role="status"
              aria-label="Loading the official summary"
            />
            {stageToDot(bill?.statusStage) > 0 && (
              <ProgressSkeleton className={summarySkeleton.visible ? '' : styles.skeletonWaiting} />
            )}
          </>
        ) : error && !detail ? (
          <ErrorState
            title="The bill’s details didn’t load"
            body={error}
            onRetry={retryDetail}
            className={styles.inlineError}
          />
        ) : detail ? (
          <OfficialSummary
            summary={officialSummary}
            isStateBill={isStateBillPage}
            source={billPageSource}
          />
        ) : null}

        {/* Bill progress timeline. LegiScan event IDs → 1..5 dot position.
            Event IDs are not ordinal (6 is Failed, not "after 5"), so the
            mapping is explicit. Vetoed/failed/signed share dot 5 with a
            label that reflects the terminal state. */}
        {/* Waits for the summary skeleton to go (it can hold 300ms after the
            details arrive), so the progress skeleton and this card swap in
            the same frame instead of stacking. */}
        {!summarySkeleton.pending && stageToDot(detail?.statusStage) > 0 && (() => {
          const current = stageToDot(detail.statusStage)
          const labels = stageLabels(detail.statusStage, detail.originChamber || type, stageVersions)
          const eventToStage = {
            1: 1, // Introduced
            9: 2, // Referred to committee
            2: 3, // Engrossed / passed one chamber
            3: 4, // Enrolled / passed both
            4: 4, // Passed
            5: 5, // Vetoed
            6: 5, // Failed
            7: 5, // Override → enacted
            8: 5, // Signed / chaptered
          }
          const currentDate = detail.progress?.find(p => eventToStage[p.event] === current)?.date
          return (
            <Card as="section" variant="ruled" className={styles.progressSection} aria-labelledby="bill-progress-heading">
              <h2 id="bill-progress-heading" className={styles.sectionHeading}>Bill progress</h2>
              <ol className={styles.progressBar}>
                {labels.map((label, i) => {
                  const stage = i + 1
                  const reached = current >= stage
                  const isCurrent = current === stage
                  const progressDate = detail.progress?.find(p => eventToStage[p.event] === stage)?.date
                  return (
                    <li
                      key={label}
                      className={`${styles.progressStep} ${reached ? styles.progressReached : ''} ${isCurrent ? styles.progressCurrent : ''}`}
                      aria-current={isCurrent ? 'step' : undefined}
                    >
                      <span className={styles.progressDot} aria-hidden="true" />
                      {i < 4 && <span className={styles.progressLine} aria-hidden="true" />}
                      <span className={styles.progressLabel}>{label}</span>
                      {reached && progressDate && (
                        <span className={styles.progressDate}><BillDate value={progressDate} /></span>
                      )}
                    </li>
                  )
                })}
              </ol>
              {/* Phones: one line naming the current stage under the dots;
                  the per-step labels above are visually hidden there
                  (still read by screen readers), since five of them can't
                  fit 390px without wrapping or colliding. */}
              <p className={styles.progressNow} aria-hidden="true">
                {labels[current - 1]}
                {currentDate && <> · <BillDate value={currentDate} /></>}
              </p>
              {/* Passed in different versions (HR 2347): say who still has
                  to agree, so "Passed both" doesn't read as "at the
                  President". The sentence comes from the API (stageNote). */}
              {(endedStatus || detail.stageNote) && (
                <p className={styles.stageNote}>{endedStatus?.label || detail.stageNote}</p>
              )}

            {detail.history?.length > 0 && (
              <>
                <Button
                  variant="quiet"
                  block
                  iconEnd={historyOpen ? 'chevronUp' : 'chevronDown'}
                  className={styles.historyToggle}
                  onClick={() => setHistoryOpen(o => !o)}
                  aria-expanded={historyOpen}
                >
                  {historyOpen ? 'Hide history' : `Show full history (${detail.history.length})`}
                </Button>

                {historyOpen && (
                  <div className={styles.historyTimeline}>
                    {detail.history.slice().reverse().slice(0, 20).map((h, i) => (
                      <div key={i} className={`${styles.historyItem} ${h.importance ? styles.historyMajor : ''}`}>
                        <div className={styles.historyDot} />
                        <div className={styles.historyContent}>
                          <span className={styles.historyDate}><BillDate value={h.date} />{h.chamber ? ` · ${h.chamber}` : ''}</span>
                          <span className={styles.historyAction}>{h.action}</span>
                        </div>
                      </div>
                    ))}
                    {detail.history.length > 20 && billPageSource && (
                      <OfficialLink href={billPageSource.href} variant="quiet" className={styles.historyMore}>
                        All {detail.history.length} actions on {billPageSource.label}
                      </OfficialLink>
                    )}
                  </div>
                )}
              </>
            )}
          </Card>
          )
        })()}

        {/* What it means for you: the personalized analysis, or what stands
            in for it. Everything above works without a profile; this is the
            additive part. */}
        <Card as="section" variant="ruled" className={styles.meaningSection} aria-labelledby="meaning-heading">
          <h2 id="meaning-heading" className={styles.sectionHeading}>What it means for you</h2>
          {analysis ? (
            <>
              <p className={styles.headline}>{analysis.headline}</p>

              <div className={styles.relevanceRow}>
                <div className={styles.relevanceBar} aria-hidden="true">
                  <div
                    className={`${styles.relevanceFill} ${styles[relevanceClass(analysis.relevance)]}`}
                    style={{ width: `${Math.round((analysis.relevance / 10) * 100)}%` }}
                  />
                </div>
                <span className={`${styles.relevanceLabel} ${styles[relevanceClass(analysis.relevance)]}`}>
                  {relevanceTone(analysis.relevance).label}
                  {' '}<span className={styles.relevanceScore}>({analysis.relevance}/10)</span>
                </span>
              </div>

              <p className={styles.summary}>{analysis.summary}</p>

              <div className={styles.scenarios}>
                <div className={styles.scenario}>
                  <h3 className={styles.scenarioLabel}>{outcomes.passes}</h3>
                  <p>{analysis.if_it_passes}</p>
                </div>
                <div className={styles.scenario}>
                  <h3 className={styles.scenarioLabel}>{outcomes.fails}</h3>
                  <p>{analysis.if_it_fails}</p>
                </div>
              </div>

              {civicActions.length > 0 && (
                <div className={styles.actionsSection}>
                  <h3 className={styles.actionsHeading}>Take action</h3>
                  <div className={styles.actionsGrid}>
                    {civicActions.map((a, i) => {
                      // A "find your rep" link is answered in-app rather than
                      // handed off: we know the student's state, and the panel
                      // can name the actual member from their ZIP. The URL is
                      // dropped from the prose (along with the "at"/"via" that
                      // introduced it) and replaced by the button below.
                      const parts = splitActionText(a.how)
                      const hasFinder = parts.some(p => p.href && isRepFinderUrl(p.href))
                      const shown = hasFinder
                        ? dropLinks(parts, isRepFinderUrl)
                        : dropLinks(parts, () => false)
                      return (
                      <div key={i} className={styles.actionCard}>
                        <div className={styles.actionTitle}>{a.action}</div>
                        <p className={styles.actionHow}>{
                          shown.map((part, j) =>
                            part.href
                              ? <span key={j}><a href={part.href} target="_blank" rel="noopener noreferrer" className={styles.actionLink}>{part.text}</a>{part.trailing}</span>
                              : part.text
                          )
                        }</p>
                        <div className={styles.actionMeta}>
                          {hasFinder && (
                            <Button variant="secondary" iconEnd="arrowRight" className={styles.actionRepBtn} onClick={() => setRepsOpen(true)}>
                              Contact your lawmakers
                            </Button>
                          )}
                          {a.time && <span className={styles.actionTime}>~{a.time}</span>}
                        </div>
                      </div>
                      )
                    })}
                  </div>
                </div>
              )}

              <p className={styles.sourceAttribution}>
                Powered by AI analysis of {analysis.sources?.length > 0
                  ? analysis.sources.join(' and ')
                  : 'bill data from our database'}
              </p>
            </>
          ) : personalizationError ? (
            <div className={styles.meaningState} role="status">
              <p>
                We couldn&apos;t write your personal summary just now. Everything
                else on this page works without it.
              </p>
              <Button
                variant="secondary"
                iconStart="refresh"
                className={styles.meaningAction}
                onClick={() => retryPersonalization()}
              >
                Try again
              </Button>
            </div>
          ) : noProfile ? (
            <div className={styles.meaningState}>
              <p className={styles.meaningPrompt}>From your state, age and interests.</p>
              {/* One primary per view: an assignment banner's button outranks this. */}
              <Button
                variant={assignmentId || gcrAssignmentId ? 'secondary' : 'primary'}
                className={styles.meaningAction}
                onClick={() => navigate('/profile', {
                  state: {
                    returnTo: location.pathname,
                    returnState: {
                      bill: bill || passedBill,
                      returnTo,
                      assignment: assignmentId,
                      classroom: assignmentClassroomId,
                      assignmentInstructions,
                    },
                  },
                })}
              >
                Complete your profile
              </Button>
            </div>
          ) : (
            <div className={styles.meaningPending} role="status">
              <Skeleton width="80%" height="var(--leading-md)" />
              <Skeleton lines={3} />
              <p className={styles.meaningPendingNote}>
                {personalizeSlow
                  ? 'Still working on your personal summary. Long bills take a little longer.'
                  : 'Personalizing this bill for you…'}
              </p>
            </div>
          )}
        </Card>

        {/* Follow-up questions. Works without a profile or a finished
            analysis; both just make answers more specific when present.
            Keyed by bill so a new bill starts a new conversation. */}
        {bill && (
          <BillQA
            key={`${state || 'us'}-${session || congress}-${type}-${number}`}
            bill={{
              type: bill.type ?? type,
              number: bill.number ?? number,
              congress: bill.congress ?? (isStateRoute ? undefined : congress),
              state: bill.state ?? state ?? undefined,
              session: bill.session ?? session ?? undefined,
              isStateBill: Boolean(bill.isStateBill || isStateRoute),
              legiscan_bill_id: bill.legiscan_bill_id,
              title: displayTitle,
              originChamber: bill.originChamber || detail?.originChamber,
              latestAction: typeof bill.latestAction === 'string' ? bill.latestAction : bill.latestAction?.text,
              latestActionDate: bill.latestActionDate,
              statusStage: detail?.statusStage || bill.statusStage,
            }}
            analysis={analysis}
            user={user}
            onOpenFullText={handleOpenFullText}
            sourceUrl={quoteSource?.href}
            sourceName={quoteSource && (quoteSource.label === 'Congress.gov' ? quoteSource.label : `the ${quoteSource.label}`)}
          />
        )}

        {/* Bill metadata from detail API. A state bill with nothing on file
            (no sponsor, dates or committees) gets no empty card. */}
        {detail && (detail.detailsPending || sponsorLine || detail.cosponsors?.count > 0 || detail.policyArea?.name
          || detail.introducedDate || detail.committees?.names?.length > 0 || detail.committees?.count > 0) && (
          <Card as="section" variant="ruled" className={styles.metaSection} aria-labelledby="bill-details-heading">
            <h2 id="bill-details-heading" className={styles.sectionHeading}>Bill details</h2>
            <dl className={styles.metaGrid}>
              {sponsorLine && (
                <div className={styles.metaItem}>
                  <dt className={styles.metaLabel}>
                    {leadSponsors.length > 1 ? 'Sponsors' : 'Sponsor'}
                  </dt>
                  <dd className={styles.metaValue}>{sponsorLine}</dd>
                </div>
              )}
              {detail.cosponsors?.count > 0 && (
                <div className={styles.metaItem}>
                  <dt className={styles.metaLabel}>Cosponsors</dt>
                  <dd className={styles.metaValue}>{detail.cosponsors.count}</dd>
                </div>
              )}
              {detail.policyArea?.name && (
                <div className={styles.metaItem}>
                  <dt className={styles.metaLabel}>Policy area</dt>
                  <dd className={styles.metaValue}>{detail.policyArea.name}</dd>
                </div>
              )}
              {detail.introducedDate && (
                <div className={styles.metaItem}>
                  <dt className={styles.metaLabel}>Introduced</dt>
                  <dd className={styles.metaValue}><BillDate value={detail.introducedDate} /></dd>
                </div>
              )}
              {(detail.committees?.names?.length > 0 || detail.committees?.count > 0) && (
                <div className={styles.metaItem}>
                  <dt className={styles.metaLabel}>{(detail.committees.names?.length || detail.committees.count) === 1 ? 'Committee' : 'Committees'}</dt>
                  <dd className={styles.metaValue}>
                    {detail.committees.names?.length
                      ? detail.committees.names.join('; ')
                      : `${detail.committees.count} ${detail.committees.count === 1 ? 'committee' : 'committees'}`}
                  </dd>
                </div>
              )}
            </dl>
            {/* A state bill answered from our stored copy while LegiScan is
                still replying (api/server.js /api/state-bill). */}
            {detail.detailsPending && (
              <p className={styles.sourceNote}>More details are still loading. Refresh in a moment.</p>
            )}
          </Card>
        )}

        {/* Official sources: the bill itself, in-app, and the official record
            on its own site. A data provider (LegiScan, Open States) is named
            as one, never as the legislature. */}
        <Card as="section" variant="ruled" className={styles.sourcesSection} aria-labelledby="sources-heading">
          <h2 id="sources-heading" className={styles.sectionHeading}>Official sources</h2>
          <div className={styles.billTextRow}>
            <span className={styles.billTextIcon} aria-hidden="true">
              <Icon name="document" size={24} />
            </span>
            <div className={styles.billTextCardCopy}>
              <h3 id="bill-text-card-heading" className={styles.billTextHeading}>Read the full bill</h3>
              <p className={styles.billTextDescription}>
                Opens the bill’s text here, when we have a copy.
              </p>
            </div>
            <Button
              ref={billTextTriggerRef}
              variant="secondary"
              iconEnd="arrowRight"
              className={styles.billTextLaunchButton}
              onClick={handleOpenFullText}
              aria-haspopup="dialog"
            >
              Read full text
            </Button>
          </div>
          {sources.length > 0 && (
            <ul className={styles.sourceList}>
              {sources.map(source => (
                <li key={source.href} className={styles.sourceItem}>
                  <OfficialLink href={source.href} className={styles.sourceLink}>
                    {source.label}
                  </OfficialLink>
                  <span className={styles.sourceNote}>
                    {source.kind === 'provider'
                      ? 'Data provider'
                      : source.kind === 'other'
                        ? 'Linked from the bill’s record'
                        : source.href === detail?.textUrl ? 'Official bill text' : 'Official bill page'}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {/* CC BY 4.0 asks for the credit wherever LegiScan data is shown. */}
          {Boolean(detail?.legiscan_bill_id || bill?.legiscan_bill_id) && (
            <p className={styles.sourceNote}>
              Legislative data from LegiScan,{' '}
              <a href="https://legiscan.com" target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>legiscan.com</a>.
            </p>
          )}
        </Card>

        {fullTextOpen && (
          <div
            className={`${styles.billTextBackdrop} ${readerClosing ? styles.billTextClosing : ''}`}
            onMouseDown={event => {
              if (event.target === event.currentTarget) setReaderClosing(true)
            }}
          >
            <section
              ref={billTextDialogRef}
              className={styles.billTextReader}
              role="dialog"
              aria-modal="true"
              aria-labelledby="bill-text-reader-title"
              aria-describedby="bill-text-reader-description"
            >
              <header className={styles.billTextReaderHeader}>
                <div className={styles.billTextReaderTitleGroup}>
                  <h2 id="bill-text-reader-title">Full bill text</h2>
                  <p id="bill-text-reader-description">
                    {displayTitle} · {type.toUpperCase()} {number}
                  </p>
                </div>
                <div className={styles.billTextReaderActions}>
                  {readerSource && (
                    <OfficialLink
                      href={readerSource.href}
                      variant="quiet"
                      inverse
                      className={styles.billTextOriginalButton}
                    >
                      {readerSource.shortLabel}
                    </OfficialLink>
                  )}
                  <IconButton
                    ref={billTextCloseRef}
                    icon="close"
                    variant="quiet"
                    inverse
                    label="Close full bill text reader"
                    onClick={() => setReaderClosing(true)}
                  />
                </div>
              </header>

              <div className={styles.billTextReaderScroll}>
                {fullText ? (
                  <>
                    <div className={styles.billTextReaderMeta}>
                      <span>{fullText.wordCount.toLocaleString()} words</span>
                      {fullText.version && <span>{fullText.version}</span>}
                    </div>

                    {billTextHasDeletions && (
                      <div className={styles.billTextChangeBar}>
                        <div>
                          <strong>{showDeletedText ? 'Showing amendment changes' : 'Showing the current text'}</strong>
                          <span>
                            {showDeletedText
                              ? 'Removed language appears struck through.'
                              : 'Removed language is hidden for easier reading.'}
                          </span>
                        </div>
                        <Button
                          variant="secondary"
                          className={styles.billTextChangeButton}
                          onClick={() => setShowDeletedText(show => !show)}
                          aria-pressed={showDeletedText}
                        >
                          {showDeletedText ? 'Hide removed text' : 'Show removed text'}
                        </Button>
                      </div>
                    )}

                    <article className={styles.billTextBody}>
                      {visibleFullTextBlocks.map((block, index) => (
                        <BillTextBlock key={index} block={block} showDeleted={showDeletedText} styles={styles} />
                      ))}
                      <footer className={styles.billTextEnd}>End of bill text</footer>
                    </article>
                  </>
                ) : fullTextUnavailable ? (
                  <EmptyState
                    icon="document"
                    headingLevel={3}
                    className={styles.billTextUnavailable}
                    title="We don’t have a readable copy yet"
                    body={!readerSource
                      ? 'There is no copy of the bill text to link to yet.'
                      : readerSource.kind === 'provider'
                        ? `Try the bill’s page on ${readerSource.label}, a data provider.`
                        : `Try the bill on ${readerSource.label}.`}
                    action={readerSource && (
                      <OfficialLink href={readerSource.href} variant="primary">
                        Open on {readerSource.label}
                      </OfficialLink>
                    )}
                  />
                ) : (
                  <div className={styles.billTextLoading} role="status">
                    <p className={styles.billTextLoadingNote}>Preparing the bill text…</p>
                    <div className={styles.billTextBody} aria-hidden="true">
                      <Skeleton width="50%" className={styles.billTextLoadingLine} />
                      <Skeleton lines={4} className={styles.billTextLoadingLine} />
                      <Skeleton lines={5} />
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        <div className={styles.footer}>
          <div className={styles.footerActions}>
            {user && (
              <Button
                variant="secondary"
                iconStart={bookmarked ? 'bookmarkFilled' : 'bookmark'}
                loading={bookmarkBusy}
                onClick={async () => {
                  if (bookmarkBusy) return
                  setBookmarkBusy(true)
                  try {
                    if (bookmarked) {
                      const ok = await removeBookmarks(user.id, savedIds)
                      if (ok) { setSavedIds([]); showToast('Bookmark removed') }
                      else { haptic.error(); showToast('Could not remove bookmark', 'error') }
                    } else {
                      const ok = await addBookmark(user.id, pageBillId, { bill: { ...bill }, analysis })
                      if (ok) { haptic.success(); setSavedIds([pageBillId]); showToast('Bill saved to bookmarks') }
                      else { haptic.error(); showToast('Could not save bookmark', 'error') }
                    }
                  } finally { setBookmarkBusy(false) }
                }}
              >
                {bookmarked ? 'Saved' : 'Save'}
              </Button>
            )}
            {/* A copy confirms inline (checkmark + label), not with a toast. */}
            <Button
              variant="secondary"
              iconStart={shareMsg === 'copied' ? 'check' : 'share'}
              onClick={async () => {
                const WEB_ORIGIN = 'https://capitolkey.org'
                const inApp = Boolean(window.Capacitor?.isNativePlatform?.()) || window.location.origin.startsWith('capacitor://')
                const origin = inApp ? WEB_ORIGIN : window.location.origin
                // Clean canonical URL: /states/... for state bills, /bill/... for federal.
                const shareSource = bill || { type, number, congress, state, session, isStateBill: isStateRoute }
                const shareUrl = `${origin}${billHref(shareSource, { canonical: true })}`
                const text = `${displayTitle}: ${analysis?.headline || ''}\n${shareUrl}`
                if (navigator.share) {
                  try { await navigator.share({ title: displayTitle, text, url: shareUrl }) } catch {}
                } else {
                  try {
                    await navigator.clipboard.writeText(text)
                    haptic.success()
                    setShareMsg('copied')
                  } catch { setShareMsg('failed') }
                  setTimeout(() => setShareMsg(''), 2000)
                }
              }}
            >
              <span aria-live="polite">
                {shareMsg === 'copied' ? 'Link copied' : shareMsg === 'failed' ? 'Could not copy' : 'Share'}
              </span>
            </Button>
            <Button
              variant="secondary"
              onClick={() => setRepsOpen(true)}
            >
              Contact lawmakers
            </Button>
            {user && (
              <div className={styles.assignWrapper} ref={assignRef}>
                <Button
                  variant="secondary"
                  onClick={handleAssignOpen}
                  aria-expanded={assignOpen}
                >
                  Assign to class
                </Button>
                {assignOpen && (
                  <div className={styles.assignDropdown}>
                    <button
                      className={styles.assignItem}
                      onClick={() => { setAssignOpen(false); setShowGoogleAssign(true) }}
                    >
                      Assign in Google Classroom
                    </button>
                    {assignLoading ? (
                      <div className={`${styles.assignItem} ${styles.assignItemMuted}`}>Loading your classes...</div>
                    ) : assignClassrooms.length > 0 && (
                      assignClassrooms.map(c => (
                        <button
                          key={c.id}
                          className={styles.assignItem}
                          onClick={() => handleAssignToClassroom(c)}
                        >
                          {c.name}
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Who votes on this bill, and how to reach them. The bill's own
          sponsors are passed through because on a state bill they're the
          named legislators a student can actually contact about it. */}
      {repsOpen && (
        <RepsPanel
          bill={bill || detail || { type, number, congress, state, isStateBill: isStateRoute }}
          sponsors={allSponsors}
          onClose={() => setRepsOpen(false)}
        />
      )}
    </main>
  )
}
