import { useState, useEffect, useRef } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import {
  getClassroomDetail, getAssignments, removeAssignment,
  getClassroomStats, getCompletions, exportClassroomCsv, regenerateCode,
  updateClassroom, leaveClassroom, removeStudent
} from '../lib/classroom'
import AssignBillModal from '../components/AssignBillModal.jsx'
import { syncGoogleGrades, syncSummary } from '../lib/googleClassroom'
import styles from './ClassroomDetail.module.css'
import { formatBillNumber } from '../lib/pageMeta'
import { assignmentHref, assignmentBill } from '../lib/billUrl'
import { haptic } from '../lib/haptics'
import Icon from '../components/ui/Icon.jsx'

export default function ClassroomDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { user, loading: authLoading, getToken } = useAuth()
  const { showToast } = useToast()
  const [classroom, setClassroom] = useState(null)
  const [assignments, setAssignments] = useState([])
  const [stats, setStats] = useState(null)
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState('assignments')
  const [showAssign, setShowAssign] = useState(false)
  const [syncingId, setSyncingId] = useState(null)
  const [codeCopied, setCodeCopied] = useState(false)
  const [loadError, setLoadError] = useState(null)
  const [completionsData, setCompletionsData] = useState(null)
  const [completionsLoading, setCompletionsLoading] = useState(false)
  const [completionsError, setCompletionsError] = useState('')
  const [statsError, setStatsError] = useState(false)
  const [removingId, setRemovingId] = useState(null)
  // Tracks the latest in-flight stats request so that navigating away or
  // reloading the classroom doesn't let an old response stomp the new one
  // (and doesn't trigger a setState-on-unmounted-component warning).
  const statsAbortRef = useRef(null)

  useEffect(() => {
    if (authLoading) return
    if (!user) { navigate('/'); return }
    loadData()
    return () => {
      // Cancel any in-flight stats request when the effect re-runs or the
      // component unmounts.
      statsAbortRef.current?.abort()
    }
  }, [user, authLoading, id])

  // quiet: refresh in place, without swapping the page for the spinner.
  async function loadData({ quiet = false } = {}) {
    if (!quiet) setLoading(true)
    setLoadError(null)
    const t = await getToken()
    if (!t) { setLoading(false); setLoadError('Could not sign in. Please sign in again.'); return }

    try {
      // Settle both so a single failure doesn't drop the other half's data.
      const [crResult, aResult] = await Promise.allSettled([
        getClassroomDetail(t, id),
        getAssignments(t, id),
      ])
      const cr = crResult.status === 'fulfilled' ? crResult.value : null
      if (!cr) {
        if (crResult.status === 'rejected' && crResult.reason?.isAuthError) {
          setLoadError('Your session expired. Please sign in again.')
        } else {
          setLoadError('Classroom not found or you don\u2019t have access.')
        }
        setLoading(false)
        return
      }
      setClassroom(cr)
      if (aResult.status === 'fulfilled') {
        setAssignments(aResult.value)
      } else {
        // Assignments failed but classroom loaded — surface a toast but keep
        // the page usable instead of showing a generic error.
        setAssignments([])
        showToast('Could not load assignments. Pull down to retry.', 'error')
      }
      setLoading(false)

      // Load stats in background for teachers.
      if (cr?.role === 'teacher') await loadStats(t)
    } catch (err) {
      if (err?.isAuthError) {
        setLoadError('Your session expired. Please sign in again.')
      } else {
        setLoadError('Could not load classroom. Check your connection and try again.')
      }
      setLoading(false)
    }
  }

  // Abortable so navigating to another classroom mid-flight doesn't write
  // stale stats over fresh.
  async function loadStats(token) {
    statsAbortRef.current?.abort()
    const controller = new AbortController()
    statsAbortRef.current = controller
    setStatsError(false)
    let s = null
    try {
      s = await getClassroomStats(token || await getToken(), id, controller.signal)
    } catch { /* shown as an error below unless aborted */ }
    if (controller.signal.aborted) return
    setStats(s)
    setStatsError(!s)
  }

  async function handleRemoveStudent(student) {
    if (!window.confirm(`Remove ${student.name} from this class? Their completion records for this class are deleted. They can join again with the join code; to stop that, create a new code in Settings.`)) return
    const t = await getToken()
    if (!t) return
    setRemovingId(student.memberId)
    try {
      await removeStudent(t, id, student.memberId)
      setCompletionsData(prev => prev && { ...prev, students: prev.students.filter(s => s.memberId !== student.memberId) })
      setStats(null)
      loadCompletions()
      loadData({ quiet: true })
    } catch (err) {
      showToast(err?.message || 'Could not remove student', 'error')
    } finally {
      setRemovingId(null)
    }
  }

  async function handleRemoveAssignment(assignmentId) {
    // Removing a Google-linked assignment only removes OUR copy — the post and
    // any grades already in Google Classroom stay put, and we deliberately
    // don't delete a teacher's real classwork out from under them. Say so,
    // because "Remove" reads like it removes everything.
    const a = assignments.find(x => x.id === assignmentId)
    if (!window.confirm(a?.google_coursework_id
      ? 'Remove this from CapitolKey?\n\nThe assignment and any grades already in Google Classroom stay there — delete it in Classroom too if you want it gone. Students following the Classroom link will no longer earn credit.'
      : 'Remove this assignment? Students will no longer see it, and its completion records are deleted.'
    )) return
    const t = await getToken()
    if (!t) return
    // Optimistic remove — preserve the previous list so we can roll back if
    // the server rejects the deletion (e.g. auth expired, 5xx).
    const previous = assignments
    setAssignments(prev => prev.filter(a => a.id !== assignmentId))
    try {
      await removeAssignment(t, id, assignmentId)
    } catch (err) {
      setAssignments(previous)
      showToast(err?.message || 'Could not remove assignment', 'error')
    }
  }

  // Re-push grades for everyone who completed a Google-linked assignment.
  async function handleSyncGrades(assignmentId) {
    setSyncingId(assignmentId)
    try {
      const t = await getToken()
      if (!t) { showToast('Please sign in again', 'error'); return }
      const res = await syncGoogleGrades(t, assignmentId)
      // A draft published in Classroom since we posted it finally has a direct
      // link; reflect it without making the teacher reload.
      if (res.alternateLink) {
        setAssignments(prev => prev.map(x => x.id === assignmentId
          ? { ...x, google_alternate_link: res.alternateLink, google_max_points: res.maxPoints ?? x.google_max_points }
          : x))
      }
      // "N pending" told the teacher a number but not what to do about it.
      // syncSummary names the actual blocker — most often a student signed in
      // with an account that isn't on the Google Classroom roster.
      showToast(syncSummary(res), res.graded === 0 && res.total > 0 ? 'error' : 'success')
    } catch (err) {
      showToast(err.message || 'Could not sync grades', 'error')
    } finally {
      setSyncingId(null)
    }
  }

  async function handleExport() {
    const t = await getToken()
    if (!t) return
    const filename = `${(classroom?.name || 'classroom').replace(/[^a-zA-Z0-9]/g, '_')}_report.csv`
    let blob
    try {
      blob = await exportClassroomCsv(t, id)
    } catch (err) {
      showToast(err?.message || 'Could not export the report. Please try again.', 'error')
      return
    }
    // The iOS/Android app's webview ignores <a download>, so the button did
    // nothing there. Hand the file to the system share sheet instead (Save to
    // Files, AirDrop, email). Also used by any browser that can share files.
    try {
      const file = new File([blob], filename, { type: 'text/csv' })
      if (Capacitor.isNativePlatform() && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: filename })
        return
      }
    } catch (err) {
      if (err?.name === 'AbortError') return // user closed the share sheet
    }
    if (Capacitor.isNativePlatform()) {
      showToast('Export is not supported in the app yet. Open capitolkey.org on a computer to download the report.', 'error')
      return
    }
    try {
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.rel = 'noopener'
      // Safari only honors the click on an attached link, and revoking the
      // URL in the same tick could cancel the download before it started.
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    } catch {
      showToast('Could not download the report. Please try again.', 'error')
    }
  }

  async function handleRegenerateCode() {
    if (!window.confirm('Create a new join code? The old code stops working right away, and students without an account will need the new one to get back into the class.')) return
    const t = await getToken()
    if (!t) return
    try {
      const newCode = await regenerateCode(t, id)
      setClassroom(prev => ({ ...prev, join_code: newCode }))
    } catch (err) {
      showToast(err?.message || 'Could not regenerate code', 'error')
    }
  }

  async function handleArchive() {
    if (!classroom.archived && !window.confirm('Archive this class? Students can no longer join it or open it by code, and it is permanently deleted after 30 days unless you unarchive it.')) return
    const t = await getToken()
    if (!t) return
    const wasArchived = classroom.archived
    // Optimistic toggle with rollback on failure.
    setClassroom(prev => ({ ...prev, archived: !prev.archived }))
    try {
      await updateClassroom(t, id, { archived: !wasArchived })
    } catch (err) {
      setClassroom(prev => ({ ...prev, archived: wasArchived }))
      showToast(err?.message || 'Could not update classroom', 'error')
    }
  }

  async function handleLeave() {
    const t = await getToken()
    if (!t) return
    try {
      await leaveClassroom(t, id)
      navigate('/classroom')
    } catch (err) {
      showToast(err?.message || 'Could not leave classroom', 'error')
    }
  }

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(classroom.join_code)
      haptic.success()
      setCodeCopied(true)
      setTimeout(() => setCodeCopied(false), 2000)
    } catch {}
  }

  function handleAssigned() {
    setShowAssign(false)
    // The Students and Dashboard tabs don't include the new bill yet.
    setCompletionsData(null)
    setStats(null)
    loadData()
  }

  async function loadCompletions() {
    setCompletionsLoading(true)
    setCompletionsError('')
    const t = await getToken()
    if (!t) {
      setCompletionsLoading(false)
      setCompletionsError('Your session expired. Please sign in again.')
      return
    }
    try {
      const data = await getCompletions(t, id)
      // getCompletions returns null on any non-OK response — surfacing that
      // as an error keeps a network blip from reading as "no students yet".
      if (data) setCompletionsData(data)
      else setCompletionsError('Could not load student data. Check your connection and try again.')
    } catch (err) {
      setCompletionsError(err.message || 'Could not load student data. Check your connection and try again.')
    }
    setCompletionsLoading(false)
  }

  function formatTimeSpent(sec) {
    if (!sec) return ''
    if (sec < 60) return `${sec}s`
    return `${Math.round(sec / 60)} min`
  }

  if (loading) {
    return (
      <main className={styles.page}>
        <div className={styles.loading} role="status" aria-live="polite">
          <div className={styles.spinner} />
          <span>Loading classroom…</span>
        </div>
      </main>
    )
  }

  if (!classroom) {
    return (
      <main className={styles.page}>
        <div className={styles.container}>
          <p className={styles.error}>{loadError || 'Classroom not found'}</p>
          <button className={styles.back} onClick={() => loadData()} style={{ marginBottom: '0.5rem' }}>Try Again</button>
          <button className={styles.back} onClick={() => navigate('/classroom')}>Back to Classrooms</button>
        </div>
      </main>
    )
  }

  const isTeacher = classroom.role === 'teacher'

  return (
    <main className={styles.page}>
      <div className={styles.container}>

        {/* Header */}
        <button className={styles.back} onClick={() => navigate('/classroom')}>Back</button>
        <div className={styles.header}>
          <div>
            <h1>{classroom.name}</h1>
            {classroom.archived && <span className={styles.archiveBadge}>Archived</span>}
          </div>
          {isTeacher && (
            <div className={styles.headerMeta}>
              <div className={styles.codeBlock}>
                <span className={styles.codeLabel}>Join code</span>
                <button
                  type="button"
                  className={styles.code}
                  onClick={copyCode}
                  aria-label={`Join code ${classroom.join_code}. Click to copy.`}
                >
                  {classroom.join_code}
                </button>
                <span className={styles.copyHint} aria-live="polite">{codeCopied ? 'Copied' : 'Click to copy'}</span>
              </div>
              <span className={styles.studentCount}>
                {classroom.studentCount} student{classroom.studentCount !== 1 ? 's' : ''}
              </span>
            </div>
          )}
        </div>

        {/* Tabs */}
        <div className={styles.tabs}>
          <button
            className={`${styles.tab} ${tab === 'assignments' ? styles.tabActive : ''}`}
            onClick={() => { if (tab !== 'assignments') haptic.selection(); setTab('assignments') }}
          >
            Assignments
          </button>
          {isTeacher && (
            <button
              className={`${styles.tab} ${tab === 'students' ? styles.tabActive : ''}`}
              onClick={() => {
                if (tab !== 'students') haptic.selection()
                setTab('students')
                // Reload on each visit: students join and assignments change.
                if (tab !== 'students' && !completionsLoading) loadCompletions()
              }}
            >
              Students
            </button>
          )}
          {isTeacher && (
            <button
              className={`${styles.tab} ${tab === 'dashboard' ? styles.tabActive : ''}`}
              onClick={() => { if (tab !== 'dashboard') haptic.selection(); setTab('dashboard') }}
            >
              Dashboard
            </button>
          )}
          {isTeacher && (
            <button
              className={`${styles.tab} ${tab === 'settings' ? styles.tabActive : ''}`}
              onClick={() => { if (tab !== 'settings') haptic.selection(); setTab('settings') }}
            >
              Settings
            </button>
          )}
        </div>

        {/* Assignments tab */}
        {tab === 'assignments' && (
          <div className={styles.tabContent}>
            {isTeacher && (
              <button className={styles.btnPrimary} onClick={() => setShowAssign(true)}>
                Assign a Bill
              </button>
            )}

            {assignments.length === 0 ? (
              <p className={styles.emptyState}>
                {isTeacher ? 'No assignments yet. Assign a bill to get started.' : 'No assignments yet.'}
              </p>
            ) : (
              <div className={styles.assignmentList}>
                {assignments.map(a => (
                  <div key={a.id} className={styles.assignmentCard}>
                    <div className={styles.assignmentTop}>
                      <button
                        className={styles.assignmentTitle}
                        onClick={() => {
                          const bd = a.bill_data || {}
                          const href = assignmentHref(bd)
                          if (href) {
                            navigate(href, {
                              state: {
                                bill: assignmentBill(bd),
                                assignment: a.id,
                                classroom: id,
                                assignmentInstructions: a.instructions || '',
                              },
                            })
                          }
                        }}
                      >
                        <span className={styles.billNum}>
                          {formatBillNumber(a.bill_data?.type || a.bill_data?.bill_type, a.bill_data?.number || a.bill_data?.bill_number)}
                        </span>
                        {(a.bill_data?.title || a.bill_id).slice(0, 100)}
                      </button>
                      {a.google_coursework_id && <span className={styles.googleBadge}>Google Classroom</span>}
                      {a.completed && <span className={styles.completedBadge}>Completed</span>}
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
                      {isTeacher && typeof a.completions === 'number' && (
                        <span className={styles.completionCount}>
                          {a.completions}/{a.totalStudents} completed
                        </span>
                      )}
                      {isTeacher && (
                        <button
                          className={styles.removeBtn}
                          onClick={() => handleRemoveAssignment(a.id)}
                        >
                          Remove
                        </button>
                      )}
                      {a.google_alternate_link && (
                        <a
                          className={styles.googleLink}
                          href={a.google_alternate_link}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Open in Classroom
                        </a>
                      )}
                      {isTeacher && a.google_coursework_id && (
                        <button
                          className={styles.syncBtn}
                          disabled={syncingId === a.id}
                          onClick={() => handleSyncGrades(a.id)}
                        >
                          {syncingId === a.id ? 'Syncing...' : 'Sync grades'}
                        </button>
                      )}
                    </div>

                    {isTeacher && a.totalStudents > 0 && (
                      <div className={styles.progressBar}>
                        <div
                          className={styles.progressFill}
                          style={{ width: `${Math.round((a.completions / a.totalStudents) * 100)}%` }}
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Students tab (teacher only) */}
        {tab === 'students' && isTeacher && (
          <div className={styles.tabContent}>
            {completionsLoading && !completionsData ? (
              <div className={styles.loading}>
                <div className={styles.spinner} />
                <span>Loading student data...</span>
              </div>
            ) : completionsError ? (
              <div className={styles.emptyState} role="alert">
                <p>{completionsError}</p>
                <button className={styles.back} onClick={loadCompletions}>Try again</button>
              </div>
            ) : !completionsData || completionsData.students.length === 0 ? (
              <p className={styles.emptyState}>No students yet. Share the join code to get started.</p>
            ) : (
              <>
              {completionsData.assignments.length === 0 && (
                <p className={styles.emptyState}>No assignments yet. Create one from the Assignments tab.</p>
              )}
              <div className={styles.completionGrid}>
                <div className={styles.gridScrollWrapper}>
                  <table className={styles.completionTable}>
                    <thead>
                      <tr>
                        <th className={styles.studentHeader}>Student</th>
                        {completionsData.assignments.map(a => (
                          <th key={a.id} className={styles.assignmentHeader}>
                            <span className={styles.assignmentHeaderType}>
                              {a.billType} {a.billNumber}
                            </span>
                            <span className={styles.assignmentHeaderTitle}>
                              {(a.title || '').slice(0, 40)}
                            </span>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {completionsData.students.map(student => (
                        <tr key={student.id} className={styles.studentRow}>
                          <td className={styles.studentName}>
                            <div className={styles.studentCell}>
                              <span>{student.name}</span>
                              <button
                                type="button"
                                className={styles.removeBtn}
                                disabled={removingId === student.memberId}
                                onClick={() => handleRemoveStudent(student)}
                                aria-label={`Remove ${student.name} from this class`}
                              >
                                Remove
                              </button>
                            </div>
                          </td>
                          {completionsData.assignments.map(a => {
                            const completion = completionsData.completions?.[student.id]?.[a.id]
                            return (
                              <td
                                key={a.id}
                                className={styles.completionCell}
                                title={completion
                                  ? `Completed ${new Date(completion.completedAt).toLocaleDateString()}${completion.timeSpent ? ' · ' + formatTimeSpent(completion.timeSpent) : ''}`
                                  : 'Not completed'
                                }
                              >
                                {completion ? (
                                  <Icon name="check" size={18} className={styles.checkmark} label={`Completed ${new Date(completion.completedAt).toLocaleDateString()}`} />
                                ) : (
                                  <span className={styles.pending} aria-label="Not completed">&mdash;</span>
                                )}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              </>
            )}
          </div>
        )}

        {/* Dashboard tab (teacher only) */}
        {tab === 'dashboard' && isTeacher && (
          <div className={styles.tabContent}>
            {statsError ? (
              <div className={styles.emptyState} role="alert">
                <p>Could not load class statistics. Check your connection and try again.</p>
                <button className={styles.back} onClick={() => loadStats()}>Try again</button>
              </div>
            ) : !stats ? (
              <div className={styles.loading}>
                <div className={styles.spinner} />
                <span>Loading stats...</span>
              </div>
            ) : (
              <>
                <div className={styles.kpiRow}>
                  <div className={styles.kpi}>
                    <div className={styles.kpiLabel}>Students</div>
                    <div className={styles.kpiValue}>{stats.totalStudents}</div>
                  </div>
                  <div className={styles.kpi}>
                    <div className={styles.kpiLabel}>Active This Week</div>
                    <div className={styles.kpiValue}>{stats.activeThisWeek}</div>
                  </div>
                  <div className={styles.kpi}>
                    <div className={styles.kpiLabel}>Assignments</div>
                    <div className={styles.kpiValue}>{(stats.assignments || []).length}</div>
                  </div>
                </div>

                {/* Per-assignment completion */}
                {(stats.assignments || []).length > 0 && (
                  <div className={styles.panel}>
                    <div className={styles.panelTitle}>Assignment Completion</div>
                    {stats.assignments.map(a => {
                      const pct = a.totalStudents > 0 ? Math.round((a.completions / a.totalStudents) * 100) : 0
                      return (
                        <div key={a.id} className={styles.statAssignment}>
                          <div className={styles.statAssignmentHeader}>
                            <span className={styles.statAssignmentTitle}>
                              {(a.title || a.billId).slice(0, 60)}
                            </span>
                            <span className={styles.statAssignmentPct}>{pct}%</span>
                          </div>
                          <div className={styles.progressBar}>
                            <div className={styles.progressFill} style={{ width: `${pct}%` }} />
                          </div>
                          <div className={styles.statAssignmentMeta}>
                            {a.completions}/{a.totalStudents} completed
                            {a.avgTimeSec && ` · Avg ${Math.round(a.avgTimeSec / 60)} min`}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                {/* Topic engagement */}
                {stats.topicsMinStudents && (
                  <div className={styles.panel}>
                    <div className={styles.panelTitle}>Topic Engagement</div>
                    <p>Shown once at least {stats.topicsMinStudents} students in the class have accounts, so no one student’s reading can be picked out.</p>
                  </div>
                )}
                {(stats.topicEngagement || []).length > 0 && (
                  <div className={styles.panel}>
                    <div className={styles.panelTitle}>Topic Engagement (assigned bills)</div>
                    {stats.topicEngagement.map(([topic, count]) => (
                      <div key={topic} className={styles.topicRow}>
                        <span className={styles.topicName}>{topic}</span>
                        <div className={styles.topicBar}>
                          <div
                            className={styles.topicFill}
                            style={{ width: `${(count / stats.topicEngagement[0][1]) * 100}%` }}
                          />
                        </div>
                        <span className={styles.topicCount}>{count}</span>
                      </div>
                    ))}
                  </div>
                )}

                <button className={styles.exportBtn} onClick={handleExport}>
                  Export CSV Report
                </button>
              </>
            )}
          </div>
        )}

        {/* Settings tab (teacher only) */}
        {tab === 'settings' && isTeacher && (
          <div className={styles.tabContent}>
            <div className={styles.panel}>
              <div className={styles.panelTitle}>Class Settings</div>
              <div className={styles.settingRow}>
                <span>Join Code</span>
                <div className={styles.settingActions}>
                  <span className={styles.code}>{classroom.join_code}</span>
                  <button className={styles.linkBtn} onClick={handleRegenerateCode}>
                    Regenerate
                  </button>
                </div>
              </div>
              <div className={styles.settingRow}>
                <span>Status</span>
                <button className={styles.linkBtn} onClick={handleArchive}>
                  {classroom.archived ? 'Unarchive' : 'Archive'} Class
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Student: leave option */}
        {!isTeacher && (
          <div style={{ marginTop: '2rem', textAlign: 'center' }}>
            <button className={styles.linkBtn} onClick={handleLeave} style={{ color: 'var(--status-failed)' }}>
              Leave this classroom
            </button>
          </div>
        )}

      </div>

      {showAssign && (
        <AssignBillModal
          classroomId={id}
          onClose={() => setShowAssign(false)}
          onAssigned={handleAssigned}
        />
      )}
    </main>
  )
}
