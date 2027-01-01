import { useState, useEffect } from 'react'
import { useParams, useNavigate, useLocation } from 'react-router-dom'
import * as Sentry from '@sentry/react'
import { peekClassroom, removeJoinedClassroom, leaveClassroomAnon, getJoinedClassrooms, getMyClassrooms } from '../lib/classroom'
import { shouldRedirectToJoin } from '../lib/classroomAccess'
import { useAuth } from '../context/AuthContext'
import styles from './ClassroomDetail.module.css'
import { formatBillNumber } from '../lib/pageMeta'
import { assignmentHref, assignmentBill } from '../lib/billUrl'

export default function ClassroomView() {
  const { code } = useParams()
  const navigate = useNavigate()
  const justJoined = !!useLocation().state?.justJoined
  const { user, loading: authLoading, getToken } = useAuth()
  const [classroom, setClassroom] = useState(null)
  const [assignments, setAssignments] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (authLoading) return
    const controller = new AbortController()
    let cancelled = false
    async function load() {
      setLoading(true)
      setError('')
      try {
        const data = await peekClassroom(code, controller.signal)
        const joined = getJoinedClassrooms()
        let memberRooms = []
        if (user && shouldRedirectToJoin({ code, joined, memberRooms, justJoined })) {
          try {
            memberRooms = await getMyClassrooms(await getToken(), { strict: true })
          } catch {
            memberRooms = null
          }
        }
        if (cancelled) return
        if (shouldRedirectToJoin({ code, joined, memberRooms, justJoined })) {
          navigate(`/classroom/join/${code}`, { replace: true })
          return
        }
        setClassroom(data.classroom)
        setAssignments(data.assignments || [])
      } catch (err) {
        if (cancelled || err?.name === 'AbortError') return
        setError(err?.message || 'Failed to load classroom')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [code, authLoading, user?.id])

  async function handleLeave() {
    // Remove the server-side row first so the teacher's roster shrinks
    // immediately. Failure here is non-fatal — we still clear local state
    // so the student isn't stuck on a classroom they just tried to leave.
    if (classroom?.id) {
      try { await leaveClassroomAnon(classroom.id) }
      catch (err) { Sentry.captureException(err, { tags: { scope: 'classroom:leave-anon' } }) }
    }
    removeJoinedClassroom(code)
    navigate('/classroom')
  }

  if (loading) {
    return (
      <main className={styles.page}>
        <div className={styles.loading} role="status" aria-live="polite">
          <div className={styles.spinner} />
          <span>Loading…</span>
        </div>
      </main>
    )
  }

  if (error || !classroom) {
    return (
      <main className={styles.page}>
        <div className={styles.container}>
          <p className={styles.error}>{error || 'Classroom not found'}</p>
          <button className={styles.back} onClick={() => navigate('/classroom')}>Back to Classrooms</button>
        </div>
      </main>
    )
  }

  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <button className={styles.back} onClick={() => navigate('/classroom')}>Back</button>

        <div className={styles.header}>
          <div>
            <h1>{classroom.name}</h1>
          </div>
        </div>

        <div className={styles.tabContent}>
          {assignments.length === 0 ? (
            <p className={styles.emptyState}>
              Your teacher hasn&rsquo;t posted any assignments yet. Check back soon.
            </p>
          ) : (
            <div className={styles.assignmentList}>
              {assignments.map(a => {
                const bd = a.bill_data || {}
                return (
                  <div key={a.id} className={styles.assignmentCard}>
                    <div className={styles.assignmentTop}>
                      <button
                        className={styles.assignmentTitle}
                        onClick={() => {
                          const href = assignmentHref(bd)
                          if (href) {
                            navigate(href, {
                              state: {
                                bill: assignmentBill(bd),
                                assignment: a.id,
                                classroom: classroom?.id,
                                assignmentInstructions: a.instructions || '',
                              },
                            })
                          }
                        }}
                      >
                        <span className={styles.billNum}>
                          {formatBillNumber(bd.type || bd.bill_type, bd.number || bd.bill_number)}
                        </span>
                        {(bd.title || a.bill_id).slice(0, 100)}
                      </button>
                    </div>

                    {a.instructions && (
                      <p className={styles.assignmentInstructions}>{a.instructions}</p>
                    )}

                    <div className={styles.assignmentMeta}>
                      {a.due_date && (
                        <span className={styles.dueDate}>
                          Due {new Date(a.due_date + 'T00:00').toLocaleDateString()}
                        </span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <div style={{ marginTop: '2rem', textAlign: 'center' }}>
          <button className={styles.linkBtn} onClick={handleLeave} style={{ color: 'var(--status-failed)' }}>
            Leave this classroom
          </button>
        </div>
      </div>
    </main>
  )
}
