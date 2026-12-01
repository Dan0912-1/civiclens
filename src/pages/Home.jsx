import { useState, useEffect } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { loadProfile } from '../lib/userProfile'
import FeaturedBills from '../components/FeaturedBills'
import { Button, Card, Chip, Field, Icon, Input } from '../components/ui'
import styles from './Home.module.css'

const SEARCH_CHIPS = ['Student Loans', 'Climate', 'Healthcare', 'Immigration', 'Education', 'Housing']

const DEMO_BILLS = [
  {
    tag: 'Education', tagColor: 'var(--tag-education)', tagBg: 'transparent',
    chamber: 'House',
    title: 'H.R. 2847: Student Loan Refinancing Act',
    summary: 'Reduces federal student loan interest to 4.5% for borrowers in qualifying income brackets. Estimated fiscal impact: $12.3B over 10 years.',
    relevance: 9,
    chips: ['119th Congress', 'Cost Estimate Attached', 'Ways & Means'],
  },
  {
    tag: 'Healthcare', tagColor: 'var(--tag-healthcare)', tagBg: 'transparent',
    chamber: 'Senate',
    title: 'CT HB 6941: School Mental Health Services',
    summary: 'Mandates a licensed counselor on-site in every Connecticut public school. Appropriates $48M from the General Fund for FY26.',
    relevance: 8,
    chips: ['CT Gen. Assembly', 'Public Health Cmte', 'Reported'],
  },
  {
    tag: 'Economy', tagColor: 'var(--tag-economy)', tagBg: 'transparent',
    chamber: 'House',
    title: 'H.R. 603: Raise the Wage Act',
    summary: 'Increases federal minimum wage to $17.00/hr by 2028 in phased increments. Applies to employers with 15+ FTE.',
    relevance: 9,
    chips: ['119th Congress', 'Edu. & Workforce', 'In Committee'],
  },
]

// Each topic's icon is <Icon name={id} /> (src/components/ui/Icon.jsx).
const TOPICS = [
  { id: 'education',   label: 'Education' },
  { id: 'environment', label: 'Environment' },
  { id: 'economy',     label: 'Economy & Jobs' },
  { id: 'healthcare',  label: 'Healthcare' },
  { id: 'technology',  label: 'Tech & Privacy' },
  { id: 'housing',     label: 'Housing' },
  { id: 'immigration', label: 'Immigration' },
  { id: 'civil_rights',label: 'Civil Rights' },
  { id: 'community',   label: 'Community' },
]

// The animated demo card owns its own state so the 40ms typewriter tick
// re-renders ONLY this subtree. It used to live in Home itself, which made
// the entire homepage (FeaturedBills included) re-render on every typed
// character, indefinitely.
function HeroDemo() {
  const [billIndex, setBillIndex] = useState(0)
  const [fading, setFading] = useState(false)

  const bill = DEMO_BILLS[billIndex]

  // The card used to type its title a character at a time and hide the
  // summary until typing finished, so a screenshot, a crawler or a screen
  // reader caught "H.R. |" over an empty body (QA). The whole card renders
  // at once now; the examples just cross-fade, and not at all for readers
  // who ask for reduced motion.
  useEffect(() => {
    let reduced = false
    try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches } catch { /* old browsers */ }
    if (reduced) return
    let fadeTimer
    const timer = setTimeout(() => {
      setFading(true)
      fadeTimer = setTimeout(() => {
        setBillIndex(prev => (prev + 1) % DEMO_BILLS.length)
        setFading(false)
      }, 400)
    }, 9000)
    return () => { clearTimeout(timer); clearTimeout(fadeTimer) }
  }, [billIndex])

  return (
    <div className={styles.heroDemo}>
      <div className={styles.profileChips}>
        {bill.chips.map((c, i) => (
          <span key={i} className={styles.chip}>{c}</span>
        ))}
      </div>
      <div className={`${styles.demoCard} ${fading ? styles.demoCardFading : ''}`}>
        <div className={styles.demoCardHeader}>
          <div className={styles.demoTag} style={{ background: bill.tagBg, color: bill.tagColor }}>
            {bill.tag}
          </div>
          <span className={styles.demoExample}>Example</span>
          <span className={`${styles.demoChamberPill} ${bill.chamber === 'House' ? styles.chamberHouse : styles.chamberSenate}`}>
            {bill.chamber}
          </span>
        </div>
        <div className={styles.demoTitle}>
          {bill.title}
        </div>
        <div className={styles.demoSummary}>
          {bill.summary}
        </div>
        <div className={styles.demoRelevance}>
          <span className={styles.relevanceDot} />
          Relevance: {bill.relevance}/10
        </div>
      </div>
      <div className={styles.demoDots}>
        {DEMO_BILLS.map((_, i) => (
          <span key={i} className={`${styles.dot} ${i === billIndex ? styles.dotActive : ''}`} />
        ))}
      </div>
    </div>
  )
}

export default function Home() {
  const navigate = useNavigate()
  const { user } = useAuth()
  const [searchQuery, setSearchQuery] = useState('')
  const [searchError, setSearchError] = useState('')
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

      {/* Hero */}
      <section className={styles.heroWrap}>
        <div className={styles.hero}>
        <div className={styles.heroText}>
          {/* Testers didn't find Ask CapitolKey from the homepage: the "how it
              works" step sits near the bottom. This is above the fold. */}
          <Link className={styles.newPill} to="/search?ask=1">
            <span className={styles.newPillTag}>New</span>
            <span>Ask CapitolKey questions about any bill</span>
            <span aria-hidden="true">→</span>
          </Link>
          <span className={styles.eyebrow}>Your Laws, Your Future</span>
          <h1 className={styles.headline}>
            What Laws Are<br />
            <span className={styles.accent}>Shaping Your Life</span>?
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
          {/* No interpunct separators between these: once the strip wraps
              (it does below ~1100px, and on every phone) a separator gets
              stranded at the end of a line. The row gap carries the
              separation instead. */}
          <div className={styles.trustStrip}>
            <span>Congress.gov</span>
            <span>State Legislatures</span>
            <span>Nonpartisan</span>
            <span>Updated Daily</span>
          </div>
        </div>

        <HeroDemo />
        </div>
      </section>

      {/* Moving this week — live bills from Congress.gov, refreshed hourly */}
      <FeaturedBills />

      {/* Search */}
      <section className={styles.searchSection}>
        <h2 className={styles.searchHeading}>Search Bills</h2>
        <p className={styles.searchSub}>Find bills by keyword, topic, bill number, or sponsor.</p>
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

      {/* Topic cards */}
      <section className={styles.topics}>
        <h2 className={styles.topicsHeading}>Explore by Topic</h2>
        <div className={styles.topicScroll}>
          {TOPICS.map(t => (
            <Card
              as={Link}
              key={t.id}
              variant="ruled"
              padding="none"
              className={styles.topicCard}
              to={`/search?q=${encodeURIComponent(t.label)}`}
            >
              <Icon name={t.id} size={24} className={styles.topicIcon} />
              <span className={styles.topicLabel}>{t.label}</span>
            </Card>
          ))}
        </div>
      </section>

      {/* How it works — condensed timeline */}
      <section className={styles.timeline}>
        <div className={styles.timelineSteps}>
          <div className={styles.timelineStep}>
            <div className={styles.timelineDot}>01</div>
            <div className={styles.timelineLabel}>Set Up Your Feed</div>
            <div className={styles.timelineSub}>Your state &amp; interests</div>
          </div>
          <div className={styles.timelineLine} />
          <div className={styles.timelineStep}>
            <div className={styles.timelineDot}>02</div>
            <div className={styles.timelineLabel}>Get Matched Bills</div>
            <div className={styles.timelineSub}>Federal + state bills</div>
          </div>
          <div className={styles.timelineLine} />
          <div className={styles.timelineStep}>
            <div className={styles.timelineDot}>03</div>
            <div className={styles.timelineLabel}>See Your Impact</div>
            <div className={styles.timelineSub}>Plain-language analysis</div>
          </div>
          <div className={styles.timelineLine} />
          <div className={styles.timelineStep}>
            <div className={styles.timelineDot}>04</div>
            <div className={styles.timelineLabel}>Ask Questions</div>
            <div className={styles.timelineSub}>Answered from the bill</div>
          </div>
        </div>
      </section>

      {/* CTA */}
      <section className={styles.ctaSection}>
        <h2>Start tracking bills that affect you.</h2>
        <p>
          {hasExistingProfile
            ? 'Welcome back. Jump back into your feed — or update your answers in Settings.'
            : 'No account needed. Set your state and interests to get started.'}
        </p>
        {/* One primary per view: the hero's "Get started" is the primary;
            this band repeats it as a secondary. */}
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
