import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { getApiBase } from '../lib/api'
import { getSessionSafe } from '../lib/supabase'
import { resolveProfile, isPersonalizable } from '../lib/userProfile'
import { phCapture } from '../lib/posthog'
import { haptic } from '../lib/haptics'
import { ASK_LEDE, ASK_RULES, ASK_RULES_HEADING, ASK_CAUTION } from '../lib/askCopy'
import Button from './ui/Button.jsx'
import Icon from './ui/Icon.jsx'
import Skeleton from './ui/Skeleton.jsx'
import NonpartisanTag from './NonpartisanTag.jsx'
import { openInAppBrowser } from './OfficialLink.jsx'
import styles from './BillQA.module.css'

const API_BASE = getApiBase()
// Matches QUESTION_MAX_CHARS in api/billQuestions.js.
const MAX_CHARS = 500
// Show the character count once this close to the limit.
const COUNT_FROM = 80
const HISTORY_TURNS = 3
// The sticky nav's height plus a little air: a turn taller than the screen
// less this goes to the top when it's added, not above the question bar.
const NAV_CLEARANCE = 96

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

// The server's own words for a 429 (api/server.js askLimiter) when the body
// carries none.
const RATE_LIMITED = 'Lots of questions at once. Please wait a moment and try again.'
// How long a 429 holds the Try again button back when the response names no
// wait: Retry-After and RateLimit-Reset are only readable same-origin (the
// native app's cross-origin responses don't expose them).
const DEFAULT_WAIT_MS = 60 * 1000

// Milliseconds until the rate limit resets, from Retry-After (seconds or an
// HTTP date) or RateLimit-Reset (seconds, express-rate-limit's draft-6).
function retryWaitMs(resp) {
  for (const name of ['Retry-After', 'RateLimit-Reset']) {
    const raw = resp.headers.get(name)
    if (!raw) continue
    const secs = Number(raw)
    if (Number.isFinite(secs) && secs >= 0) return secs * 1000
    const at = Date.parse(raw)
    if (!Number.isNaN(at)) return Math.max(0, at - Date.now())
  }
  return DEFAULT_WAIT_MS
}

// Under reduced motion a jump, not a glide.
function scrollBehavior() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
  } catch {
    return 'auto'
  }
}

function isNative() {
  try { return Boolean(window.Capacitor?.isNativePlatform?.()) } catch { return false }
}

// A link out to an official page, as a text link with a 44px hit area. In the
// native app it opens the in-app browser (as OfficialLink does).
function SourceLink({ href, children }) {
  return (
    <a
      className={styles.sourceLink}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={event => {
        if (!isNative()) return
        event.preventDefault()
        openInAppBrowser(href)
      }}
    >
      {children}
      <Icon name="external" size={16} />
      {!isNative() && <span className={styles.srOnly}> (opens in a new tab)</span>}
    </a>
  )
}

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
 * The section carries id="ask", so /bill/...#ask (bill cards, the /ask page,
 * the jump button on the bill page) lands here.
 *
 * sourceUrl / sourceName: the bill's official text (Congress.gov or the state
 * legislature), where a quote's "Read on …" link goes. Without one the link
 * opens the in-app reader (onOpenFullText).
 */
export default function BillQA({ bill, analysis, user, onOpenFullText, sourceUrl, sourceName }) {
  const [turns, setTurns] = useState([])
  const [input, setInput] = useState('')
  // The Ask button is never pre-disabled; a too-short question says so here.
  const [tooShort, setTooShort] = useState(false)
  const [busy, setBusy] = useState(false)
  // After a 429: when asking is allowed again (ms since epoch), else 0.
  const [limitedUntil, setLimitedUntil] = useState(0)
  // A question typed while rate-limited: the hint says why nothing happened.
  const [heldByLimit, setHeldByLimit] = useState(false)
  const [rulesOpen, setRulesOpen] = useState(false)
  const sectionRef = useRef(null)
  const textareaRef = useRef(null)
  const lastTurnRef = useRef(null)
  const composerRef = useRef(null)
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
    const id = setTimeout(() => sectionRef.current?.scrollIntoView({ block: 'start', behavior: scrollBehavior() }), 150)
    return () => clearTimeout(id)
  }, [])

  // Declared before the scroll below: effects run in order, so on the first
  // question the padding is in place when the new turn is scrolled to.
  // While the bar is pinned, the page keeps its height clear at the bottom
  // whenever it scrolls something into view (tabbing through a long answer,
  // scrollIntoView above), so nothing focused ends up under it. Follows the
  // bar's height as the question box grows or a note appears.
  const pinned = turns.length > 0
  useEffect(() => {
    const bar = composerRef.current
    const root = document.documentElement
    if (!pinned || !bar) return
    const apply = () => { root.style.scrollPaddingBottom = `${bar.offsetHeight}px` }
    apply()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(apply) : null
    observer?.observe(bar)
    return () => { observer?.disconnect(); root.style.scrollPaddingBottom = '' }
  }, [pinned])

  // A new question lands just above the question box, which is pinned to
  // the bottom of the screen once there's a thread (.composerSticky). While
  // the answer loads, its space sits fully in view and everything after it
  // (the box's natural place, the rules, the rest of the bill page) is below
  // the screen, so a long answer grows under the box and moves nothing the
  // student can see. A short answer gives back the rest of the loading
  // space: the box rises to meet it (up to ~58px on a phone) and the top of
  // the rules shows under it. A small jump, accepted.
  useEffect(() => {
    if (turns.length === turnCountRef.current) return
    turnCountRef.current = turns.length
    const turn = lastTurnRef.current
    if (!turn) return
    // A short screen (iPhone SE with Safari's bars) can't fit the turn above
    // the bar under the nav: then the question goes to the top instead
    // (scroll-margin-top clears the nav).
    const bar = composerRef.current?.offsetHeight || 0
    const fits = turn.offsetHeight + bar <= window.innerHeight - NAV_CLEARANCE
    turn.scrollIntoView({ block: fits ? 'end' : 'start', behavior: scrollBehavior() })
  }, [turns.length])

  // The rate limit lifts on its own: Try again comes back then. Nothing is
  // re-sent automatically.
  useEffect(() => {
    if (!limitedUntil) return
    const id = setTimeout(() => { setLimitedUntil(0); setHeldByLimit(false) }, Math.max(0, limitedUntil - Date.now()))
    return () => clearTimeout(id)
  }, [limitedUntil])
  const limited = limitedUntil > 0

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
    // Ask pressed again while an answer loads: the box is already empty, so
    // the too-short message would be wrong. Nothing to do.
    if (inFlightRef.current) return
    if (limited) {
      setHeldByLimit(true)
      return
    }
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
    if (q.length < 3 || q.length > MAX_CHARS || inFlightRef.current || limited) return
    inFlightRef.current = true
    // A retry keeps its turn (same id, same place in the thread).
    const id = replaceId || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const history = turns
      .filter(t => t.status === 'done' && t.answer && t.id !== replaceId)
      .slice(-HISTORY_TURNS)
      // The quote rides along so the server can avoid showing it again. The
      // kind tells it a refusal apart from a real answer ("explain that last
      // part" after a refusal gets "which part?"), and a tradeoffs answer
      // carries its lists, which are what "simplify that" means there.
      .map(t => ({ q: t.q, a: historyAnswer(t), kind: t.kind, quote: t.quote || undefined }))

    setTurns(prev => (replaceId
      ? prev.map(t => (t.id === replaceId ? { id, q, status: 'pending' } : t))
      : [...prev, { id, q, status: 'pending' }]))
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
      if (resp.status === 429) {
        // No Try again until the limit resets, and no automatic retry.
        const until = Date.now() + retryWaitMs(resp)
        setLimitedUntil(until)
        updateTurn(id, { status: 'limited', error: data.error || RATE_LIMITED })
        return
      }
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

  // A suggestion chip or Try again goes away once it's used (the starters
  // when the thread starts, follow-ups when the next question is added, Try
  // again when its turn goes back to pending), which would drop focus to
  // <body>. Focus lands in the question box instead. A tap on a touch screen
  // would pop the keyboard over the answer being read, so there focus goes
  // to the question line it asked (no keyboard).
  function keepFocus(e, turnId) {
    let tapped = false
    try { tapped = e.detail > 0 && window.matchMedia('(pointer: coarse)').matches } catch { /* old browsers */ }
    if (!tapped) {
      textareaRef.current?.focus({ preventScroll: true })
      return
    }
    requestAnimationFrame(() => {
      const turns = sectionRef.current?.querySelectorAll('[data-question]')
      const target = turnId
        ? sectionRef.current?.querySelector(`[data-question="${CSS.escape(turnId)}"]`)
        : turns?.[turns.length - 1]
      target?.focus({ preventScroll: true })
    })
  }

  function askChip(e, text, source) {
    keepFocus(e)
    ask(text, source)
  }

  function retry(e, turn) {
    keepFocus(e, turn.id)
    ask(turn.q, 'retry', { replaceId: turn.id })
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
  const limitMessage = [...turns].reverse().find(t => t.status === 'limited')?.error || RATE_LIMITED
  const starterLabelId = `${headingId}-starters`

  return (
    <section id="ask" ref={sectionRef} className={styles.qa} aria-labelledby={headingId}>
      <header className={styles.header}>
        <div className={styles.headerText}>
          <h2 id={headingId} className={styles.heading}>Questions about this bill?</h2>
          <p className={styles.lede}>{ASK_LEDE}</p>
        </div>
        <NonpartisanTag />
      </header>

      {turns.length === 0 && (
        <div className={styles.starters}>
          <p id={starterLabelId} className={styles.chipsLabel}>Suggested questions</p>
          <div className={styles.chips} role="group" aria-labelledby={starterLabelId}>
            {STARTERS.map(s => (
              <button key={s} type="button" className={styles.chip} onClick={e => askChip(e, s, 'starter')} disabled={busy || limited}>
                {s}
              </button>
            ))}
          </div>
        </div>
      )}

      {turns.length > 0 && (
        // ph-no-capture keeps a student's typed questions out of PostHog
        // session recordings if those are ever switched on (the privacy
        // policy says we don't store questions).
        <ol className={`${styles.thread} ph-no-capture`} aria-live="polite">
          {turns.map(t => (
            <li key={t.id} ref={t === last ? lastTurnRef : null} className={styles.turn}>
              <p className={styles.question} data-question={t.id} tabIndex={-1}><span className={styles.srOnly}>You asked: </span>{t.q}</p>

              {/* A loading answer (a retry included) holds about a short
                  answer's space. The answer renders without it: the class
                  goes in the same render as the answer, no timer and no
                  height transition. A short answer then sits at its own
                  height (a small, accepted jump); a longer one grows down
                  under the pinned question box. Still lines, no shimmer. */}
              <div className={`${styles.answerBody} ${t.status === 'pending' ? styles.answerReserve : ''}`}>
                {t.status === 'pending' && (
                  <div className={styles.pending} role="status">
                    <p className={styles.pendingText}>Reading the bill…</p>
                    <Skeleton lines={4} className={styles.pendingLines} />
                  </div>
                )}

                {t.status === 'error' && (
                  <div className={styles.errorBox}>
                    <p className={styles.errorText}>
                      <Icon name="alert" size={20} className={styles.errorIcon} />
                      <span>{t.error}</span>
                    </p>
                    <Button variant="secondary" iconStart="refresh" onClick={e => retry(e, t)} disabled={busy || limited}>
                      Try again
                    </Button>
                  </div>
                )}

                {/* 429: the server's message, and Try again only once the
                    limit has reset. Never retried on its own. */}
                {t.status === 'limited' && (
                  <div className={styles.errorBox}>
                    <p className={`${styles.errorText} ${styles.limitText}`}>
                      <Icon name="clock" size={20} className={styles.errorIcon} />
                      <span>{t.error}</span>
                    </p>
                    {!limited && (
                      <Button variant="secondary" iconStart="refresh" onClick={e => retry(e, t)} disabled={busy}>
                        Try again
                      </Button>
                    )}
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
                          <h3 className={styles.tradeoffHeading}>Possible benefits</h3>
                          <ul>{t.tradeoffs.benefits.map((b, i) => <li key={i}>{b}</li>)}</ul>
                        </div>
                        <div className={styles.tradeoffCol}>
                          <h3 className={styles.tradeoffHeading}>Possible costs</h3>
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
                        {sourceUrl ? (
                          <SourceLink href={sourceUrl}>Read on {sourceName}</SourceLink>
                        ) : onOpenFullText ? (
                          <button type="button" className={styles.linkBtn} onClick={onOpenFullText}>
                            Read the full text<Icon name="arrowRight" size={16} />
                          </button>
                        ) : null}
                      </figure>
                    )}

                    {t.link && (
                      <p className={styles.learnMore}>
                        <span>Learn more:</span>
                        <SourceLink href={t.link.url}>{t.link.label}</SourceLink>
                      </p>
                    )}

                    {t.kind === 'not_in_bill' && onOpenFullText && (
                      <button type="button" className={styles.linkBtn} onClick={onOpenFullText}>
                        Search the full text yourself<Icon name="arrowRight" size={16} />
                      </button>
                    )}

                    <div className={styles.meta}>
                      {t.personalized && <span className={styles.metaNote}>Based on your profile</span>}
                      {!t.flag && (
                        <button type="button" className={styles.flagBtn} onClick={() => updateTurn(t.id, { flag: 'choosing' })}>
                          Flag this answer
                        </button>
                      )}
                      {t.flag === 'sending' && <span className={styles.metaNote} role="status">Sending…</span>}
                      {t.flag === 'sent' && <span className={styles.metaNote} role="status">Thanks. We review every flagged answer.</span>}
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
                          <button key={f} type="button" className={styles.chip} onClick={e => askChip(e, f, 'follow_up')} disabled={busy || limited}>
                            {f}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}

      {/* Pinned to the bottom of the screen once a thread exists, so the
          question box and its note stay put while an answer grows above. */}
      <div ref={composerRef} className={pinned ? styles.composerSticky : undefined}>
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
          {/* Secondary: the bill page's primary is the profile or assignment
              action. No spinner while an answer loads: the thread shows it. */}
          <Button type="submit" variant="secondary" className={styles.send} aria-disabled={busy || undefined}>
            Ask
          </Button>
        </form>
        <div id={hintId} className={styles.hint}>
          {heldByLimit && limited ? (
            <span role="status">{limitMessage}</span>
          ) : tooShort && !overLimit ? (
            <span className={styles.overLimit} role="alert">
              Type a question of at least 3 characters, or tap one of the suggestions above.
            </span>
          ) : overLimit ? (
            <span className={styles.overLimit} role="alert">
              Your question is <span className={styles.figure}>{-remaining}</span> {-remaining === 1 ? 'character' : 'characters'} over the <span className={styles.figure}>{MAX_CHARS}</span>-character limit. Shorten it to ask.
            </span>
          ) : (
            <span>{ASK_CAUTION}</span>
          )}
          {remaining <= COUNT_FROM && (
            <span className={`${styles.counter} ${overLimit ? styles.counterOver : ''}`}>
              {input.length}/{MAX_CHARS}
            </span>
          )}
        </div>
      </div>

      <details className={styles.rules} onToggle={e => setRulesOpen(e.currentTarget.open)}>
        <summary className={styles.rulesSummary}>
          <span>{ASK_RULES_HEADING}</span>
          <Icon name={rulesOpen ? 'chevronUp' : 'chevronDown'} size={20} />
        </summary>
        <ul className={styles.rulesList}>
          {ASK_RULES.map(rule => <li key={rule}>{rule}</li>)}
        </ul>
      </details>
    </section>
  )
}
