import { useState, useEffect } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { useAuth } from '../context/AuthContext'
import { loadProfile } from '../lib/userProfile'
import FeaturedBills, { HeroBill } from '../components/FeaturedBills'
import TopicLinkList from '../components/TopicLinkList'
import useFeaturedBills from '../lib/useFeaturedBills'
import { IOS_APP_STORE_PAGE } from '../lib/appStore'
import { Button, Chip, Field, Icon, Input } from '../components/ui'
import styles from './Home.module.css'

const SEARCH_CHIPS = ['Student loans', 'Climate', 'Healthcare', 'Immigration', 'Education', 'Housing']

// Each topic's icon is <Icon name={id} /> (src/components/ui/Icon.jsx).
const TOPICS = [
  { id: 'education',   label: 'Education' },
  { id: 'environment', label: 'Environment' },
  { id: 'economy',     label: 'Economy & jobs' },
  { id: 'healthcare',  label: 'Healthcare' },
  { id: 'technology',  label: 'Tech & privacy' },
  { id: 'housing',     label: 'Housing' },
  { id: 'immigration', label: 'Immigration' },
  { id: 'civil_rights',label: 'Civil rights' },
  { id: 'community',   label: 'Community' },
]

const TOPIC_LINKS = TOPICS.map(t => ({ to: `/topics/${t.id.replace(/_/g, '-')}`, label: t.label, icon: t.id }))

// The App Store link is for website visitors: pointless inside the app, and
// App Review rejects an Android build that points at Apple's store.
const isNative = Capacitor.isNativePlatform()

export default function Home() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const [searchQuery, setSearchQuery] = useState('')
  const [searchError, setSearchError] = useState('')
  // One fetch for the hero's bill and "Moving this week".
  const featured = useFeaturedBills()
  // Treat a logged-in user OR an anonymous sessionStorage profile as "returning"
  // so the hero CTA re-labels from "Get Started" → "See my bills" and skips the
  // questionnaire. Read once at mount; the CTA doesn't need reactive updates.
  const hasExistingProfile = Boolean(user) || (() => {
    try { return Boolean(sessionStorage.getItem('civicProfile')) } catch { return false }
  })()

  function handleSearch(e) {
    e.preventDefault()
    const q = searchQuery.trim()
    // The button is never disabled: an empty or one-letter search explains
    // itself inline instead (the Search page needs 2+ characters).
    if (q.length < 2) {
      setSearchError(q ? 'Type at least 2 characters to search.' : 'Type a topic, keyword or bill number to search.')
      e.currentTarget.querySelector('input')?.focus()
      return
    }
    setSearchError('')
    navigate(`/search?q=${encodeURIComponent(q)}`)
  }

  // Skip the questionnaire for returning users. Logged-in users have their
  // profile in Supabase — /results loads it on mount and only falls back to
  // /profile if none exists. Anonymous users' profile lives in sessionStorage.
  // A real link, so it can be opened in a new tab or copied.
  const exploreHref = hasExistingProfile ? '/results' : '/profile'
  const searchHref = searchQuery.trim() ? `/search?q=${encodeURIComponent(searchQuery.trim())}` : '/search'

  // Warm the Results chunk AND prefetch the profile into sessionStorage so
  // that when the user clicks "See my bills" the target page has everything
  // it needs to paint tabs + skeletons on the first frame. Without the
  // profile prefetch, a fresh-tab logged-in user hits /results with an empty
  // sessionStorage and Results has to wait on Supabase again before showing
  // the tabs — that's the "few seconds blank" you see on the live site.
  //
  // Runs after the hero paints (requestIdleCallback keeps us off the critical
  // path). Fire-and-forget — failures just mean Results falls back to its
  // own load path, same as before.
  useEffect(() => {
    if (!hasExistingProfile) return
    let cancelled = false
    const schedule = window.requestIdleCallback || (cb => setTimeout(cb, 300))
    const handle = schedule(async () => {
      // Parse the Results chunk up-front.
      import('./Results.jsx').catch(() => {})

      // Hydrate sessionStorage from Supabase for logged-in users who don't
      // have a cached profile yet (e.g. fresh tab or cold PWA boot).
      if (!user) return
      try {
        if (sessionStorage.getItem('civicProfile')) return
      } catch { return }
      try {
        const cloud = await loadProfile(user.id)
        if (cancelled || !cloud) return
        sessionStorage.setItem('civicProfile', JSON.stringify(cloud))
      } catch {}
    })
    return () => {
      cancelled = true
      const cancel = window.cancelIdleCallback || clearTimeout
      try { cancel(handle) } catch {}
    }
  }, [hasExistingProfile, user])

  return (
    <main className={styles.home}>

      {/* Hero. The card is the first real bill from /api/featured. With no
          bill to show, the slot keeps its size and says so (HeroBill). */}
      <section className={styles.heroWrap}>
        <div className={styles.hero}>
          <div className={styles.heroText}>
            {/* tabIndex -1: the native welcome screen hands focus here
                when it closes (Onboarding.jsx). */}
            <h1 tabIndex={-1} data-page-heading="/" className={styles.headline}>
              {/* Two lines in every font: without the break the fallback
                  font wraps differently and the hero jumps when Playfair
                  loads. */}
              What laws are<br />
              <span className={styles.accent}>shaping your life</span>?
            </h1>
            <p className={styles.subhead}>
              Real bills, explained for your life. Track legislation in
              Congress and your state legislature in plain language, see how
              it affects you personally, and ask questions about any bill.
              Nonpartisan. Built by a student.
            </p>
            <div className={styles.ctaRow}>
              <Button variant="primary" size="lg" to={exploreHref} className={styles.cta}>
                {hasExistingProfile ? 'See my bills' : 'Get started'}
              </Button>
              <Button variant="secondary" size="lg" to={searchHref} className={styles.cta}>
                Search bills
              </Button>
            </div>
            {/* Testers didn't find Ask CapitolKey from the homepage, so it
                sits above the fold as a plain link. */}
            <p className={styles.askLine}>
              <Link className={styles.askLink} to="/ask">
                Ask about any bill
                <Icon name="arrowRight" size={16} />
              </Link>
            </p>
            {/* No separators: once the strip wraps, a separator gets
                stranded at the end of a line. The gap carries it. "Daily":
                bills are refreshed by daily jobs (api/server.js crons). */}
            <ul className={styles.trustStrip}>
              <li>Congress.gov</li>
              <li>State legislatures</li>
              <li>Nonpartisan</li>
              <li>Updated daily</li>
            </ul>
          </div>

          <HeroBill featured={featured} />
        </div>
      </section>

      {/* Moving this week: the rest of /api/featured */}
      <FeaturedBills featured={featured} showProfileHint={!hasExistingProfile} />

      {/* Search */}
      <section className={styles.searchSection} aria-labelledby="search-heading">
        <h2 id="search-heading" className={styles.sectionHeading}>Search bills</h2>
        <p className={styles.searchSub}>Find bills by keyword, topic, bill number or sponsor.</p>
        <form className={styles.searchForm} onSubmit={handleSearch} noValidate>
          <Field label="Search bills" hideLabel error={searchError} className={styles.searchField}>
            <Input
              type="search"
              icon="search"
              size="lg"
              enterKeyHint="search"
              placeholder="e.g. student loans, minimum wage, climate..."
              value={searchQuery}
              onChange={e => {
                setSearchQuery(e.target.value)
                if (searchError && e.target.value.trim().length >= 2) setSearchError('')
              }}
            />
          </Field>
          <Button type="submit" variant="secondary" size="lg" className={styles.searchBtn}>Search</Button>
        </form>
        <div className={styles.searchChips}>
          {SEARCH_CHIPS.map(chip => (
            <Chip key={chip} to={`/search?q=${encodeURIComponent(chip)}`}>
              {chip}
            </Chip>
          ))}
        </div>
      </section>

      {/* Topics: a ruled list of links */}
      <section className={styles.topics} aria-labelledby="topics-heading">
        <h2 id="topics-heading" className={styles.sectionHeading}>Explore by topic</h2>
        <TopicLinkList topics={TOPIC_LINKS} columns={3} />
      </section>

      {/* Teachers, then the iPhone app: two ruled entries */}
      <div className={styles.teachersWrap}>
        <div className={`${styles.teachers} ${isNative ? styles.teachersOnly : ''}`}>
          <section aria-labelledby="teachers-heading">
            <h2 id="teachers-heading" className={styles.sectionHeading}>For teachers</h2>
            <p className={styles.teachersText}>
              Create a class, share a join code, and assign bills for students to
              read. You can see which students completed each assignment, and
              optionally connect Google Classroom.
            </p>
            <Link className={styles.askLink} to="/classroom">
              See classrooms
              <Icon name="arrowRight" size={16} className={styles.linkArrow} />
            </Link>
          </section>
          {!isNative && (
            <section className={styles.iosApp} aria-labelledby="ios-heading">
              <h2 id="ios-heading" className={styles.iosHeading}>CapitolKey for iPhone</h2>
              <a className={styles.askLink} href={IOS_APP_STORE_PAGE} target="_blank" rel="noopener noreferrer">
                Get the iOS app on the App Store
                <Icon name="arrowRight" size={16} className={styles.linkArrow} />
              </a>
            </section>
          )}
        </div>
      </div>

      {/* Closing band */}
      <section className={styles.ctaSection} aria-labelledby="closing-heading">
        <h2 id="closing-heading" className={styles.ctaHeading}>Start tracking bills that affect you</h2>
        <p className={styles.ctaText}>
          {hasExistingProfile
            ? 'Welcome back. Jump back into your feed, or update your answers in Settings.'
            : 'No account needed. Set your state and interests to get started.'}
        </p>
        {/* One primary per view: the hero's button is the primary; this band
            repeats it as a secondary. */}
        <Button variant="secondary" inverse size="lg" to={exploreHref}>
          {hasExistingProfile ? 'See my bills' : 'Get started'}
        </Button>
      </section>

      {/* Footer */}
      <footer className={styles.footer}>
        <span>&copy; {new Date().getFullYear()} CapitolKey</span>
        <Link to="/privacy">Privacy Policy</Link>
        <Link to="/terms">Terms of Service</Link>
        <Link to="/about">About</Link>
        <Link to="/contact">Contact</Link>
      </footer>

    </main>
  )
}
