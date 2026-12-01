import { forwardRef } from 'react'
import { Link } from 'react-router-dom'
import Icon from './Icon.jsx'
import styles from './Button.module.css'

// Button — primary | secondary | quiet | destructive, sizes sm (32) | md (44)
// | lg (52). Renders a <button>, a router <Link> (pass `to`) or an <a> (pass
// `href`), all with the same anatomy.
//
// Rules this component carries so pages don't have to:
//   - One primary per view; labels are verbs in sentence case (no uppercase
//     transform here, ever).
//   - `loading` shows a spinner, keeps the label, and disables the button
//     while the request is in flight: aria-disabled + aria-busy, clicks (and
//     form submits) swallowed. Not native `disabled`, which would drop
//     keyboard focus to <body> mid-request.
//   - Don't pre-disable submit buttons: let the click through and validate
//     inline (see Field's `error`). `disabled` is for actions that are truly
//     unavailable.
//
// Haptics: callers fire them for the outcome (haptic.selection() on a
// changed choice, haptic.success() on a save or copy; src/lib/haptics.js).
// The component plays none of its own.

// While loading: no second request, and no form submit (preventDefault on a
// submit button's click cancels the submission, Enter-key submits included).
export function swallow(e) {
  e.preventDefault()
  e.stopPropagation()
}

export function buttonClassName({ variant = 'secondary', size = 'md', block = false, inverse = false, loading = false, iconOnly = false, className = '' } = {}) {
  return [
    styles.button,
    styles[variant],
    styles[size],
    block && styles.block,
    inverse && styles.inverse,
    loading && styles.loading,
    iconOnly && styles.iconOnly,
    className,
  ].filter(Boolean).join(' ')
}

const Button = forwardRef(function Button(
  {
    variant = 'secondary',
    size = 'md',
    block = false,
    inverse = false,
    loading = false,
    disabled = false,
    iconStart,
    iconEnd,
    to,
    href,
    type,
    className = '',
    onClick,
    children,
    ...rest
  },
  ref,
) {
  const cls = buttonClassName({ variant, size, block, inverse, loading, className })
  const iconSize = size === 'lg' ? 20 : size === 'sm' ? 16 : 18
  const content = (
    <>
      {loading
        ? <span className={styles.spinner} aria-hidden="true" />
        : iconStart && <Icon name={iconStart} size={iconSize} />}
      <span className={styles.label}>{children}</span>
      {iconEnd && <Icon name={iconEnd} size={iconSize} />}
    </>
  )

  if (to != null) {
    return <Link ref={ref} to={to} className={cls} onClick={onClick} {...rest}>{content}</Link>
  }
  if (href != null) {
    return <a ref={ref} href={href} className={cls} onClick={onClick} {...rest}>{content}</a>
  }
  return (
    <button
      ref={ref}
      type={type || 'button'}
      className={cls}
      disabled={disabled}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      onClick={loading ? swallow : onClick}
      {...rest}
    >
      {content}
    </button>
  )
})

export default Button
