import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button, Dialog } from './ui'
import styles from './Onboarding.module.css'

// The native app's first-launch welcome (see App.jsx): one screen, on the
// shared Dialog, so Escape, the focus return and the inert page behind come
// from the native <dialog>. The heading and sentence are the homepage hero's
// messaging (src/pages/Home.jsx), not new claims.
//
// "Get started" goes where the hero's Get started goes for a new visitor:
// the profile wizard. Skip, Escape and a backdrop click close it and leave
// the student on the homepage. Either way App marks ck_onboarded_v2.
//
// Focus: Dialog keeps Tab between Skip and Get started. On close there is
// no opener to return to (the dialog opens itself on launch), so focus goes
// to the h1 of the page underneath: the homepage's, or the profile wizard's
// after Get started. Each has tabIndex -1 and data-page-heading=<its path>,
// so the outgoing homepage's h1 can't be taken for the wizard's while the
// route swaps (lazy chunk, crossfade). It waits while focus is on the body
// (or still on a button in the closed dialog, before the browser moves it
// off), and gives up if the student has moved it anywhere else.
const HEADING_WAIT_MS = 3000

function focusPageHeading(path) {
  const deadline = Date.now() + HEADING_WAIT_MS
  const tick = () => {
    const active = document.activeElement
    const idle = !active || active === document.body || !!active.closest('dialog:not([open])')
    if (!idle) return
    const h1 = document.querySelector(`#main-content h1[data-page-heading="${path}"]`)
    if (h1) { h1.focus({ preventScroll: true }); return }
    if (Date.now() < deadline) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

export default function Onboarding({ open, onClose }) {
  const navigate = useNavigate()
  const startRef = useRef(null)
  // Where the student ends up: the homepage unless Get started was chosen.
  const destination = useRef('/')

  // Dialog's showModal() focuses the first control (Skip); the primary
  // action is the one a first-time student wants under Enter. This effect
  // runs after Dialog's (children's effects run first), so the dialog is
  // already open here.
  useEffect(() => {
    if (open) startRef.current?.focus()
  }, [open])

  function start() {
    destination.current = '/profile'
    onClose()
    navigate('/profile')
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      onClosed={() => focusPageHeading(destination.current)}
      headingLevel={1}
      showClose={false}
      className={styles.welcome}
      title="What laws are shaping your life?"
      description="Real bills from Congress and your state legislature, explained in plain language."
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>Skip</Button>
          <Button ref={startRef} variant="primary" iconEnd="arrowRight" onClick={start}>
            Get started
          </Button>
        </>
      }
    />
  )
}
