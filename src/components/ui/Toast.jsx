import Icon from './Icon.jsx'
import styles from './Toast.module.css'

// Toast — a short, passive confirmation. Rendered by ToastProvider
// (src/context/ToastContext.jsx) inside a live region that is always in the
// DOM (role=status), so screen readers announce each message. The toast
// itself is a <button>: tap or Enter dismisses it.
//
// Not for copy actions: a copy shows an inline checkmark on the control that
// copied (see BillDetail's Share and SharePostModal's Copy).
//
// Haptics: callers fire them for the outcome (haptic.selection() on a
// changed choice, haptic.success() on a save or copy; src/lib/haptics.js).
// The component plays none of its own.
export function ToastRegion({ children }) {
  return (
    <div className={styles.region} role="status" aria-live="polite" aria-atomic="true">
      {children}
    </div>
  )
}

export default function Toast({ message, type = 'success', leaving = false, onDismiss, onExited }) {
  return (
    <button
      type="button"
      className={[styles.toast, type === 'error' && styles.error, leaving && styles.leaving].filter(Boolean).join(' ')}
      onClick={onDismiss}
      onAnimationEnd={e => { if (leaving && e.target === e.currentTarget) onExited?.() }}
      aria-label={`${message}. Dismiss`}
    >
      {type === 'error' && <Icon name="alert" size={16} />}
      <span>{message}</span>
    </button>
  )
}
