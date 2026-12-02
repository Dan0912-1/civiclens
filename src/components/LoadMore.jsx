import { Button } from './ui'
import styles from './LoadMore.module.css'

// "Load more" under a bill list. While the next page loads, the list shows
// skeleton cards in its place (the caller renders them), so the button only
// goes quiet: no spinner. A failed page keeps the list and says so here; the
// button is the retry.
export default function LoadMore({ label, loading = false, failed = false, onLoadMore }) {
  return (
    <div className={styles.wrap}>
      <Button variant="secondary" onClick={loading ? undefined : onLoadMore} aria-disabled={loading || undefined}>
        {failed ? 'Try again' : label}
      </Button>
      <p className={styles.error} role="alert">
        {failed ? 'That didn’t load. Check your connection and try again.' : ''}
      </p>
    </div>
  )
}
