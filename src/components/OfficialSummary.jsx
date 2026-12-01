import styles from './OfficialSummary.module.css'

/**
 * "What this bill does": the bill's official summary (federal) or
 * description (state), shown to every visitor with or without a profile.
 * The text is the API's own (bill.description), trimmed to a few sentences
 * by officialSummaryExcerpt in src/lib/billSummary.js; nothing is written
 * here.
 *
 * @param {{ excerpt: string, hasMore: boolean } | null} summary  null when
 *   no usable summary has been posted; a neutral line says so
 * @param {boolean} isStateBill  labels the source "Official description"
 * @param {() => void} onReadMore  opens the bill's official page
 */
export default function OfficialSummary({ summary, isStateBill, onReadMore }) {
  return (
    <section className={styles.section} aria-labelledby="official-summary-heading">
      <div className={styles.header}>
        <h2 id="official-summary-heading" className={styles.heading}>What this bill does</h2>
        {summary && (
          <span className={styles.source}>{isStateBill ? 'Official description' : 'Official summary'}</span>
        )}
      </div>
      {summary ? (
        <>
          <p className={styles.text}>{summary.excerpt}</p>
          {summary.hasMore && onReadMore && (
            <button type="button" className={styles.more} onClick={onReadMore}>
              Read the full official summary <span aria-hidden="true">→</span>
            </button>
          )}
        </>
      ) : (
        <p className={styles.empty}>
          No official summary has been posted for this bill yet. The full text is below.
        </p>
      )}
    </section>
  )
}
