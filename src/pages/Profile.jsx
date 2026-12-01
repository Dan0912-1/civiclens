import { useState, useEffect } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { loadProfile, saveProfile, normalizeProfileAge } from '../lib/userProfile'
import { phCapture } from '../lib/posthog'
import { haptic } from '../lib/haptics'
import AuthModal from '../components/AuthModal.jsx'
import { Button, Icon } from '../components/ui'
import styles from './Profile.module.css'

const US_STATES = [
  { code: 'AL', name: 'Alabama' },
  { code: 'AK', name: 'Alaska' },
  { code: 'AZ', name: 'Arizona' },
  { code: 'AR', name: 'Arkansas' },
  { code: 'CA', name: 'California' },
  { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' },
  { code: 'DE', name: 'Delaware' },
  { code: 'FL', name: 'Florida' },
  { code: 'GA', name: 'Georgia' },
  { code: 'HI', name: 'Hawaii' },
  { code: 'ID', name: 'Idaho' },
  { code: 'IL', name: 'Illinois' },
  { code: 'IN', name: 'Indiana' },
  { code: 'IA', name: 'Iowa' },
  { code: 'KS', name: 'Kansas' },
  { code: 'KY', name: 'Kentucky' },
  { code: 'LA', name: 'Louisiana' },
  { code: 'ME', name: 'Maine' },
  { code: 'MD', name: 'Maryland' },
  { code: 'MA', name: 'Massachusetts' },
  { code: 'MI', name: 'Michigan' },
  { code: 'MN', name: 'Minnesota' },
  { code: 'MS', name: 'Mississippi' },
  { code: 'MO', name: 'Missouri' },
  { code: 'MT', name: 'Montana' },
  { code: 'NE', name: 'Nebraska' },
  { code: 'NV', name: 'Nevada' },
  { code: 'NJ', name: 'New Jersey' },
  { code: 'NM', name: 'New Mexico' },
  { code: 'NY', name: 'New York' },
  { code: 'NC', name: 'North Carolina' },
  { code: 'ND', name: 'North Dakota' },
  { code: 'OH', name: 'Ohio' },
  { code: 'OK', name: 'Oklahoma' },
  { code: 'OR', name: 'Oregon' },
  { code: 'PA', name: 'Pennsylvania' },
  { code: 'RI', name: 'Rhode Island' },
  { code: 'SC', name: 'South Carolina' },
  { code: 'SD', name: 'South Dakota' },
  { code: 'TN', name: 'Tennessee' },
  { code: 'TX', name: 'Texas' },
  { code: 'UT', name: 'Utah' },
  { code: 'VT', name: 'Vermont' },
  { code: 'VA', name: 'Virginia' },
  { code: 'WA', name: 'Washington' },
  { code: 'WV', name: 'West Virginia' },
  { code: 'WI', name: 'Wisconsin' },
  { code: 'WY', name: 'Wyoming' },
]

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
// Prevents the "enter 12 → get blocked → change to 14" bypass that creates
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

export default function Profile() {
  const navigate = useNavigate()
  const location = useLocation()
  const { user } = useAuth()
  const [step, setStep] = useState(1)
  const returnTo = location.state?.returnTo || null
  const returnState = location.state?.returnState || null
  const isAssignmentReturn = !!returnState?.assignment
  const [coppaLocked, setCoppaLocked] = useState(isCoppaLocked)

  const [profile, setProfile] = useState(() => {
    const stored = sessionStorage.getItem('civicProfile')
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
    if (!stored) return base
    let parsed
    try { parsed = JSON.parse(stored) } catch { return base }
    // Backwards-compat migration: hasJob:bool → employment, familySituation:string → array
    const employment = parsed.employment
      ?? (parsed.hasJob === true ? 'part_time' : 'none')
    const familySituation = Array.isArray(parsed.familySituation)
      ? parsed.familySituation
      : (parsed.familySituation ? [parsed.familySituation] : [])
    return normalizeProfileAge({ ...base, ...parsed, employment, familySituation })
  })
  const [error, setError] = useState('')
  const [showAuth, setShowAuth] = useState(false)

  function toggleInterest(id) {
    haptic.selection()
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
  }

  function toggleSubInterest(sub) {
    haptic.selection()
    setProfile(prev => ({
      ...prev,
      subInterests: prev.subInterests.includes(sub)
        ? prev.subInterests.filter(s => s !== sub)
        : [...prev.subInterests, sub]
    }))
  }

  const ageNum = Number(profile.age)
  const ageValid = profile.age !== '' && !isNaN(ageNum) && Number.isInteger(ageNum) && ageNum > 0
  const isUnder13 = ageValid && ageNum < 13

  // The COPPA lock is a device-scoped anonymous-bypass deterrent. Once a
  // user is authenticated, it's no longer doing any real work — the
  // server-side Supabase trigger (supabase/add_coppa_age_check.sql) and the
  // POST /api/personalize validator both still reject under-13 profiles,
  // so clearing the local flag for a signed-in user doesn't widen any
  // compliance gap. It does rescue users who tripped the lock by mistake.
  // Also pre-fill the form with any saved profile so returning users don't
  // have to re-enter their data.
  useEffect(() => {
    if (!user) return
    let cancelled = false
    clearCoppaLock()
    setCoppaLocked(false)
    ;(async () => {
      const saved = await loadProfile(user.id)
      if (cancelled || !saved) return
      setProfile(prev => normalizeProfileAge({ ...prev, ...saved }))
    })()
    return () => { cancelled = true }
  }, [user])

  function canAdvance() {
    if (step === 1) return !coppaLocked && profile.state && ageValid && ageNum >= 13
    if (step === 2) return true
    if (step === 3) return profile.interests.length > 0
    return true
  }

  async function handleNext() {
    // Only apply the COPPA lock when the user attempts to advance past
    // step 1 with an under-13 age. Running this on every keystroke would
    // lock out users mid-typing (e.g. typing "2" before "20").
    if (step === 1 && isUnder13 && !coppaLocked) {
      setCoppaLock()
      setCoppaLocked(true)
      setError('You must be 13 or older to use CapitolKey.')
      return
    }

    if (!canAdvance()) {
      if (step === 1 && coppaLocked) {
        setError('Account creation is temporarily unavailable.')
      } else if (step === 1 && profile.age && !ageValid) {
        setError('Please enter a valid age.')
      } else {
        setError('Please fill in the required fields.')
      }
      return
    }
    setError('')
    if (step < 3) {
      setStep(s => s + 1)
    } else {
      // Save to sessionStorage and navigate. The Supabase write is
      // fire-and-forget: awaiting it can wedge behind a navigator.locks
      // auth lock (same hang class as sign-in — see commit 59c74b1), which
      // made the "Show me my legislation" button appear dead. Results.jsx
      // reads sessionStorage as a fallback, so cross-device sync is nice
      // to have, not required to proceed.
      const savedProfile = normalizeProfileAge(profile)
      sessionStorage.setItem('civicProfile', JSON.stringify(savedProfile))
      // Profile saved (the Supabase copy below is best-effort).
      haptic.success()
      // Still fire-and-forget (awaiting it can wedge, per above), but no
      // longer silent: saveProfile reports whether the write landed, and a
      // failure gets one retry. Before this, a dropped write left the profile
      // in sessionStorage only — fine until the student opened a new tab,
      // where the cloud fallback found nothing and asked them to start over.
      if (user) {
        saveProfile(user.id, savedProfile).then(ok => {
          if (!ok) return saveProfile(user.id, savedProfile)
          return true
        }).then(ok => {
          if (!ok) console.warn('[profile] could not persist to Supabase; kept in session only')
        })
      }
      // Funnel step: onboarding complete. Counts only, no profile contents.
      phCapture('profile_completed', { interest_count: profile.interests.length, has_account: !!user })
      navigate(returnTo || '/results', returnState ? { state: returnState } : undefined)
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.container}>

        {/* Progress */}
        <div className={styles.progress}>
          {[1, 2, 3].map(n => (
            <div key={n} className={styles.progressStep}>
              <div className={`${styles.dot} ${step >= n ? styles.dotActive : ''} ${step > n ? styles.dotDone : ''}`}>
                {step > n ? <Icon name="check" size={16} label="Done" /> : n}
              </div>
              <span className={styles.progressLabel}>
                {n === 1 ? 'Basics' : n === 2 ? 'Your situation' : 'Your interests'}
              </span>
            </div>
          ))}
        </div>

        {/* Sign-in prompt for anonymous users — hidden if COPPA-locked */}
        {!user && step === 1 && !coppaLocked && (
          <div className={styles.signInPrompt}>
            <p>Create an account to save your profile and bookmarks across sessions.</p>
            <button className={styles.signInBtn} onClick={() => setShowAuth(true)}>
              Sign in or create account
            </button>
          </div>
        )}

        <div className={styles.card}>

          {/* Step 1 — Basics */}
          {step === 1 && (
            <div className={styles.stepContent}>
              <h2 className={styles.stepHeading}>Tell us the basics</h2>
              <p className={styles.stepSub}>We use this to find legislation relevant to you.</p>

              <div className={styles.field}>
                <label className={styles.label} htmlFor="profile-state">Your state <span className={styles.req}>*</span></label>
                <select
                  id="profile-state"
                  className={styles.select}
                  value={profile.state}
                  onChange={e => setProfile(p => ({ ...p, state: e.target.value }))}
                >
                  <option value="">Select your state</option>
                  {US_STATES.map(s => <option key={s.code} value={s.code}>{s.name}</option>)}
                </select>
                <p className={styles.stateNote}>
                  New Hampshire isn't currently supported. The NH legislature's website uses bot-protection that blocks automated access to bill text, so we can't reliably pull NH legislation yet. We're working on a solution.
                </p>
              </div>

              <div className={styles.field}>
                <label className={styles.label} htmlFor="profile-age">Your age <span className={styles.req}>*</span></label>
                <input
                  id="profile-age"
                  type="number"
                  className={styles.ageInput}
                  placeholder="Enter your age"
                  min={13}
                  max={99}
                  step={1}
                  value={coppaLocked ? '' : profile.age}
                  disabled={coppaLocked}
                  onChange={e => setProfile(p => ({ ...p, age: e.target.value, grade: e.target.value }))}
                />
                {coppaLocked && (
                  <div className={styles.ageWarning}>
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
                )}
              </div>
            </div>
          )}

          {/* Step 2 — Situation */}
          {step === 2 && (
            <div className={styles.stepContent}>
              <h2 className={styles.stepHeading}>Your situation</h2>
              <p className={styles.stepSub}>Used for more specific explanations when you open or personalize a bill.</p>

              <div className={styles.field}>
                <label className={styles.label}>Are you working?</label>
                <div className={styles.toggleRow}>
                  {EMPLOYMENT_OPTIONS.map(opt => (
                    <button
                      key={opt.value}
                      className={`${styles.toggleBtn} ${profile.employment === opt.value ? styles.toggleActive : ''}`}
                      onClick={() => {
                        if (profile.employment !== opt.value) haptic.selection()
                        setProfile(p => ({ ...p, employment: opt.value }))
                      }}
                    >{opt.label}</button>
                  ))}
                </div>
              </div>

              <div className={styles.field}>
                <label className={styles.label}>
                  Family situation <span className={styles.optional}>(select all that apply)</span>
                </label>
                <div className={styles.familyGrid}>
                  {FAMILY_OPTIONS.map(opt => {
                    const selected = profile.familySituation.includes(opt.value)
                    return (
                      <button
                        key={opt.value}
                        className={`${styles.familyBtn} ${selected ? styles.familyBtnActive : ''}`}
                        onClick={() => {
                          haptic.selection()
                          setProfile(p => ({
                            ...p,
                            familySituation: selected
                              ? p.familySituation.filter(v => v !== opt.value)
                              : [...p.familySituation, opt.value]
                          }))
                        }}
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className={styles.field}>
                <label className={styles.label}>What field are you in, or interested in? <span className={styles.optional}>(optional)</span></label>
                <div className={styles.familyGrid}>
                  {CAREER_OPTIONS.map(opt => (
                    <button
                      key={opt.value}
                      className={`${styles.familyBtn} ${profile.career === opt.value ? styles.familyBtnActive : ''}`}
                      onClick={() => {
                        haptic.selection()
                        setProfile(p => ({ ...p, career: p.career === opt.value ? '' : opt.value }))
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.field}>
                <label className={styles.label} htmlFor="profile-context">Anything else relevant? <span className={styles.optional}>(optional)</span></label>
                <textarea
                  id="profile-context"
                  className={styles.textarea}
                  placeholder="e.g. I rent, I have kids in public school, I'm applying to college, I volunteer regularly..."
                  value={profile.additionalContext}
                  onChange={e => setProfile(p => ({ ...p, additionalContext: e.target.value }))}
                  rows={2}
                  maxLength={500}
                />
              </div>
            </div>
          )}

          {/* Step 3 — Interests + Sub-interests */}
          {step === 3 && (
            <div className={styles.stepContent}>
              <h2 className={styles.stepHeading}>What issues matter to you?</h2>
              <p className={styles.stepSub}>Pick at least one. We'll prioritize bills in these areas.</p>
              <div className={styles.interestGrid}>
                {INTERESTS.map(i => (
                  <button
                    key={i.id}
                    className={`${styles.interestBtn} ${profile.interests.includes(i.id) ? styles.interestActive : ''}`}
                    onClick={() => toggleInterest(i.id)}
                  >
                    <Icon name={i.id} size={24} className={styles.interestIcon} />
                    <span>{i.label}</span>
                  </button>
                ))}
              </div>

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
                      <div key={interestId} className={styles.subInterestGroup}>
                        <span className={styles.subInterestCategory}>
                          {interest && <Icon name={interest.id} size={16} />}
                          {interest?.label}
                        </span>
                        <div className={styles.subInterestChips}>
                          {subs.map(sub => (
                            <button
                              key={sub}
                              className={`${styles.subInterestChip} ${profile.subInterests.includes(sub) ? styles.subInterestChipActive : ''}`}
                              onClick={() => toggleSubInterest(sub)}
                            >
                              {sub}
                            </button>
                          ))}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {error && <p className={styles.error} role="alert">{error}</p>}

          <div className={styles.navRow}>
            {step > 1 && (
              <Button variant="quiet" iconStart="arrowLeft" onClick={() => { setStep(s => s - 1); setError('') }}>
                Back
              </Button>
            )}
            {/* Never pre-disabled (the greyed button was 2.91:1): a click
                with fields missing explains what's needed in the error above. */}
            <Button variant="primary" iconEnd="arrowRight" onClick={handleNext}>
              {step === 3 ? (isAssignmentReturn ? 'Continue to your assignment' : 'Show me my legislation') : 'Next'}
            </Button>
          </div>

        </div>
      </div>

      <AuthModal isOpen={showAuth} onClose={() => setShowAuth(false)} />
    </main>
  )
}
