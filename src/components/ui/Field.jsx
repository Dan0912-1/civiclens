import { Children, cloneElement, forwardRef, isValidElement, useId } from 'react'
import Icon from './Icon.jsx'
import styles from './Field.module.css'

// Field — label, hint and inline error wired to one control.
//
//   <Field label="Search bills" hideLabel error={error}>
//     <Input icon="search" value={q} onChange={...} />
//   </Field>
//
// The child gets id, aria-describedby and aria-invalid. The error is the
// validation: forms keep their submit buttons enabled and show this instead.
// hintBelow puts the hint under the control (for examples, like a search
// box's "Try ..."); by default it sits between label and control.
export function Field({ label, hint, error, hideLabel = false, hintBelow = false, className = '', children }) {
  const id = useId()
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined
  const child = Children.only(children)
  const control = isValidElement(child)
    ? cloneElement(child, {
        id: child.props.id || id,
        'aria-describedby': [child.props['aria-describedby'], describedBy].filter(Boolean).join(' ') || undefined,
        'aria-invalid': error ? true : child.props['aria-invalid'],
      })
    : child
  return (
    <div className={`${styles.field} ${className}`}>
      <label htmlFor={child?.props?.id || id} className={hideLabel ? styles.visuallyHidden : styles.label}>
        {label}
      </label>
      {hint && !hintBelow && <span id={hintId} className={styles.hint}>{hint}</span>}
      {control}
      {/* role=alert so the message is read the moment it appears. */}
      {error && (
        <span id={errorId} className={styles.error} role="alert">
          <Icon name="alert" size={16} />
          {error}
        </span>
      )}
      {hint && hintBelow && <span id={hintId} className={styles.hint}>{hint}</span>}
    </div>
  )
}

// Text input with the shared focus ring. size: md (44) | lg (52).
export const Input = forwardRef(function Input({ icon, size = 'md', className = '', type = 'text', ...rest }, ref) {
  const cls = [styles.input, size === 'lg' && styles.lg, icon && styles.withIcon, className].filter(Boolean).join(' ')
  if (!icon) return <input ref={ref} type={type} className={cls} {...rest} />
  return (
    <span className={styles.inputWrap}>
      <Icon name={icon} size={20} className={styles.inputIcon} />
      <input ref={ref} type={type} className={cls} {...rest} />
    </span>
  )
})

export default Field
