import { useState, useEffect } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import * as Sentry from '@sentry/react'
import { useAuth } from '../context/AuthContext'
import { joinClassroom, peekClassroom, addJoinedClassroom, joinClassroomAnon } from '../lib/classroom'
import styles from './JoinClassroom.module.css'

export default function JoinClassroom() {
  const navigate = useNavigate()
  const { code: codeParam } = useParams()
  const { user, getToken } = useAuth()
  const [code, setCode] = useState(() => {
    const c = (codeParam || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)
    return c
  })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // Name prompt step
  const [nameStep, setNameStep] = useState(false)
  const [pendingData, setPendingData] = useState(null)
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')

  async function handleSubmit(e) {
    e.preventDefault()
    const trimmed = code.trim().toUpperCase()
    if (trimmed.length !== 6) { setError('Code must be 6 characters'); return }

    setLoading(true)
    setError('')
    try {
      if (user) {
        const token = await getToken()
        if (!token) { setError('Please sign in first'); setLoading(false); return }
        await joinClassroom(token, trimmed)
        navigate('/classroom')
      } else {
        const data = await peekClassroom(trimmed)
        // Clear any prior error from a previous failed submission so the
        // name-step form doesn't render a stale message above it.
        setError('')
        if (data.classroom.requireName) {
          // Show name prompt before proceeding
          setPendingData(data)
          setNameStep(true)
        } else {
          // Server-side join creates a classroom_members row keyed on the
          // student's anonymous_id so the teacher's analytics count this
          // join. A network failure is queued for retry inside
          // joinClassroomAnon and the student goes on into the class. A
          // server refusal (rate limit, closed class) throws: showing the
          // class anyway left students the teacher could never see, whose
          // "Mark as read" later failed.
          try {
            await joinClassroomAnon(trimmed)
          } catch (err) {
            Sentry.captureException(err, { tags: { scope: 'classroom:join-anon' } })
            setError(err.message || 'Could not join the classroom. Please try again.')
            setLoading(false)
            return
          }
          addJoinedClassroom(trimmed, data.classroom.name, data.classroom.id)
          navigate(`/classroom/view/${trimmed}`, { state: { justJoined: true } })
        }
      }
    } catch (err) {
      setError(err.message || 'Failed to join classroom')
    }
    setLoading(false)
  }

  async function handleNameSubmit(e) {
    e.preventDefault()
    if (loading) return // double-tap fired two anon joins before this guard
    if (!firstName.trim()) { setError('First name is required'); return }
    const studentName = `${firstName.trim()} ${lastName.trim()}`.trim()
    const trimmed = code.trim().toUpperCase()
    setLoading(true)
    setError('')
    try {
      await joinClassroomAnon(trimmed, studentName)
    } catch (err) {
      Sentry.captureException(err, { tags: { scope: 'classroom:join-anon' } })
      setError(err.message || 'Could not join the classroom. Please try again.')
      setLoading(false)
      return
    }
    addJoinedClassroom(trimmed, pendingData.classroom.name, pendingData.classroom.id, studentName)
    navigate(`/classroom/view/${trimmed}`, { state: { justJoined: true } })
  }

  if (nameStep && pendingData) {
    return (
      <main className={styles.page}>
        <div className={styles.container}>
          <h1>{pendingData.classroom.name}</h1>
          <p>Your teacher asks that you enter your name.</p>

          <form className={styles.nameForm} onSubmit={handleNameSubmit}>
            <input
              type="text"
              value={firstName}
              onChange={e => setFirstName(e.target.value)}
              placeholder="First name"
              aria-label="First name"
              className={styles.nameInput}
              autoFocus
              autoComplete="given-name"
            />
            <input
              type="text"
              value={lastName}
              onChange={e => setLastName(e.target.value)}
              placeholder="Last name (optional)"
              aria-label="Last name"
              className={styles.nameInput}
              autoComplete="family-name"
            />
            <button
              type="submit"
              className={styles.btn}
              disabled={!firstName.trim() || loading}
              aria-busy={loading || undefined}
            >
              {loading ? 'Joining…' : 'Join Class'}
            </button>
          </form>

          {error && <p className={styles.error}>{error}</p>}

          <button className={styles.back} onClick={() => { setNameStep(false); setPendingData(null) }}>
            Back
          </button>
        </div>
      </main>
    )
  }

  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <h1>Join a Classroom</h1>
        <p>Enter the 6-character code your teacher gave you.</p>

        <form className={styles.form} onSubmit={handleSubmit}>
          <label htmlFor="classroom-join-code" className={styles.visuallyHidden}>
            Classroom join code
          </label>
          <input
            id="classroom-join-code"
            type="text"
            value={code}
            onChange={e => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
            placeholder="ABC123"
            className={styles.codeInput}
            maxLength={6}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            inputMode="text"
            aria-describedby={error ? 'classroom-join-error' : undefined}
            aria-invalid={error ? 'true' : undefined}
          />
          <button
            type="submit"
            className={styles.btn}
            disabled={loading || code.trim().length !== 6}
            aria-busy={loading || undefined}
          >
            {loading ? 'Joining…' : 'Join'}
          </button>
        </form>

        {error && <p id="classroom-join-error" role="alert" className={styles.error}>{error}</p>}

        <button className={styles.back} onClick={() => navigate('/classroom')}>
          Back to Classrooms
        </button>
      </div>
    </main>
  )
}
