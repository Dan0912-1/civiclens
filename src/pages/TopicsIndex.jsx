import { sentenceCase } from '../lib/sentenceCase'
import { TOPICS } from '../lib/topicsMeta'
import TopicLinkList from '../components/TopicLinkList'
import styles from './TopicPage.module.css'

// The /topics hub. Lists every topic landing page so crawlers (and students)
// have a single discoverable entry point; also linked from the sitemap. The
// list comes from src/lib/topicsMeta.js, so it needs no request and is in the
// page's HTML.

// The description line under each title. metaDescription reads "Current
// education bills in Congress, explained in plain language: school funding,
// college costs, and student aid." The list keeps what follows the colon
// ("School funding, college costs, and student aid."), and the whole
// sentence when there is no colon.
function topicBlurb(metaDescription = '') {
  const i = metaDescription.lastIndexOf(': ')
  const tail = i >= 0 ? metaDescription.slice(i + 2) : metaDescription
  return tail ? tail[0].toUpperCase() + tail.slice(1) : ''
}

const LINKS = Object.entries(TOPICS).map(([slug, t]) => ({
  to: `/topics/${slug}`,
  label: sentenceCase(t.navLabel),
  description: topicBlurb(t.metaDescription),
}))

export default function TopicsIndex() {
  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <header className={`${styles.hero} ${styles.heroPlain}`}>
          <h1>Bills by topic</h1>
          <p className={styles.intro}>
            Pick a topic to see the legislation moving in Congress right now,
            explained in plain language. Every page is nonpartisan and free to read.
          </p>
        </header>

        <TopicLinkList columns={2} topics={LINKS} />
      </div>
    </main>
  )
}
