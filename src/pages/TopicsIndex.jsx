import { useCallback, useEffect, useRef, useState } from 'react'
import { getApiBase } from '../lib/api'
import useFocusAfterLoad from '../lib/useFocusAfterLoad'
import { sentenceCase } from '../lib/sentenceCase'
import { Button, EmptyState, ErrorState } from '../components/ui'
import TopicLinkList, { TopicLinkListSkeleton } from '../components/TopicLinkList'
import styles from './TopicPage.module.css'

// The /topics hub. Lists every topic landing page so crawlers (and students)
// have a single discoverable entry point; also linked from the sitemap. The
// canonical taxonomy lives in api/topics.js — this page just renders whatever
// /api/topics returns, so adding a topic there surfaces it here automatically.

// The skeleton's row count: api/topics.js has 14 topics today. A different
// count only changes how far the list runs, not where it starts.
const SKELETON_ROWS = 14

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

export default function TopicsIndex() {
  const [topics, setTopics] = useState(null)
  const [status, setStatus] = useState('loading') // loading | ready | error
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    document.title = 'Browse Bills by Topic | CapitolKey'
  }, [])

  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    fetch(`${getApiBase()}/api/topics`)
      .then((res) => res.ok ? res.json() : Promise.reject())
      .then((json) => {
        if (cancelled) return
        setTopics(json.topics || [])
        setStatus('ready')
      })
      .catch(() => { if (!cancelled) setStatus('error') })
    return () => { cancelled = true }
  }, [attempt])

  // "Try again" disappears while the list reloads: focus lands on the h1.
  const headingRef = useRef(null)
  const armFocus = useFocusAfterLoad(status !== 'loading', () => headingRef.current)
  const retry = useCallback(() => { armFocus(); setAttempt((a) => a + 1) }, [armFocus])

  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <header className={`${styles.hero} ${styles.heroPlain}`}>
          <h1 ref={headingRef}>Bills by topic</h1>
          <p className={styles.intro}>
            Pick a topic to see the legislation moving in Congress right now,
            explained in plain language. Every page is nonpartisan and free to read.
          </p>
        </header>

        {status === 'loading' && (
          <div role="status">
            <span className={styles.srOnly}>Loading topics</span>
            <TopicLinkListSkeleton rows={SKELETON_ROWS} columns={2} />
          </div>
        )}

        {status === 'error' && (
          <ErrorState
            title="The topic list didn’t load"
            body="Check your connection and try again."
            onRetry={retry}
          />
        )}

        {status === 'ready' && topics.length === 0 && (
          <EmptyState title="No topics yet" body="Every bill is still on the search page." action={<Button variant="secondary" to="/search">Search bills</Button>} />
        )}

        {status === 'ready' && topics.length > 0 && (
          <TopicLinkList
            columns={2}
            topics={topics.map((t) => ({
              to: `/topics/${t.slug}`,
              label: sentenceCase(t.navLabel || t.title),
              description: topicBlurb(t.metaDescription),
            }))}
          />
        )}
      </div>
    </main>
  )
}
