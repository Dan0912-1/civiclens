import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { getApiBase } from '../lib/api'
import { getSessionSafe } from '../lib/supabase'
import { resolveProfile, isPersonalizable } from '../lib/userProfile'
import { phCapture } from '../lib/posthog'
import { haptic } from '../lib/haptics'
import Button from './ui/Button.jsx'
import Icon from './ui/Icon.jsx'
import styles from './BillQA.module.css'

const API_BASE = getApiBase()
// Matches QUESTION_MAX_CHARS in api/billQuestions.js.
const MAX_CHARS = 500
// Show the character count once this close to the limit.
const COUNT_FROM = 80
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
  civics: 'General civics',
  clarify: 'Quick check',
}
const MUTED_KINDS = new Set(['not_in_bill', 'off_topic', 'civics', 'clarify'])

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

// The text of an earlier turn as the server should see it.
function historyAnswer(turn) {
  const t = turn.tradeoffs
  if (!t?.benefits?.length) return turn.answer
  const list = items => items.map(i => `- ${i}`).join('\n')
  return `${turn.answer}\n\nPossible benefits:\n${list(t.benefits)}\n\nPossible costs:\n${list(t.costs || [])}`
}

/**
 * The server keeps paragraph breaks and "- " list lines in an answer
 * (api/billQuestions.js cleanMultiline). Render them as paragraphs and lists
 * instead of one dense block.
 */
function AnswerText({ text }) {
  const blocks = []
  for (const chunk of String(text || '').split(/\n{2,}/)) {
    let para = []
    let list = []
    const flushPara = () => { if (para.length) blocks.push({ type: 'p', lines: para }); para = [] }
    const flushList = () => { if (list.length) blocks.push({ type: 'ul', lines: list }); list = [] }
    for (const raw of chunk.split('\n')) {
      const line = raw.trim()
      if (!line) continue
      if (line.startsWith('- ')) { flushPara(); list.push(line.slice(2)) } else { flushList(); para.push(line) }
    }
    flushPara()
    flushList()
  }
  return (
    <div className={styles.answer}>
      {blocks.map((b, i) => (b.type === 'ul'
        ? <ul key={i}>{b.lines.map((l, j) => <li key={j}>{l}</li>)}</ul>
        : <p key={i}>{b.lines.join(' ')}</p>))}
    </div>
  )
}

/**
 * Follow-up questions on a bill. Answers come from the bill's own text via
 * POST /api/bill-question, which screens every reply for one-sided language
 * before it gets here. The thread lives in component state only; BillDetail
 * keys this component by bill, so moving to another bill starts fresh.
 *
 * The section carries id="ask", so /bill/...#ask (bill cards, the jump
 * button on the bill page) lands here.
 */
export default function BillQA({ bill, analysis, user, onOpenFullText }) {
  const [turns, setTurns] = useState([])
  const [input, setInput] = useState('')
  // The Ask button is never pre-disabled; a too-short question says so here.
  const [tooShort, setTooShort] = useState(false)
  const [busy, setBusy] = useState(false)
  const sectionRef = useRef(null)
  const textareaRef = useRef(null)
  const lastTurnRef = useRef(null)
  const turnCountRef = useRef(0)
  // `busy` is state, so two taps before the next render would both see it
  // false. The ref closes that gap.
  const inFlightRef = useRef(false)
  // A failed Ask plays the error haptic only while the answer area is still
  // on screen; after the student has left the page there's nothing to feel.
  const mountedRef = useRef(true)
  useEffect(() => () => { mountedRef.current = false }, [])
  const headingId = useId()
  const inputId = useId()
  const hintId = useId()

  // Arriving from a bill card's "Ask CapitolKey" link (or any #ask URL).
  useEffect(() => {
    if (window.location.hash !== '#ask') return
    const id = setTimeout(() => sectionRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 150)
    return () => clearTimeout(id)
  }, [])

  // Bring the newest question into view when it's added, without yanking the
  // page around while the answer streams in below it.
  useEffect(() => {
    if (turns.length === turnCountRef.current) return
    turnCountRef.current = turns.length
    lastTurnRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [turns.length])

  // Grow the box with the question so a long one stays readable while it's
  // being written. Capped by max-height in CSS, then it scrolls.
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    // Empty: rows={1} and min-height size it. Measuring here instead caught
    // the box mid-layout on phones and froze it at two lines.
    if (!input) return
    el.style.height = `${el.scrollHeight}px`
  }, [input])

  function updateTurn(id, patch) {
    setTurns(prev => prev.map(t => (t.id === id ? { ...t, ...patch } : t)))
  }

  // Typed questions validate inline; over the limit, the hint below already
  // says so (and ask() refuses it).
  function askTyped() {
    if (input.replace(/\s+/g, ' ').trim().length < 3) {
      setTooShort(true)
      textareaRef.current?.focus()
      return
    }
    setTooShort(false)
    ask(input, 'typed')
  }

  async function ask(raw, source = 'typed', { replaceId } = {}) {
    const q = String(raw || '').replace(/\s+/g, ' ').trim()
    // Over the limit is refused, never trimmed: a cut question gets an
    // answer to something the student didn't ask.
    if (q.length < 3 || q.length > MAX_CHARS || inFlightRef.current) return
    inFlightRef.current = true
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const history = turns
      .filter(t => t.status === 'done' && t.answer && t.id !== replaceId)
      .slice(-HISTORY_TURNS)
      // The quote rides along so the server can avoid showing it again. The
      // kind tells it a refusal apart from a real answer ("explain that last
      // part" after a refusal gets "which part?"), and a tradeoffs answer
      // carries its lists, which are what "simplify that" means there.
      .map(t => ({ q: t.q, a: historyAnswer(t), kind: t.kind, quote: t.quote || undefined }))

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
          // Every quote shown in this conversation, not just the last few
          // turns', so none comes back later.
          shownQuotes: turns.map(t => t.quote).filter(Boolean),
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
        tradeoffs: data.tradeoffs || null,
        link: data.link?.url ? data.link : null,
        followUps: Array.isArray(data.followUps) ? data.followUps : [],
        personalized: !!data.personalized,
      })
      phCapture('bill_question_answered', {
        source,
        kind: data.kind || 'answer',
        has_quote: !!data.quote,
        has_tradeoffs: !!data.tradeoffs,
      })
    } catch (err) {
      if (mountedRef.current) haptic.error()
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
  const overLimit = remaining < 0

  return (
    <section id="ask" ref={sectionRef} className={styles.qa} aria-labelledby={headingId}>
      <header className={styles.header}>
        <div className={styles.headerText}>
          <h2 id={headingId} className={styles.heading}>Questions about this bill?</h2>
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
                        <span className={`${styles.kindLabel} ${MUTED_KINDS.has(t.kind) ? styles.kindMuted : ''}`}>
                          {KIND_LABELS[t.kind]}
                        </span>
                      )}
                      <AnswerText text={t.answer} />

                      {t.tradeoffs && (
                        <div className={styles.tradeoffs}>
                          <div className={styles.tradeoffCol}>
                            <div className={styles.tradeoffHeading}>Possible benefits</div>
                            <ul>{t.tradeoffs.benefits.map((b, i) => <li key={i}>{b}</li>)}</ul>
                          </div>
                          <div className={styles.tradeoffCol}>
                            <div className={styles.tradeoffHeading}>Possible costs</div>
                            <ul>{t.tradeoffs.costs.map((c, i) => <li key={i}>{c}</li>)}</ul>
                          </div>
                          <p className={styles.tradeoffNote}>
                            Both lists come from what the bill requires. Which matters more is your call.
                          </p>
                        </div>
                      )}

                      {t.quote && (
                        <figure className={styles.quote}>
                          <figcaption className={styles.quoteLabel}>From the bill text</figcaption>
                          <blockquote className={styles.quoteText}>&ldquo;{t.quote}&rdquo;</blockquote>
                        </figure>
                      )}

                      {t.link && (
                        <p className={styles.learnMore}>
                          Learn more:{' '}
                          <a href={t.link.url} target="_blank" rel="noopener noreferrer">{t.link.label}<Icon name="external" size={14} className={styles.inlineIcon} /></a>
                        </p>
                      )}

                      {t.kind === 'not_in_bill' && onOpenFullText && (
                        <button type="button" className={styles.linkBtn} onClick={onOpenFullText}>
                          Search the full text yourself<Icon name="arrowRight" size={14} className={styles.inlineIcon} />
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
                        <div
                          className={`${styles.chips} ${styles.followUps}`}
                          role="group"
                          aria-label={t.kind === 'clarify' ? 'Pick the part you mean' : 'Suggested follow-up questions'}
                        >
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
        onSubmit={e => { e.preventDefault(); askTyped() }}
      >
        <label htmlFor={inputId} className={styles.srOnly}>Ask a question about this bill</label>
        <textarea
          id={inputId}
          ref={textareaRef}
          className={`${styles.input} ${overLimit ? styles.inputOver : ''}`}
          rows={1}
          value={input}
          onChange={e => {
            setInput(e.target.value)
            if (tooShort && e.target.value.trim().length >= 3) setTooShort(false)
          }}
          onKeyDown={e => {
            // Enter asks, Shift+Enter is a new line. isComposing keeps an IME
            // (Chinese, Japanese, Korean input) from sending mid-word.
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              askTyped()
            }
          }}
          // Short enough to fit beside the Ask button at 390px.
          placeholder={turns.length ? 'Ask a follow-up…' : 'Ask about this bill…'}
          enterKeyHint="send"
          autoComplete="off"
          aria-invalid={overLimit || tooShort || undefined}
          aria-describedby={hintId}
        />
        {/* Secondary: the bill page's primary is the profile or assignment action. */}
        <Button type="submit" variant="secondary" className={styles.send} loading={busy}>
          Ask
        </Button>
      </form>
      <div id={hintId} className={styles.hint}>
        {tooShort && !overLimit ? (
          <span className={styles.overLimit} role="alert">
            Type a question of at least 3 characters, or tap one of the suggestions above.
          </span>
        ) : overLimit ? (
          <span className={styles.overLimit} role="alert">
            Your question is {-remaining} {-remaining === 1 ? 'character' : 'characters'} over the {MAX_CHARS}-character limit. Shorten it to ask.
          </span>
        ) : (
          <span>AI can make mistakes. Check the full text for anything important, and leave out personal details like your name or school.</span>
        )}
        {remaining <= COUNT_FROM && (
          <span className={`${styles.counter} ${overLimit ? styles.counterOver : ''}`}>
            {input.length}/{MAX_CHARS}
          </span>
        )}
      </div>

      <details className={styles.rules}>
        <summary className={styles.rulesSummary}>How CapitolKey keeps answers neutral</summary>
        <ul className={styles.rulesList}>
          <li>Answers about this bill come only from its text and official summary. General civics questions get a short textbook answer and a link to an official source.</li>
          <li>No opinions on whether the bill is good or bad, and no advice on what to support.</li>
          <li>Pros and cons come in equal numbers, all from what the bill requires.</li>
          <li>No predictions about whether it will pass.</li>
          <li>Nothing about which party or politician is right. Questions about elections and candidates get the same fixed reply every time.</li>
          <li>Every answer is checked for one-sided wording before you see it, and quotes are only shown if they match the bill word for word.</li>
        </ul>
      </details>
    </section>
  )
}
