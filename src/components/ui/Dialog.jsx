import { useEffect, useId, useRef, useState } from 'react'
import IconButton from './IconButton.jsx'
import styles from './Dialog.module.css'

// Dialog / Sheet on the native <dialog> element: showModal() gives a real
// modal (inert page behind, focus moved in, Escape to close, focus returned
// to the opener on close). The page behind is inert, but Tab can still leave
// the dialog for the browser's own UI (focus lands on the body, no ring), so
// Tab and Shift+Tab wrap between the dialog's first and last controls.
//
// onClosed runs once the dialog has fully closed (after the exit), for a
// caller that wants focus somewhere other than the opener: the native
// welcome has no opener, so without it focus is left on the body.
//
//   <Dialog open={open} onClose={() => setOpen(false)} title="Assign to class"
//     description="Pick a class" footer={<Button variant="primary">Assign</Button>}>
//     ...
//   </Dialog>
//
// variant="sheet" docks to the bottom edge on phones (a centered dialog on
// wider screens). headingLevel sets the title's tag (h2 by default; a dialog
// that is the whole screen, like the native welcome, is the page's h1).
// showClose={false} drops the X when the footer already has a way out
// (Escape and a backdrop click still call onClose).
//
// Motion (Dialog.module.css): a dialog fades in from scale 0.97 on ease-out;
// a sheet slides up from the bottom edge on --ease-sheet. Both finish within
// 300ms, and closing is faster than opening: on close we play the exit, then
// call close() when it ends. Under reduced motion both are a short fade.
const EXIT_FALLBACK_MS = 400 // close anyway if animationend never fires

// Tab stops only: a roving-tabindex option (tabindex -1) isn't one.
const FOCUSABLE = ['a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])', 'textarea:not([disabled])', 'summary', '[tabindex]']
  .map(s => `${s}:not([tabindex="-1"])`).join(', ')

export default function Dialog({ open, onClose, onClosed, title, description, variant = 'dialog', headingLevel = 2, showClose = true, footer, children, className = '' }) {
  const H = `h${headingLevel}`
  const ref = useRef(null)
  const titleId = useId()
  const descId = useId()
  const onClosedRef = useRef(onClosed)
  onClosedRef.current = onClosed
  // `rendered` keeps the panel mounted while the exit plays. It is set
  // during render, so the panel never unmounts and remounts on close.
  const [rendered, setRendered] = useState(open)
  if (open && !rendered) setRendered(true)
  const closing = !open && rendered

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (open) {
      if (!el.open) {
        try { el.showModal() } catch { el.setAttribute('open', '') }
      }
      return
    }
    if (!el.open) { setRendered(false); return }
    let done = false
    const finish = () => {
      if (done) return
      done = true
      el.removeEventListener('animationend', onEnd)
      clearTimeout(timer)
      const wasOpen = el.open
      if (wasOpen) el.close()
      setRendered(false)
      if (wasOpen) onClosedRef.current?.()
    }
    const onEnd = e => { if (e.target === el) finish() }
    el.addEventListener('animationend', onEnd)
    const timer = setTimeout(finish, EXIT_FALLBACK_MS)
    return finish
  }, [open])

  // Escape fires "cancel"; route it through onClose so state stays the
  // source of truth.
  function handleCancel(e) {
    e.preventDefault()
    onClose?.()
  }

  // Keep Tab inside: from the last control to the first, and Shift+Tab
  // from the first (or the dialog itself) to the last.
  function handleKeyDown(e) {
    if (e.key !== 'Tab') return
    const el = ref.current
    if (!el) return
    const items = [...el.querySelectorAll(FOCUSABLE)].filter(n => n.getClientRects().length > 0)
    if (items.length === 0) { e.preventDefault(); return }
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (e.shiftKey && (active === first || active === el || !el.contains(active))) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && (active === last || !el.contains(active))) {
      e.preventDefault()
      first.focus()
    }
  }

  // A click on the backdrop lands on the <dialog> itself.
  function handleClick(e) {
    if (e.target === e.currentTarget) onClose?.()
  }

  return (
    <dialog
      ref={ref}
      className={[styles.dialog, variant === 'sheet' && styles.sheet, closing && styles.closing, className].filter(Boolean).join(' ')}
      data-closing={closing || undefined}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onCancel={handleCancel}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      {(open || rendered) && (
        <div className={styles.panel}>
          <header className={showClose ? styles.header : `${styles.header} ${styles.noClose}`}>
            <div className={styles.titles}>
              <H id={titleId} className={styles.title}>{title}</H>
              {description && <p id={descId} className={styles.description}>{description}</p>}
            </div>
            {showClose && <IconButton icon="close" label="Close" onClick={onClose} className={styles.close} />}
          </header>
          {children != null && children !== false && <div className={styles.body}>{children}</div>}
          {footer && <footer className={styles.footer}>{footer}</footer>}
        </div>
      )}
    </dialog>
  )
}
