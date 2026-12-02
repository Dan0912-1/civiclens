import { EmptyState, Skeleton } from './ui'
import OfficialLink from './OfficialLink'
import styles from './OfficialSummary.module.css'

/**
 * "What this bill does": the bill's official summary (federal) or
 * description (state), shown to every visitor with or without a profile.
 * The text is the API's own (bill.description), trimmed to a few sentences
 * by officialSummaryExcerpt in src/lib/billSummary.js; nothing is written
 * here.
 *
 * @param {{ excerpt: string, hasMore: boolean } | null} summary  null when
 *   no usable summary has been posted; an empty state says so
 * @param {boolean} isStateBill  labels the source "Official description"
 * @param {{ kind: string, label: string, href: string } | null} source  the bill's page
 *   (src/lib/billSources.js), for "read the full summary" and the empty
 *   state. Never constructed here.
 */
/**
 * The card while the bill's details load, built on the same classes so it
 * holds the same space: the heading, the source label, a typical excerpt
 * (about 450 characters: 13 lines on a phone, 7 on wider screens, at the
 * text's own 24px line pitch) and the "read the full summary" link.
 * `visible` false holds the space without drawing (the 150ms show delay).
 */
export function OfficialSummarySkeleton({ visible = true, className = '', ...rest }) {
  return (
    <section className={`${styles.section} ${visible ? '' : styles.waiting} ${className}`} {...rest}>
      <div className={styles.header} aria-hidden="true">
        <Skeleton width="55%" height="var(--leading-lg)" />
        <Skeleton width="8rem" height="var(--leading-sm)" className={styles.skeletonSource} />
      </div>
      <div className={`${styles.skeletonText} ${styles.skeletonLinesPhone}`} aria-hidden="true">
        <Skeleton lines={13} />
      </div>
      <div className={`${styles.skeletonText} ${styles.skeletonLinesWide}`} aria-hidden="true">
        <Skeleton lines={7} />
      </div>
      <Skeleton width="16rem" height="var(--control-md)" className={styles.skeletonMore} />
    </section>
  )
}

export default function OfficialSummary({ summary, isStateBill, source }) {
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
          {summary.hasMore && source && (
            <OfficialLink href={source.href} variant="quiet" className={styles.more}>
              Read the full summary on {source.label}
            </OfficialLink>
          )}
        </>
      ) : (
        <EmptyState
          icon="document"
          headingLevel={3}
          className={styles.empty}
          title="No official summary yet"
          body={!source
            ? 'None has been posted for this bill.'
            : source.kind === 'provider'
              ? `None has been posted for this bill. Its record is on ${source.label}, a data provider.`
              : source.kind === 'other'
                ? 'None has been posted for this bill.'
                : `None has been posted for this bill. ${source.label} has its official record.`}
          action={source && (
            <OfficialLink href={source.href}>{source.label}</OfficialLink>
          )}
        />
      )}
    </section>
  )
}
