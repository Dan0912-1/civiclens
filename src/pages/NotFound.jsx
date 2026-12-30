import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Button, Field, Input } from '../components/ui'
import TopicLinkList from '../components/TopicLinkList'
import styles from './NotFound.module.css'

const LINKS = [
  { to: '/', label: 'Home' },
  { to: '/topics', label: 'Browse bills by topic' },
  { to: '/ask', label: 'Ask about a bill' },
  { to: '/classroom', label: 'Classrooms' },
]

// Any address the site doesn't have. The server sends this same page with a
// 404 status (dist/404.html, scripts/prerender.mjs).
export default function NotFound() {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')

  // Same rules and words as the homepage search.
  function handleSearch(e) {
    e.preventDefault()
    const q = query.trim()
    if (q.length < 2) {
      setError(q ? 'Type at least 2 characters to search.' : 'Type a topic, keyword or bill number to search.')
      e.currentTarget.querySelector('input')?.focus()
      return
    }
    navigate(`/search?q=${encodeURIComponent(q)}`)
  }

  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <p className={styles.code}>404</p>
        <h1 className={styles.heading}>Page not found</h1>
        <p className={styles.text}>
          The page you’re looking for doesn’t exist. The link may be mistyped, or
          the page may have moved.
        </p>

        {/* A plain GET form, so it also works before the app has loaded. */}
        <form className={styles.search} action="/search" method="get" role="search" onSubmit={handleSearch} noValidate>
          <Field label="Search bills" error={error} className={styles.field}>
            <Input
              type="search"
              name="q"
              size="lg"
              enterKeyHint="search"
              placeholder="Keyword, topic or bill number"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                if (error && e.target.value.trim().length >= 2) setError('')
              }}
            />
          </Field>
          <Button type="submit" variant="primary" size="lg" className={styles.submit}>Search</Button>
        </form>

        <nav className={styles.links} aria-label="Other pages">
          <TopicLinkList topics={LINKS} columns={2} />
        </nav>
      </div>
    </main>
  )
}
