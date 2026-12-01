import { forwardRef } from 'react'
import { Link } from 'react-router-dom'
import Icon from './Icon.jsx'
import { haptic } from '../../lib/haptics'
import styles from './Chip.module.css'

// Chip: an interactive suggestion or filter. A <Link> with `to`, otherwise a
// <button>. Pass `selected` for a toggle (sets aria-pressed).
//
// Haptics: a toggle chip (`selected` passed) plays haptic.selection()
// itself when a press selects it. Pressing a chip that is already selected
// plays nothing: in a one-choice filter it changes nothing. Callers don't
// add their own. A plain chip (no `selected`) plays none; callers fire
// outcome haptics (haptic.success() on a save). src/lib/haptics.js; a no-op
// on the web.
export const Chip = forwardRef(function Chip(
  { to, selected, icon, className = '', children, type = 'button', onClick, ...rest },
  ref,
) {
  const handleClick = selected === false
    ? e => { haptic.selection(); onClick?.(e) }
    : onClick
  const cls = [styles.chip, selected && styles.selected, className].filter(Boolean).join(' ')
  const content = (
    <>
      {icon && <Icon name={icon} size={16} />}
      {children}
    </>
  )
  if (to != null) {
    return <Link ref={ref} to={to} className={cls} onClick={handleClick} {...rest}>{content}</Link>
  }
  return (
    <button
      ref={ref}
      type={type}
      className={cls}
      aria-pressed={selected === undefined ? undefined : Boolean(selected)}
      onClick={handleClick}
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
