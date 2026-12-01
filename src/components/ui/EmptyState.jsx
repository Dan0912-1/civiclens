import Icon from './Icon.jsx'
import styles from './State.module.css'

// EmptyState — nothing to show yet, and what to do about it.
// `title` is a short statement; `children` is extra content (actions, chips).
export default function EmptyState({ icon = 'search', title, body, action, headingLevel = 2, children, className = '' }) {
  const H = `h${headingLevel}`
  return (
    <div className={`${styles.state} ${className}`}>
      {icon && <span className={styles.icon}><Icon name={icon} size={24} /></span>}
      <H className={styles.title}>{title}</H>
      {body && <p className={styles.body}>{body}</p>}
      {(action || children) && <div className={styles.actions}>{action}{children}</div>}
    </div>
  )
}
