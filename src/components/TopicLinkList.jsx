import { Link } from 'react-router-dom'
import { Icon, Skeleton } from './ui'
import styles from './TopicLinkList.module.css'

// The ruled list of topic links, on Home ("Explore by topic") and /topics.
// Each row: an optional topic icon, the title, an optional one-line
// description, and an arrow. One column on phones; `columns` (2 or 3) from
// 720px.
//
//   topics  [{ to, label, description?, icon? }]
export default function TopicLinkList({ topics, columns = 3 }) {
  return (
    <ul className={`${styles.list} ${styles[`cols${columns}`]}`}>
      {topics.map((t) => (
        <li key={t.to} className={styles.item}>
          <Link className={styles.link} to={t.to}>
            {t.icon && <Icon name={t.icon} size={20} className={styles.icon} />}
            <span className={styles.text}>
              <span className={styles.label}>{t.label}</span>
              {t.description && <span className={styles.description}>{t.description}</span>}
            </span>
            <Icon name="arrowRight" size={16} className={styles.arrow} />
          </Link>
        </li>
      ))}
    </ul>
  )
}

// The same rows while the list loads: a title line, a description line.
export function TopicLinkListSkeleton({ rows, columns = 3, description = true }) {
  return (
    <ul className={`${styles.list} ${styles[`cols${columns}`]}`} aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className={styles.item}>
          <span className={`${styles.link} ${styles.skeletonRow}`}>
            <span className={styles.text}>
              <Skeleton width="40%" className={styles.skeletonLabel} />
              {description && <Skeleton width="85%" className={styles.skeletonDescription} />}
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}
