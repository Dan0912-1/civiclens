import styles from './Skeleton.module.css'

// Skeleton — one block (width/height), or `lines` text lines with a short
// last line. Always aria-hidden: the surrounding region announces loading.
export default function Skeleton({ width = '100%', height, lines, className = '', style }) {
  if (lines) {
    return (
      <span className={`${styles.lines} ${className}`} aria-hidden="true" style={style}>
        {Array.from({ length: lines }, (_, i) => (
          <span
            key={i}
            className={`${styles.skeleton} ${styles.text}`}
            style={{ width: i === lines - 1 && lines > 1 ? '60%' : '100%' }}
          />
        ))}
      </span>
    )
  }
  return (
    <span
      className={`${styles.skeleton} ${height ? '' : styles.text} ${className}`}
      aria-hidden="true"
      style={{ width, height, ...style }}
    />
  )
}
