import { Tag } from './ui'
import styles from './NonpartisanTag.module.css'

// The "Nonpartisan" badge on Ask CapitolKey: the bill page's question box
// (BillQA) and the /ask page. A ui Tag in sentence case.
export default function NonpartisanTag({ className = '' }) {
  return <Tag tone="neutral" icon="scales" className={`${styles.tag} ${className}`}>Nonpartisan</Tag>
}
