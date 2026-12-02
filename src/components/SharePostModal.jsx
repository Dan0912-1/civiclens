import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from '../context/AuthContext'
import { getApiBase } from '../lib/api'
import { resolveProfile } from '../lib/userProfile'
import { stripBillForPersonalize } from '../lib/billId'
import { haptic } from '../lib/haptics'
import Icon from './ui/Icon.jsx'
import IconButton from './ui/IconButton.jsx'
import styles from './SharePostModal.module.css'

const PLATFORMS = [
  { id: 'instagram', label: 'Instagram', maxLen: 220 },
  { id: 'x',         label: 'X',         maxLen: 270 },
  { id: 'threads',   label: 'Threads',   maxLen: 480 },
  { id: 'tiktok',    label: 'TikTok',    maxLen: 300 },
]

export default function SharePostModal({ isOpen, onClose, bill, analysis }) {
  const { user } = useAuth()
  const [platform, setPlatform] = useState('instagram')
  const [perspective, setPerspective] = useState('')
  const [drafts, setDrafts] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [copiedIdx, setCopiedIdx] = useState(null)

  // Reset state whenever the modal closes so the next open is clean
  useEffect(() => {
    if (!isOpen) {
      // Drop any in-flight generate(): clearing the ref makes its catch and
      // finally stand down, so a late timeout can't play an error haptic
      // (or set an error) for a modal that is no longer on screen.
      abortRef.current?.abort()
      abortRef.current = null
      setLoading(false)
      setDrafts([])
      setError('')
      setPerspective('')
      setCopiedIdx(null)
      setPlatform('instagram')
    }
  }, [isOpen])

  const modalRef = useRef(null)
  // Supersede guard + timeout: a second "Regenerate" tap aborts the first
  // request (its late response could otherwise overwrite the fresh drafts),
  // and a wedged connection can't leave the modal spinning forever.
  //
  // Declared with the other hooks, ABOVE the `!isOpen` early return. It used
  // to sit below it, so opening the modal rendered one more hook than the
  // closed render did — React threw "Rendered more hooks than during the
  // previous render" and the ErrorBoundary replaced the whole page with
  // "Something went wrong" the moment anyone tapped share on a personalized
  // bill card.
  const abortRef = useRef(null)

  useEffect(() => {
    if (!isOpen) return
    const previouslyFocused = document.activeElement
    const modal = modalRef.current
    if (!modal) return

    const focusableSelector = 'a[href], button:not([disabled]), textarea, input:not([disabled]), select, [tabindex]:not([tabindex="-1"])'
    const getFocusable = () => Array.from(modal.querySelectorAll(focusableSelector))

    const focusable = getFocusable()
    if (focusable.length) focusable[0].focus()

    function handleKeyDown(e) {
      if (e.key !== 'Tab') return
      const els = getFocusable()
      if (!els.length) return
      const first = els[0]
      const last = els[els.length - 1]
      if (e.shiftKey) {
        if (document.activeElement === first) { e.preventDefault(); last.focus() }
      } else {
        if (document.activeElement === last) { e.preventDefault(); first.focus() }
      }
    }

    modal.addEventListener('keydown', handleKeyDown)
    return () => {
      modal.removeEventListener('keydown', handleKeyDown)
      if (previouslyFocused && previouslyFocused.focus) previouslyFocused.focus()
    }
  }, [isOpen])

  if (!isOpen) return null

  async function generate() {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const timeoutId = setTimeout(() => controller.abort(), 30000)

    setLoading(true)
    setError('')
    setDrafts([])
    setCopiedIdx(null)
    try {
      // Cache first, Supabase second — the same resolution the rest of the app
      // uses, so a signed-in student in a fresh tab still gets a draft written
      // in their voice instead of a generic one.
      const profile = (await resolveProfile(user)) || {}

      const resp = await fetch(`${getApiBase()}/api/share-post`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bill: stripBillForPersonalize(bill), analysis, profile, platform, perspective }),
        signal: controller.signal,
      })
      const data = await resp.json()
      if (controller.signal.aborted) return
      if (!resp.ok) throw new Error(data.error || 'Failed to generate drafts')
      setDrafts(data.drafts || [])
    } catch (err) {
      // Superseded by a newer generate() — that call owns the UI state now
      if (abortRef.current !== controller) return
      haptic.error()
      setError(err.name === 'AbortError'
        ? 'The request timed out. Please try again.'
        : err.message || 'Something went wrong')
    } finally {
      clearTimeout(timeoutId)
      if (abortRef.current === controller) setLoading(false)
    }
  }

  function copyDraft(text, idx) {
    // navigator.clipboard is missing on older browsers; calling into it threw.
    // Success haptic only once the copy has actually landed.
    try { navigator.clipboard?.writeText(text)?.then(() => haptic.success(), () => {}) } catch {}
    setCopiedIdx(idx)
    setTimeout(() => setCopiedIdx(null), 2000)
  }

  function shareDraft(text) {
    // No haptic for opening the share sheet; the copy fallback plays success.
    if (navigator.share) {
      navigator.share({ text }).catch(() => {})
    } else {
      copyDraft(text, -1)
    }
  }

  const platformSpec = PLATFORMS.find(p => p.id === platform) || PLATFORMS[0]

  // Render via portal so a `transform` on any ancestor (e.g. BillCard's
  // staggered-entry animation) doesn't break position:fixed on the overlay.
  return createPortal(
    <div className={styles.overlay} onClick={onClose} onKeyDown={e => { if (e.key === 'Escape') onClose() }}>
      <div ref={modalRef} className={styles.modal} onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
        <span className={styles.closeBtn}><IconButton icon="close" label="Close" onClick={onClose} /></span>

        <h2 className={styles.heading}>Share your take</h2>
        <p className={styles.sub}>
          Generate 3 short drafts you can post about this bill. Edit before sharing.
        </p>

        <div className={styles.section}>
          <label className={styles.label}>Platform</label>
          <div className={styles.platformRow}>
            {PLATFORMS.map(p => (
              <button
                key={p.id}
                className={`${styles.platformBtn} ${platform === p.id ? styles.platformBtnActive : ''}`}
                onClick={() => { if (platform !== p.id) haptic.selection(); setPlatform(p.id); setDrafts([]) }}
                type="button"
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className={styles.section}>
          <label className={styles.label} htmlFor="perspective">
            Your take <span className={styles.optional}>(optional)</span>
          </label>
          <textarea
            id="perspective"
            className={styles.textarea}
            placeholder="What do you think about this bill? One line is enough. We'll work it into the drafts."
            value={perspective}
            onChange={e => setPerspective(e.target.value.slice(0, 500))}
            rows={3}
            maxLength={500}
          />
          <div className={styles.charCount}>{perspective.length}/500</div>
        </div>

        <button
          className={styles.generateBtn}
          onClick={generate}
          disabled={loading}
          type="button"
        >
          {loading ? 'Writing your drafts…' : drafts.length ? 'Regenerate' : 'Write my drafts'}
        </button>

        {error && <div className={styles.error}>{error}</div>}

        {drafts.length > 0 && (
          <div className={styles.drafts}>
            {drafts.map((d, i) => (
              <div key={i} className={styles.draft}>
                <div className={styles.draftHeader}>
                  <span className={styles.angle}>{d.angle}</span>
                  <span className={styles.charLen}>
                    {d.text.length}/{platformSpec.maxLen}
                  </span>
                </div>
                <p className={styles.draftText}>{d.text}</p>
                <div className={styles.draftActions}>
                  <button
                    className={styles.copyBtn}
                    onClick={() => copyDraft(d.text, i)}
                    type="button"
                  >
                    {copiedIdx === i
                      ? <><Icon name="check" size={16} /> Copied</>
                      : 'Copy'}
                  </button>
                  <button
                    className={styles.shareBtn}
                    onClick={() => shareDraft(d.text)}
                    type="button"
                  >
                    Share
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}
