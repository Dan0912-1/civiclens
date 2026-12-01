import { forwardRef } from 'react'
import Icon from './Icon.jsx'
import { buttonClassName, swallow } from './Button.jsx'
import styles from './Button.module.css'

// Square icon-only button: 32 / 44 / 52, same states as Button. `label` is
// required: it becomes the accessible name (and the tooltip).
//
// Haptics: callers fire them for the outcome (haptic.selection() on a
// changed choice, haptic.success() on a save or copy; src/lib/haptics.js).
// The component plays none of its own.
const IconButton = forwardRef(function IconButton(
  { icon, label, variant = 'quiet', size = 'md', inverse = false, loading = false, disabled = false, pressed, className = '', type = 'button', onClick, ...rest },
  ref,
) {
  const iconSize = size === 'lg' ? 24 : size === 'sm' ? 16 : 20
  return (
    <button
      ref={ref}
      type={type}
      className={buttonClassName({ variant, size, inverse, loading, iconOnly: true, className })}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      onClick={loading ? swallow : onClick}
      {...rest}
    >
      {loading
        ? <span className={styles.spinner} aria-hidden="true" />
        : <Icon name={icon} size={iconSize} />}
    </button>
  )
})

export default IconButton
