import Icon from './Icon.jsx'
import Button from './Button.jsx'
import styles from './State.module.css'

// ErrorState — something failed; say what, and offer the retry.
// role=alert so it is announced when it replaces the content.
export default function ErrorState({
  title = 'Something went wrong',
  body,
  onRetry,
  retryLabel = 'Try again',
  retrying = false,
  headingLevel = 2,
  className = '',
}) {
  const H = `h${headingLevel}`
  return (
    <div className={`${styles.state} ${styles.error} ${className}`} role="alert">
      <span className={styles.icon}><Icon name="alert" size={24} /></span>
      <H className={styles.title}>{title}</H>
      {body && <p className={styles.body}>{body}</p>}
      {onRetry && (
        <div className={styles.actions}>
          <Button variant="secondary" iconStart="refresh" loading={retrying} onClick={onRetry}>{retryLabel}</Button>
        </div>
      )}
    </div>
  )
}
