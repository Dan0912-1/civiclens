import { useEffect, useId, useRef, useState } from 'react'
import { getApiBase } from '../lib/api'
import { getSessionSafe } from '../lib/supabase'
import { resolveProfile, isPersonalizable } from '../lib/userProfile'
import { phCapture } from '../lib/posthog'
import styles from './BillQA.module.css'

const API_BASE = getApiBase()
const MAX_CHARS = 300
const HISTORY_TURNS = 3

const STARTERS = [
  'How could this affect me?',
  'When would this take effect?',
  'What are the tradeoffs?',
  'What happens next for this bill?',
]

// Kinds come from POST /api/bill-question (api/billQuestions.js). A plain
// answer gets no label; the rest say why the reply isn't a straight answer.
const KIND_LABELS = {
  opinion: 'Staying neutral',
  electoral: 'Staying neutral',
  neutral_fallback: 'Staying neutral',
  not_in_bill: 'Not in the bill text',
  off_topic: 'Outside this bill',
}

// Codes match the answer_flags.reason check constraint
// (supabase/create_answer_flags_table.sql).
const FLAG_REASONS = [
  { code: 'takes_a_side', label: 'Takes a side' },
  { code: 'inaccurate', label: 'Wrong or made up' },
  { code: 'other', label: 'Something else' },
]

function friendlyError(err) {
  // AbortSignal.timeout rejects with a TimeoutError, not an AbortError.
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
    return 'That took too long. Please try again.'
  }
  if (err instanceof TypeError) {
    return "Couldn't reach CapitolKey. Check your connection and try again."
  }
  return err?.message || 'Could not answer that right now. Please try again.'
}

/**
 * Follow-up questions on a bill. Answers come from the bill's own text via
 * POST /api/bill-question, which screens every reply for one-sided language
 * before it gets here. The thread lives in component state only; BillDetail
 * keys this component by bill, so moving to another bill starts fresh.
 */
export default function BillQA({ bill, analysis, user, onOpenFullText }) {
  const [turns, setTurns] = useState([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const lastTurnRef = useRef(null)
  const turnCountRef = useRef(0)
  // `busy` is state, so two taps before the next render would both see it
  // false. The ref closes that gap.
  const inFlightRef = useRef(false)
  const headingId = useId()
  const inputId = useId()
  const hintId = useId()

  // Bring the newest question into view when it's added, without yanking the
  // page around while the answer streams in below it.
  useEffect(() => {
    if (turns.length === turnCountRef.current) return
    turnCountRef.current = turns.length
    lastTurnRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [turns.length])

  function updateTurn(id, patch) {
    setTurns(prev => prev.map(t => (t.id === id ? { ...t, ...patch } : t)))
  }

  async function ask(raw, source = 'typed', { replaceId } = {}) {
    const q = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS)
    if (q.length < 3 || inFlightRef.current) return
    inFlightRef.current = true
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const history = turns
      .filter(t => t.status === 'done' && t.answer && t.id !== replaceId)
      .slice(-HISTORY_TURNS)
      .map(t => ({ q: t.q, a: t.answer }))

    setTurns(prev => [...prev.filter(t => t.id !== replaceId), { id, q, status: 'pending' }])
    if (source === 'typed') setInput('')
    setBusy(true)

    try {
      const [profile, session] = await Promise.all([
        resolveProfile(user, isPersonalizable).catch(() => null),
        user ? getSessionSafe() : Promise.resolve(null),
      ])
      const headers = { 'Content-Type': 'application/json' }
      // Signed-in students get their own rate-limit bucket instead of sharing
      // the school's IP with the whole class.
      if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`
      const resp = await fetch(`${API_BASE}/api/bill-question`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          bill,
          question: q,
          history,
          profile: profile || undefined,
          analysis: analysis
            ? {
              headline: analysis.headline,
              summary: analysis.summary,
              if_it_passes: analysis.if_it_passes,
              if_it_fails: analysis.if_it_fails,
            }
            : undefined,
        }),
        signal: AbortSignal.timeout(40000),
      })
      const data = await resp.json().catch(() => ({}))
      if (!resp.ok) throw new Error(data.error || 'Could not answer that right now. Please try again.')
      updateTurn(id, {
        status: 'done',
        kind: data.kind || 'answer',
        answer: data.answer || '',
        quote: data.quote || null,
        followUps: Array.isArray(data.followUps) ? data.followUps : [],
        personalized: !!data.personalized,
      })
      phCapture('bill_question_answered', { source, kind: data.kind || 'answer', has_quote: !!data.quote })
    } catch (err) {
      updateTurn(id, { status: 'error', error: friendlyError(err) })
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }

  async function sendFlag(turn, reason) {
    updateTurn(turn.id, { flag: 'sending' })
    try {
      // Saved to answer_flags with no account, email or IP attached (see the
      // Privacy policy). The server never reads a user here, so no auth
      // header is sent.
      const resp = await fetch(`${API_BASE}/api/answer-flags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason: reason.code,
          kind: turn.kind,
          personalized: !!turn.personalized,
          question: turn.q,
          answer: turn.answer,
          quote: turn.quote || undefined,
          bill: {
            type: bill.type,
            number: bill.number,
            congress: bill.congress,
            state: bill.state,
            session: bill.session,
            isStateBill: bill.isStateBill,
            title: bill.title,
          },
          page: window.location.pathname,
        }),
        signal: AbortSignal.timeout(15000),
      })
      if (!resp.ok) throw new Error('flag failed')
      updateTurn(turn.id, { flag: 'sent' })
      phCapture('bill_answer_flagged', { reason: reason.code, kind: turn.kind })
    } catch {
      updateTurn(turn.id, { flag: 'error' })
    }
  }

  const last = turns[turns.length - 1]
  const remaining = MAX_CHARS - input.length

  return (
    <section className={styles.qa} aria-labelledby={headingId}>
      <header className={styles.header}>
        <div className={styles.headerText}>
          <span className={styles.eyebrow}>Ask CapitolKey</span>
          <h3 id={headingId} className={styles.heading}>Questions about this bill?</h3>
          <p className={styles.lede}>
            Answers are drawn from the bill&apos;s own text, in plain language. CapitolKey doesn&apos;t take sides.
          </p>
        </div>
        <span className={styles.neutralBadge}>
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
            <path d="M12 3v18M5 7h14M5 7l-3 7h6zM19 7l-3 7h6zM8 21h8" />
          </svg>
          Nonpartisan
        </span>
      </header>

      {turns.length === 0 && (
        <div className={styles.chips} role="group" aria-label="Suggested questions">
          {STARTERS.map(s => (
            <button key={s} type="button" className={styles.chip} onClick={() => ask(s, 'starter')} disabled={busy}>
              {s}
            </button>
          ))}
        </div>
      )}

      {turns.length > 0 && (
        // ph-no-capture keeps a student's typed questions out of PostHog
        // session recordings if those are ever switched on (the privacy
        // policy says we don't store questions).
        <ol className={`${styles.thread} ph-no-capture`} aria-live="polite">
          {turns.map(t => (
            <li key={t.id} ref={t === last ? lastTurnRef : null} className={styles.turn}>
              <div className={styles.questionRow}>
                <span className={styles.marker} aria-hidden="true">Q</span>
                <p className={styles.question}><span className={styles.srOnly}>You asked: </span>{t.q}</p>
              </div>

              <div className={styles.answerRow}>
                <span className={`${styles.marker} ${styles.markerAnswer}`} aria-hidden="true">A</span>
                <div className={styles.answerBody}>
                  {t.status === 'pending' && (
                    <div className={styles.thinking} role="status">
                      <span className={styles.dots} aria-hidden="true"><i /><i /><i /></span>
                      Reading the bill…
                    </div>
                  )}

                  {t.status === 'error' && (
                    <div className={styles.errorBox}>
                      <span>{t.error}</span>
                      <button type="button" className={styles.linkBtn} onClick={() => ask(t.q, 'retry', { replaceId: t.id })} disabled={busy}>
                        Try again
                      </button>
                    </div>
                  )}

                  {t.status === 'done' && (
                    <>
                      {KIND_LABELS[t.kind] && (
                        <span className={`${styles.kindLabel} ${t.kind === 'not_in_bill' || t.kind === 'off_topic' ? styles.kindMuted : ''}`}>
                          {KIND_LABELS[t.kind]}
                        </span>
                      )}
                      <p className={styles.answer}>{t.answer}</p>

                      {t.quote && (
                        <figure className={styles.quote}>
                          <figcaption className={styles.quoteLabel}>From the bill text</figcaption>
                          <blockquote className={styles.quoteText}>&ldquo;{t.quote}&rdquo;</blockquote>
                        </figure>
                      )}

                      {t.kind === 'not_in_bill' && onOpenFullText && (
                        <button type="button" className={styles.linkBtn} onClick={onOpenFullText}>
                          Search the full text yourself →
                        </button>
                      )}

                      <div className={styles.meta}>
                        {t.personalized && <span className={styles.metaNote}>Based on your profile</span>}
                        {!t.flag && (
                          <button type="button" className={styles.flagBtn} onClick={() => updateTurn(t.id, { flag: 'choosing' })}>
                            Flag this answer
                          </button>
                        )}
                        {t.flag === 'sending' && <span className={styles.metaNote}>Sending…</span>}
                        {t.flag === 'sent' && <span className={styles.metaNote}>Thanks. We review every flagged answer.</span>}
                        {t.flag === 'error' && (
                          <button type="button" className={styles.flagBtn} onClick={() => updateTurn(t.id, { flag: 'choosing' })}>
                            Couldn&apos;t send. Try again
                          </button>
                        )}
                      </div>

                      {t.flag === 'choosing' && (
                        <div className={styles.flagChoices} role="group" aria-label="What's wrong with this answer?">
                          <span className={styles.flagPrompt}>What&apos;s wrong with it?</span>
                          {FLAG_REASONS.map(reason => (
                            <button key={reason.code} type="button" className={styles.flagChoice} onClick={() => sendFlag(t, reason)}>
                              {reason.label}
                            </button>
                          ))}
                          <button type="button" className={styles.linkBtn} onClick={() => updateTurn(t.id, { flag: undefined })}>
                            Cancel
                          </button>
                        </div>
                      )}

                      {t === last && t.followUps?.length > 0 && (
                        <div className={`${styles.chips} ${styles.followUps}`} role="group" aria-label="Suggested follow-up questions">
                          {t.followUps.map(f => (
                            <button key={f} type="button" className={styles.chip} onClick={() => ask(f, 'follow_up')} disabled={busy}>
                              {f}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}

      <form
        className={styles.form}
        onSubmit={e => { e.preventDefault(); ask(input, 'typed') }}
      >
        <label htmlFor={inputId} className={styles.srOnly}>Ask a question about this bill</label>
        <input
          id={inputId}
          className={styles.input}
          type="text"
          value={input}
          onChange={e => setInput(e.target.value.slice(0, MAX_CHARS))}
          placeholder={turns.length ? 'Ask a follow-up…' : 'Ask anything about this bill…'}
          maxLength={MAX_CHARS}
          enterKeyHint="send"
          autoComplete="off"
          aria-describedby={hintId}
        />
        <button type="submit" className={styles.send} disabled={busy || input.trim().length < 3}>
          {busy ? 'Asking…' : 'Ask'}
        </button>
      </form>
      <div id={hintId} className={styles.hint}>
        <span>AI can make mistakes. Check the full text for anything important, and leave out personal details like your name or school.</span>
        {remaining <= 50 && <span className={styles.counter}>{remaining} left</span>}
      </div>

      <details className={styles.rules}>
        <summary className={styles.rulesSummary}>How CapitolKey keeps answers neutral</summary>
        <ul className={styles.rulesList}>
          <li>Answers come only from this bill&apos;s text and its official summary.</li>
          <li>No opinions on whether the bill is good or bad, and no advice on what to support.</li>
          <li>No predictions about whether it will pass.</li>
          <li>Nothing about which party or politician is right. Questions about elections and candidates get the same fixed reply every time.</li>
          <li>Every answer is checked for one-sided wording before you see it, and quotes are only shown if they match the bill word for word.</li>
        </ul>
      </details>
    </section>
  )
}
