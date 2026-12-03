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
export default function Onboarding({ open, onClose }) {
  const navigate = useNavigate()
  const startRef = useRef(null)

  // Dialog's showModal() focuses the first control (Skip); the primary
  // action is the one a first-time student wants under Enter. This effect
  // runs after Dialog's (children's effects run first), so the dialog is
  // already open here.
  useEffect(() => {
    if (open) startRef.current?.focus()
  }, [open])

  function start() {
    onClose()
    navigate('/profile')
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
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
