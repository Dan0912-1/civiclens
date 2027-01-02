import { useState, useEffect, useRef, useId } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { readProfileRow, PROFILE_READ_FAILED, commitProfile, normalizeProfileAge } from '../lib/userProfile'
import { phCapture } from '../lib/posthog'
import { US_STATES } from '../lib/usStates'
import AuthModal from '../components/AuthModal.jsx'
import { Button, Chip, ErrorState, Field, Icon, Input, SegmentedControl, Skeleton } from '../components/ui'
import styles from './Profile.module.css'

// The shared list (lib/usStates) less New Hampshire: its legislature's site
// blocks automated access to bill text (the note under the picker says so,
// and api/stateBills.js excludes it). D.C. is now in the picker: the old
// local list left it out, though the API accepts it and About lists D.C. as
// covered.
const PROFILE_STATES = US_STATES.filter(s => s.code !== 'NH')

const STEPS = ['Basics', 'Your situation', 'Your interests']

// Icons come from the id: <Icon name={id} /> (src/components/ui/Icon.jsx).
const INTERESTS = [
  { id: 'education',   label: 'Education' },
  { id: 'environment', label: 'Environment' },
  { id: 'economy',     label: 'Economy & Jobs' },
  { id: 'healthcare',  label: 'Healthcare' },
  { id: 'technology',  label: 'Technology' },
  { id: 'housing',     label: 'Housing' },
  { id: 'immigration', label: 'Immigration' },
  { id: 'civil_rights',label: 'Civil Rights' },
  { id: 'community',   label: 'Community' },
]

// Household options cover both ends of the audience: a 16-year-old living at
// home and a 40-year-old raising kids should each find themselves here. The
// server's VALID_FAMILY whitelist has to match this list.
const FAMILY_OPTIONS = [
  { value: 'independent', label: 'Living independently' },
  { value: 'partner',     label: 'Living with a partner or spouse' },
  { value: 'caregiver',   label: 'Raising kids or caring for family' },
  { value: 'standard',    label: 'Living with parents/guardians' },
  { value: 'low_income',  label: 'Low-income household' },
  { value: 'immigrant',   label: 'Immigrant family' },
  { value: 'foster',      label: 'Foster care / group home' },
]

const EMPLOYMENT_OPTIONS = [
  { value: 'none',          label: 'Not working' },
  { value: 'part_time',     label: 'Part-time' },
  { value: 'full_time',     label: 'Full-time' },
  { value: 'self_employed', label: 'Self-employed' },
  { value: 'retired',       label: 'Retired' },
]

const CAREER_OPTIONS = [
  { value: 'healthcare',     label: 'Healthcare / Medicine' },
  { value: 'education',      label: 'Education / Teaching' },
  { value: 'tech',           label: 'Tech / Engineering' },
  { value: 'business',       label: 'Business / Entrepreneurship' },
  { value: 'arts',           label: 'Arts / Media' },
  { value: 'law',            label: 'Law / Government' },
  { value: 'trades',         label: 'Trades / Construction' },
  { value: 'military',       label: 'Military / Service' },
  { value: 'science',        label: 'Science / Research' },
  { value: 'sports',         label: 'Sports / Athletics' },
  { value: 'undecided',      label: 'Not sure yet' },
]

const SUB_INTERESTS = {
  education:    ['Student loans', 'School safety', 'College access', 'Teacher quality', 'Special ed'],
  environment:  ['Climate change', 'Clean water', 'Wildlife', 'Renewable energy', 'Pollution'],
  economy:      ['Minimum wage', 'Student debt', 'Gig economy', 'Cost of living', 'Small business'],
  healthcare:   ['Mental health', 'Drug costs', 'School health', 'Insurance access', 'Substance abuse'],
  technology:   ['AI & algorithms', 'Data privacy', 'Social media', 'Broadband access', 'Cybersecurity'],
  housing:      ['Rent & affordability', 'Homelessness', 'Tenant rights', 'Public housing', 'Zoning'],
  immigration:  ['DACA & Dreamers', 'Visas', 'Asylum', 'Citizenship', 'Border policy'],
  civil_rights: ['Voting access', 'Police reform', 'Disability rights', 'LGBTQ rights', 'Equal pay'],
  community:    ['National service', 'Food assistance', 'Libraries', 'Rural development', 'Nonprofits'],
}

// COPPA session-lock: if a user fails the age gate, block retries for 24 hours.
// Prevents the "enter 12, get blocked, change to 14" bypass that creates
// documented "actual knowledge" of underage usage.
const COPPA_LOCK_KEY = 'ck_coppa_restricted'
const COPPA_LOCK_TTL = 24 * 60 * 60 * 1000 // 24 hours

function isCoppaLocked() {
  try {
    const raw = localStorage.getItem(COPPA_LOCK_KEY)
    if (!raw) return false
    const { until } = JSON.parse(raw)
    if (Date.now() < until) return true
    localStorage.removeItem(COPPA_LOCK_KEY)
    return false
  } catch {
    return false
  }
}

function setCoppaLock() {
  localStorage.setItem(COPPA_LOCK_KEY, JSON.stringify({ until: Date.now() + COPPA_LOCK_TTL }))
}

function clearCoppaLock() {
  localStorage.removeItem(COPPA_LOCK_KEY)
}


// Whether this device holds a Supabase session (the key getSessionSafe in
// lib/supabase reads). Before auth settles, it tells a returning student
// from a signed-out one, so the sign-in prompt above the card is there from
// the first paint instead of arriving and pushing the card down.
function hasStoredSession() {
  try {
    return Object.keys(localStorage).some(k => k.startsWith('sb-') && k.endsWith('-auth-token'))
  } catch {
    return false
  }
}

function readStoredProfile() {
  const base = {
    state: '',
    age: '',
    grade: '',
    employment: 'none',
    familySituation: [],
    interests: [],
    subInterests: [],
    career: '',
    additionalContext: '',
  }
  const stored = sessionStorage.getItem('civicProfile')
  if (!stored) return base
  let parsed
  try { parsed = JSON.parse(stored) } catch { return base }
  // Backwards-compat migration: hasJob:bool to employment, familySituation:string to array
  const employment = parsed.employment
    ?? (parsed.hasJob === true ? 'part_time' : 'none')
  const familySituation = Array.isArray(parsed.familySituation)
    ? parsed.familySituation
    : (parsed.familySituation ? [parsed.familySituation] : [])
  return normalizeProfileAge({ ...base, ...parsed, employment, familySituation })
}

// An inline error under a group of chips (Field covers single controls).
function GroupError({ id, children }) {
  return (
    <span id={id} className={styles.groupError} role="alert">
      <Icon name="alert" size={16} />
      {children}
    </span>
  )
}

export default function Profile() {
  const navigate = useNavigate()
  const location = useLocation()
  const { user, loading: authLoading } = useAuth()
  const { showToast } = useToast()
  const [step, setStep] = useState(1)
  const returnTo = location.state?.returnTo || null
  const returnState = location.state?.returnState || null
  const isAssignmentReturn = !!returnState?.assignment
  const [coppaLocked, setCoppaLocked] = useState(isCoppaLocked)
  const [profile, setProfile] = useState(readStoredProfile)
  // Field-level errors: { state, age, interests }. Each clears when its
  // field changes.
  const [errors, setErrors] = useState({})
  const [showAuth, setShowAuth] = useState(false)
  // Close the sign-in box once signed in: native Apple sign-in finishes
  // without a page reload. Nav does the same for its own copy.
  useEffect(() => {
    if (user) setShowAuth(false)
  }, [user])
  // The signed-in user whose saved profile has been read into the form.
  const [prefilledFor, setPrefilledFor] = useState(null)
  // The saved profile couldn't be read (timeout, network, RLS). Not the
  // same as "no saved profile": the form stays closed, so Next can't write
  // empty fields over the account copy. Try again bumps loadAttempt.
  const [readFailed, setReadFailed] = useState(false)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [retrying, setRetrying] = useState(false)
  // Failed reads so far. It keys the error state, so a retry that fails
  // again re-announces it (role=alert only speaks when it appears).
  const [failCount, setFailCount] = useState(0)
  const [storedSession] = useState(hasStoredSession)

  const pageRef = useRef(null)
  const headingRef = useRef(null)
  const navRowRef = useRef(null)
  const loadErrorRef = useRef(null)
  const stateRef = useRef(null)
  const ageRef = useRef(null)
  const coppaRef = useRef(null)
  const interestsRef = useRef(null)
  const ids = useId()
  const interestsErrorId = `${ids}-interests-error`
  const coppaId = `${ids}-coppa`

  // Until auth settles we don't know whether there's a saved profile to
  // show, so step 1's fields hold as skeletons (same height) rather than
  // flashing empty and then filling in.
  const prefilling = authLoading || (!!user && prefilledFor !== user.id)

  function update(patch, clear) {
    setProfile(p => ({ ...p, ...patch }))
    if (clear) setErrors(e => (e[clear] ? { ...e, [clear]: undefined } : e))
  }

  function toggleInterest(id) {
    setProfile(prev => ({
      ...prev,
      interests: prev.interests.includes(id)
        ? prev.interests.filter(i => i !== id)
        : [...prev.interests, id],
      // Remove sub-interests for deselected categories
      subInterests: prev.interests.includes(id)
        ? prev.subInterests.filter(si => !(SUB_INTERESTS[id] || []).includes(si))
        : prev.subInterests,
    }))
    setErrors(e => (e.interests ? { ...e, interests: undefined } : e))
  }

  function toggleSubInterest(sub) {
    setProfile(prev => ({
      ...prev,
      subInterests: prev.subInterests.includes(sub)
        ? prev.subInterests.filter(s => s !== sub)
        : [...prev.subInterests, sub]
    }))
  }

  function toggleFamily(value) {
    setProfile(p => ({
      ...p,
      familySituation: p.familySituation.includes(value)
        ? p.familySituation.filter(v => v !== value)
        : [...p.familySituation, value],
    }))
  }

  const ageNum = Number(profile.age)
  const ageValid = profile.age !== '' && !isNaN(ageNum) && Number.isInteger(ageNum) && ageNum > 0 && ageNum <= 99
  const isUnder13 = ageValid && ageNum < 13

  // The COPPA lock is a device-scoped anonymous-bypass deterrent. Once a
  // user is authenticated, it's no longer doing any real work — the
  // server-side Supabase trigger (supabase/add_coppa_age_check.sql) and the
  // POST /api/personalize validator both still reject under-13 profiles,
  // so clearing the local flag for a signed-in user doesn't widen any
  // compliance gap. It does rescue users who tripped the lock by mistake.
  // Also pre-fill the form with any saved profile so returning users don't
  // have to re-enter their data.
  //
  // Keyed on the id, not the user object: AuthContext hands over a new
  // object on every auth event (a token refresh too), and a re-read then
  // could swap a half-done step 2 for the error state, or merge the saved
  // row over unsaved answers.
  const userId = user?.id
  useEffect(() => {
    if (!userId) {
      // Signed out: there's no saved profile to wait on, so no error state.
      setReadFailed(false)
      setRetrying(false)
      return
    }
    let cancelled = false
    clearCoppaLock()
    setCoppaLocked(false)
    ;(async () => {
      const saved = await readProfileRow(userId)
      if (cancelled) return
      setRetrying(false)
      if (saved === PROFILE_READ_FAILED) {
        setReadFailed(true)
        setFailCount(n => n + 1)
        return
      }
      setReadFailed(false)
      if (saved) setProfile(prev => normalizeProfileAge({ ...prev, ...saved }))
      setPrefilledFor(userId)
    })()
    return () => { cancelled = true }
  }, [userId, loadAttempt])

  function retryLoad() {
    setRetrying(true)
    setLoadAttempt(n => n + 1)
  }

  // A retry that failed again remounts the error state (see failCount),
  // which takes Try again with it: put focus back on the new one.
  useEffect(() => {
    if (failCount > 1) loadErrorRef.current?.querySelector('button')?.focus()
  }, [failCount])

  // A retry that worked swaps the error for the form: Try again is gone, so
  // focus goes to the step's heading rather than dropping to the body.
  const wasReadFailed = useRef(false)
  useEffect(() => {
    if (wasReadFailed.current && !readFailed) headingRef.current?.focus({ preventScroll: true })
    wasReadFailed.current = readFailed
  }, [readFailed])

  // On a phone, the on-screen keyboard (or a select's wheel) shrinks the
  // visual viewport. While it's up, the pinned Back / Next bar steps aside
  // so it can never sit over the field being typed in. Zoom is factored
  // out (a pinch also shrinks the visual viewport). A hardware keyboard
  // never trips this, so Tab still reaches Next.
  const [keyboardOpen, setKeyboardOpen] = useState(false)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const check = () => setKeyboardOpen(window.innerHeight - vv.height * vv.scale > 150)
    vv.addEventListener('resize', check)
    check()
    return () => vv.removeEventListener('resize', check)
  }, [])

  // The pinned bar's real height (safe-area padding included), for the
  // page's bottom padding and the fields' scroll margin. CSS holds a
  // one-line estimate until this lands; a two-line Next label makes the
  // bar taller. While the bar is hidden (keyboard up) the last height is
  // kept, so the page doesn't shrink under the field being typed in.
  useEffect(() => {
    const bar = navRowRef.current
    const page = pageRef.current
    if (!bar || !page || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (getComputedStyle(bar).position !== 'fixed') {
        page.style.removeProperty('--bar-measured')
        return
      }
      const h = bar.getBoundingClientRect().height
      if (h > 0) page.style.setProperty('--bar-measured', `${Math.ceil(h)}px`)
    })
    ro.observe(bar, { box: 'border-box' })
    return () => ro.disconnect()
  }, [readFailed])  // the form (and its bar) remounts when an error state clears

  // A new step: back to the top, and focus its heading so a screen reader
  // starts there (focus used to stay on Next). Not on first render.
  const shownStep = useRef(step)
  useEffect(() => {
    if (shownStep.current === step) return
    shownStep.current = step
    window.scrollTo(0, 0)
    headingRef.current?.focus({ preventScroll: true })
  }, [step])

  // Errors for the current step, in the order the fields appear.
  function validate() {
    const next = {}
    if (step === 1) {
      if (!profile.state) next.state = 'Select your state.'
      if (profile.age === '') next.age = 'Enter your age.'
      else if (!ageValid) next.age = 'Please enter a valid age.'
    }
    if (step === 3 && profile.interests.length === 0) {
      next.interests = 'Pick at least one issue.'
    }
    return next
  }

  // After React commits the error, move focus to it.
  function focusLater(ref) {
    requestAnimationFrame(() => ref.current?.focus())
  }

  // The COPPA notice is role=alert, so it is announced as it appears;
  // just make sure all of it is on screen. block 'end' plus its
  // scroll-margin-bottom (Profile.module.css) brings its last line above
  // the pinned bar. Focus stays where it was.
  function revealCoppa() {
    requestAnimationFrame(() => coppaRef.current?.scrollIntoView({ block: 'end' }))
  }

  function handleNext() {
    // While the saved profile is loading, or couldn't be read, nothing is
    // saved: the empty form would overwrite the account copy.
    if (prefilling || readFailed) return
    if (step === 1) {
      // Only apply the COPPA lock when the user attempts to advance past
      // step 1 with an under-13 age. Running this on every keystroke would
      // lock out users mid-typing (e.g. typing "2" before "20").
      if (isUnder13 && !coppaLocked) {
        setCoppaLock()
        setCoppaLocked(true)
        setErrors({})
        revealCoppa()
        return
      }
      if (coppaLocked) {
        revealCoppa()
        return
      }
    }

    const next = validate()
    setErrors(next)
    if (next.state) { focusLater(stateRef); return }
    if (next.age) { focusLater(ageRef); return }
    if (next.interests) { focusLater(interestsRef); return }

    if (step < 3) {
      setStep(s => s + 1)
      return
    }

    // Saved to this tab at once; the account copy is best-effort and is
    // not awaited (see commitProfile). If it doesn't land, say so.
    const savedProfile = normalizeProfileAge(profile)
    commitProfile(savedProfile, user?.id).then(({ cloud }) => {
      if (cloud === false) showToast('Saved on this device only.', 'error')
    })
    // Funnel step: onboarding complete. Counts only, no profile contents.
    phCapture('profile_completed', { interest_count: profile.interests.length, has_account: !!user })
    navigate(returnTo || '/results', returnState ? { state: returnState } : undefined)
  }

  function handleBack() {
    setErrors({})
    setStep(s => s - 1)
  }

  return (
    <main ref={pageRef} className={styles.page}>
      <div className={styles.container}>

        <header className={styles.header}>
          {/* tabIndex -1: the welcome screen hands focus here when Get
              started brings a student to this page. */}
          <h1 tabIndex={-1} data-page-heading="/profile" className={styles.title}>Set up your profile</h1>
          <p className={styles.stepCount}>Step {step} of {STEPS.length}</p>
          <ol className={styles.steps}>
            {STEPS.map((label, i) => {
              const n = i + 1
              return (
                <li
                  key={label}
                  className={`${styles.stepItem} ${n < step ? styles.stepDone : ''} ${n === step ? styles.stepCurrent : ''}`}
                  aria-current={n === step ? 'step' : undefined}
                >
                  {label}
                </li>
              )
            })}
          </ol>
        </header>

        {readFailed ? (
          <div ref={loadErrorRef} className={styles.card}>
            <ErrorState
              key={failCount}
              title="We couldn't load your saved profile."
              onRetry={retryLoad}
              retrying={retrying}
              className={styles.loadError}
            />
          </div>
        ) : (
        <form
          className={styles.card}
          noValidate
          aria-busy={prefilling || undefined}
          onSubmit={e => { e.preventDefault(); handleNext() }}
        >

          {/* Step 1 — Basics */}
          {step === 1 && (
            <div className={styles.stepContent}>
              <h2 ref={headingRef} tabIndex={-1} className={styles.stepHeading}>Tell us the basics</h2>
              <p className={styles.stepSub}>We use this to find legislation relevant to you.</p>

              {/* Near the top of step 1, so it is on screen without scrolling
                  at phone sizes (under the card it sat behind the pinned
                  bar). Inside the step, so a step change swaps it out with
                  the rest of the step instead of moving the card. There
                  from the first paint on a device with no stored session,
                  so it doesn't arrive late and push the fields down. */}
              {!user && !coppaLocked && (!authLoading || !storedSession) && (
                <div className={styles.signInPrompt}>
                  <p>Create an account to save your profile and bookmarks across sessions.</p>
                  <Button variant="secondary" onClick={() => setShowAuth(true)}>
                    Sign in or create account
                  </Button>
                </div>
              )}

              <Field
                className={styles.field}
                label="Your state"
                hint="New Hampshire isn't currently supported. The NH legislature's website uses bot-protection that blocks automated access to bill text, so we can't reliably pull NH legislation yet. We're working on a solution."
                hintBelow
                error={errors.state}
              >
                {prefilling ? (
                  <Skeleton height="var(--control-md)" className={styles.fieldSkeleton} />
                ) : (
                  <select
                    ref={stateRef}
                    className={styles.select}
                    value={profile.state}
                    required
                    onChange={e => update({ state: e.target.value }, 'state')}
                  >
                    <option value="">Select your state</option>
                    {PROFILE_STATES.map(s => <option key={s.code} value={s.code}>{s.name}</option>)}
                  </select>
                )}
              </Field>

              <Field className={styles.field} label="Your age" error={errors.age}>
                {prefilling ? (
                  // The ui Input's height: 24px line, 12px padding, 1px border.
                  <Skeleton height="calc(var(--leading-base) + 2 * var(--space-3) + 2px)" className={styles.fieldSkeleton} />
                ) : (
                  <Input
                    ref={ageRef}
                    type="number"
                    className={styles.ageInput}
                    placeholder="Enter your age"
                    min={13}
                    max={99}
                    step={1}
                    required
                    // Locked: the age stays in view, read-only, and the
                    // notice below says why.
                    value={profile.age}
                    readOnly={coppaLocked}
                    aria-describedby={coppaLocked ? coppaId : undefined}
                    onChange={e => update({ age: e.target.value, grade: e.target.value }, 'age')}
                  />
                )}
              </Field>

              {coppaLocked && (
                <div ref={coppaRef} id={coppaId} className={styles.ageWarning} role="alert">
                  <Icon name="alert" size={20} className={styles.ageWarningIcon} />
                  <div className={styles.ageWarningText}>
                    <p>
                      CapitolKey is designed for users who are <strong>13 years of age or older</strong>,
                      in compliance with the Children's Online Privacy Protection Act (COPPA).
                    </p>
                    <p>
                      Account creation is temporarily unavailable. You can still browse legislation without an account.
                    </p>
                    {!user && (
                      <p>
                        Already have an account?{' '}
                        <button
                          type="button"
                          className={styles.signInLink}
                          onClick={() => setShowAuth(true)}
                        >
                          Sign in
                        </button>{' '}
                        to continue.
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Step 2 — Situation */}
          {step === 2 && (
            <div className={styles.stepContent}>
              <h2 ref={headingRef} tabIndex={-1} className={styles.stepHeading}>Your situation</h2>
              <p className={styles.stepSub}>Used for more specific explanations when you open or personalize a bill.</p>

              <fieldset className={styles.group}>
                <legend className={styles.legend}>Are you working?</legend>
                <SegmentedControl
                  label="Are you working?"
                  className={styles.employment}
                  options={EMPLOYMENT_OPTIONS}
                  value={profile.employment}
                  onChange={v => update({ employment: v })}
                />
              </fieldset>

              <fieldset className={styles.group}>
                <legend className={styles.legend}>
                  Family situation <span className={styles.optional}>(select all that apply)</span>
                </legend>
                <div className={styles.chipList}>
                  {FAMILY_OPTIONS.map(opt => (
                    <Chip
                      key={opt.value}
                      className={styles.choice}
                      selected={profile.familySituation.includes(opt.value)}
                      onClick={() => toggleFamily(opt.value)}
                    >
                      {opt.label}
                    </Chip>
                  ))}
                </div>
              </fieldset>

              <fieldset className={styles.group}>
                <legend className={styles.legend}>
                  What field are you in, or interested in? <span className={styles.optional}>(optional)</span>
                </legend>
                <div className={styles.chipList}>
                  {CAREER_OPTIONS.map(opt => (
                    <Chip
                      key={opt.value}
                      className={styles.choice}
                      selected={profile.career === opt.value}
                      onClick={() => update({ career: profile.career === opt.value ? '' : opt.value })}
                    >
                      {opt.label}
                    </Chip>
                  ))}
                </div>
              </fieldset>

              <Field
                className={styles.field}
                label={<>Anything else relevant? <span className={styles.optional}>(optional)</span></>}
              >
                <textarea
                  className={styles.textarea}
                  placeholder="e.g. I rent, I have kids in public school, I'm applying to college, I volunteer regularly..."
                  value={profile.additionalContext}
                  onChange={e => update({ additionalContext: e.target.value })}
                  rows={2}
                  maxLength={500}
                />
              </Field>
            </div>
          )}

          {/* Step 3 — Interests + Sub-interests */}
          {step === 3 && (
            <div className={styles.stepContent}>
              <h2 ref={headingRef} tabIndex={-1} className={styles.stepHeading}>What issues matter to you?</h2>

              <fieldset
                className={styles.group}
                aria-describedby={errors.interests ? interestsErrorId : undefined}
              >
                <legend className={styles.stepSub}>Pick at least one. We'll prioritize bills in these areas.</legend>
                <div className={styles.chipList}>
                  {INTERESTS.map((i, idx) => (
                    <Chip
                      key={i.id}
                      ref={idx === 0 ? interestsRef : undefined}
                      icon={i.id}
                      className={`${styles.choice} ${styles.interest}`}
                      selected={profile.interests.includes(i.id)}
                      onClick={() => toggleInterest(i.id)}
                    >
                      {i.label}
                    </Chip>
                  ))}
                </div>
                {errors.interests && <GroupError id={interestsErrorId}>{errors.interests}</GroupError>}
              </fieldset>

              {/* Sub-interest chips for selected categories */}
              {profile.interests.length > 0 && (
                <div className={styles.subInterestsSection}>
                  <p className={styles.subInterestsLabel}>
                    Get more specific <span className={styles.optional}>(optional)</span>
                  </p>
                  {profile.interests.map(interestId => {
                    const subs = SUB_INTERESTS[interestId]
                    if (!subs) return null
                    const interest = INTERESTS.find(i => i.id === interestId)
                    return (
                      <fieldset key={interestId} className={styles.subInterestGroup}>
                        <legend className={styles.subInterestCategory}>
                          {interest && <Icon name={interest.id} size={16} />}
                          {interest?.label}
                        </legend>
                        <div className={styles.chipList}>
                          {subs.map(sub => (
                            <Chip
                              key={sub}
                              className={styles.choice}
                              selected={profile.subInterests.includes(sub)}
                              onClick={() => toggleSubInterest(sub)}
                            >
                              {sub}
                            </Chip>
                          ))}
                        </div>
                      </fieldset>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {/* Below 768px this is a bar pinned to the bottom of the screen,
              so Next stays put whatever the step's height. Never
              pre-disabled: a press with fields missing marks them inline. */}
          <div ref={navRowRef} className={`${styles.navRow} ${keyboardOpen ? styles.keyboardOpen : ''}`}>
            {step > 1 ? (
              <Button variant="quiet" iconStart="arrowLeft" className={styles.back} onClick={handleBack}>
                Back
              </Button>
            ) : (
              // Holds Back's place in the phone bar so Next keeps its size
              // and position on every step. Hidden (and out of the tab
              // order and the accessibility tree) everywhere.
              <Button variant="quiet" iconStart="arrowLeft" className={`${styles.back} ${styles.backSlot}`} tabIndex={-1} aria-hidden="true">
                Back
              </Button>
            )}
            <Button type="submit" variant="primary" iconEnd="arrowRight" loading={prefilling} className={styles.next}>
              {step === 3 ? (isAssignmentReturn ? 'Continue to your assignment' : 'Show me my legislation') : 'Next'}
            </Button>
          </div>
        </form>
        )}
      </div>

      <AuthModal isOpen={showAuth} onClose={() => setShowAuth(false)} />
    </main>
  )
}
