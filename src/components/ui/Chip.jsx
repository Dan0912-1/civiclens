import { forwardRef } from 'react'
import { Link } from 'react-router-dom'
import Icon from './Icon.jsx'
import styles from './Chip.module.css'

// Chip: an interactive suggestion or filter. A <Link> with `to`, otherwise a
// <button>. Pass `selected` for a toggle (sets aria-pressed).
//
// Haptics: callers fire them for the outcome (haptic.selection() on a
// changed choice, haptic.success() on a save or copy; src/lib/haptics.js).
// The component plays none of its own.
export const Chip = forwardRef(function Chip(
  { to, selected, icon, className = '', children, type = 'button', ...rest },
  ref,
) {
  const cls = [styles.chip, selected && styles.selected, className].filter(Boolean).join(' ')
  const content = (
    <>
      {icon && <Icon name={icon} size={16} />}
      {children}
    </>
  )
  if (to != null) {
    return <Link ref={ref} to={to} className={cls} {...rest}>{content}</Link>
  }
  return (
    <button
      ref={ref}
      type={type}
      className={cls}
      aria-pressed={selected === undefined ? undefined : Boolean(selected)}
      {...rest}
    >
      {content}
    </button>
  )
})

// Tag: a static label. tone = neutral | navy | brass | success | warning |
// error | house | senate. A topic color can be passed through `style`
// ({ color: 'var(--tag-education)' }). `dot` adds a status dot.
export function Tag({ tone = 'neutral', dot = false, icon, className = '', children, ...rest }) {
  return (
    <span className={[styles.tag, styles[`tone_${tone}`], className].filter(Boolean).join(' ')} {...rest}>
      {dot && <span className={styles.dot} aria-hidden="true" />}
      {icon && <Icon name={icon} size={14} />}
      {children}
    </span>
  )
}

export default Chip
