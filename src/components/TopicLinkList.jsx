import { Link } from 'react-router-dom'
import { Icon } from './ui'
import styles from './TopicLinkList.module.css'

// The ruled list of links: topics on Home ("Explore by topic") and /topics,
// and the not-found page's links.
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
