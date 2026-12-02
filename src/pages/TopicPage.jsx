import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams, useSearchParams, Link } from 'react-router-dom'
import { getApiBase } from '../lib/api'
import { setPageMeta } from '../lib/pageMeta'
import { Button, Chip, Tag, SegmentedControl, EmptyState, ErrorState } from '../components/ui'
import { readCachedProfile } from '../lib/userProfile'
import { US_STATES, stateNameFor, levelPhrase } from '../lib/usStates'
import styles from './TopicPage.module.css'

function setCanonical(href) {
  let el = document.head.querySelector('link[rel="canonical"]')
  let created = false
  if (!el) {
    el = document.createElement('link')
    el.setAttribute('rel', 'canonical')
    document.head.appendChild(el)
    created = true
  }
  const prev = el.getAttribute('href')
  el.setAttribute('href', href)
  return () => {
    if (created) el.remove()
    else if (prev) el.setAttribute('href', prev)
    else el.removeAttribute('href')
  }
}

const SORTS = [
  { value: 'important', label: 'Most important' },
  { value: 'recent', label: 'Latest action' },
]

const STAGES = [
  { value: 'all', label: 'All stages' },
  { value: 'introduced', label: 'Introduced' },
  { value: 'committee', label: 'In committee' },
  { value: 'passed', label: 'Passed a chamber' },
  { value: 'law', label: 'Became law' },
  // Federal bills that failed drop out of the curated pool, so this only
  // means something for states.
  { value: 'stopped', label: 'Stopped', stateOnly: true },
]

const STATE_PREF_KEY = 'ck_browse_state'

function rememberedState() {
  try {
    const saved = localStorage.getItem(STATE_PREF_KEY)
    if (saved && stateNameFor(saved)) return saved
  } catch { /* storage unavailable */ }
  const profileState = readCachedProfile()?.state
  return profileState && stateNameFor(profileState) ? profileState.toUpperCase() : ''
}

function rememberState(code) {
  try { localStorage.setItem(STATE_PREF_KEY, code) } catch { /* non-fatal */ }
}

// Read the list filters from the URL so a teacher can share a filtered list.
function readFilters(searchParams) {
  const rawLevel = (searchParams.get('level') || 'us').toUpperCase()
  const level = rawLevel === 'US' || !stateNameFor(rawLevel) ? 'US' : rawLevel
  const sortRaw = searchParams.get('sort')
  const sort = SORTS.some((s) => s.value === sortRaw) ? sortRaw : 'important'
  const stageRaw = searchParams.get('stage')
  const stageDef = STAGES.find((s) => s.value === stageRaw)
  const stage = stageDef && (!stageDef.stateOnly || level !== 'US') ? stageRaw : 'all'
  return { level, sort, stage }
}

function isDefaultFilters({ level, sort, stage }) {
  return level === 'US' && sort === 'important' && stage === 'all'
}

function browseUrl(slug, { level, sort, stage }, offset) {
  const qs = new URLSearchParams({ topic: slug, level, sort, offset: String(offset) })
  if (stage !== 'all') qs.set('stage', stage)
  return `${getApiBase()}/api/bills/browse?${qs}`
}

export default function TopicPage() {
  const { slug } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const [data, setData] = useState(null)
  const [status, setStatus] = useState('loading') // loading | ready | notfound | error

  const filters = readFilters(searchParams)
  const { level, sort, stage } = filters
  const filterKey = `${level}|${sort}|${stage}`

  // The student picked "State legislature" but we don't know their state yet.
  const [choosingState, setChoosingState] = useState(false)

  // The visible list. Starts as the topic payload's first page (default
  // filters) and is replaced/extended by /api/bills/browse.
  const [list, setList] = useState({ bills: [], total: null, hasMore: false, nextOffset: 0 })
  const [listStatus, setListStatus] = useState('loading') // loading | ready | error
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreFailed, setLoadMoreFailed] = useState(false)
  const abortRef = useRef(null)

  // Cold-load the topic payload so the page renders content on first paint
  // (crawlable). Re-runs when the slug changes.
  useEffect(() => {
    let cancelled = false
    setStatus('loading')
    setData(null)
    fetch(`${getApiBase()}/api/topics/${encodeURIComponent(slug)}`)
      .then(async (res) => {
        if (cancelled) return
        if (res.status === 404) { setStatus('notfound'); return }
        if (!res.ok) { setStatus('error'); return }
        const json = await res.json()
        if (cancelled) return
        setData(json)
        setStatus('ready')
      })
      .catch(() => { if (!cancelled) setStatus('error') })
    return () => { cancelled = true }
  }, [slug])

  // Fill the list whenever the filters change. Default filters reuse the topic
  // payload (no second request); anything else asks the browse endpoint.
  const loadFirstPage = useCallback(() => {
    if (status !== 'ready' || !data) return
    abortRef.current?.abort()
    setLoadMoreFailed(false)
    if (isDefaultFilters(filters)) {
      setList({
        bills: data.bills || [],
        total: data.total ?? (data.bills || []).length,
        hasMore: !!data.hasMore,
        nextOffset: data.nextOffset ?? (data.bills || []).length,
      })
      setListStatus('ready')
      return
    }
    const controller = new AbortController()
    abortRef.current = controller
    setListStatus('loading')
    fetch(browseUrl(slug, filters, 0), { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('browse failed'))))
      .then((json) => {
        if (controller.signal.aborted) return
        setList({
          bills: json.bills || [],
          total: json.total ?? (json.bills || []).length,
          hasMore: !!json.hasMore,
          nextOffset: json.nextOffset ?? 0,
        })
        setListStatus('ready')
      })
      .catch(() => { if (!controller.signal.aborted) setListStatus('error') })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, data, slug, filterKey])

  useEffect(() => {
    loadFirstPage()
    return () => abortRef.current?.abort()
  }, [loadFirstPage])

  async function handleLoadMore() {
    if (loadingMore || !list.hasMore) return
    const controller = new AbortController()
    abortRef.current?.abort()
    abortRef.current = controller
    setLoadingMore(true)
    setLoadMoreFailed(false)
    try {
      const res = await fetch(browseUrl(slug, filters, list.nextOffset), { signal: controller.signal })
      if (!res.ok) throw new Error('browse failed')
      const json = await res.json()
      if (controller.signal.aborted) return
      setList((prev) => {
        const seen = new Set(prev.bills.map((b) => b.id))
        return {
          bills: [...prev.bills, ...(json.bills || []).filter((b) => !seen.has(b.id))],
          total: prev.total,
          hasMore: !!json.hasMore,
          nextOffset: json.nextOffset ?? prev.nextOffset,
        }
      })
    } catch {
      if (!controller.signal.aborted) setLoadMoreFailed(true)
    } finally {
      if (!controller.signal.aborted) setLoadingMore(false)
    }
  }

  // Write filters to the URL, leaving defaults out so the plain topic URL
  // stays canonical.
  function updateFilters(next) {
    const merged = { ...filters, ...next }
    const stageDef = STAGES.find((s) => s.value === merged.stage)
    if (stageDef?.stateOnly && merged.level === 'US') merged.stage = 'all'
    const params = {}
    if (merged.level !== 'US') params.level = merged.level.toLowerCase()
    if (merged.sort !== 'important') params.sort = merged.sort
    if (merged.stage !== 'all') params.stage = merged.stage
    setSearchParams(params, { replace: true })
  }

  function chooseCongress() {
    setChoosingState(false)
    updateFilters({ level: 'US' })
  }

  function chooseStateMode() {
    if (level !== 'US') return
    const remembered = rememberedState()
    if (remembered) {
      setChoosingState(false)
      updateFilters({ level: remembered })
    } else {
      setChoosingState(true)
    }
  }

  function pickState(code) {
    if (!code) return
    rememberState(code)
    setChoosingState(false)
    updateFilters({ level: code })
  }

  // Per-topic crawlable meta: real <title>, description, and canonical. Googlebot
  // executes JS so it reads these; non-JS bots get the equivalent server-rendered
  // page via the /render/topic/:slug Vercel rewrite.
  useEffect(() => {
    if (status !== 'ready' || !data?.topic) return
    const t = data.topic
    const restoreMeta = setPageMeta({ title: `${t.title} | CapitolKey`, description: t.metaDescription })
    const restoreCanonical = setCanonical(t.canonical)
    return () => {
      restoreMeta()
      restoreCanonical()
    }
  }, [status, data])

  if (status === 'loading') {
    return (
      <main className={styles.page}>
        <div className={styles.center}><div className={styles.spinner} /></div>
      </main>
    )
  }

  if (status === 'notfound') {
    return (
      <main className={styles.page}>
        <div className={styles.center}>
          <h1>Topic not found</h1>
          <p>We don't have a page for that topic yet.</p>
          <Link to="/topics" className={styles.link}>Browse all topics</Link>
        </div>
      </main>
    )
  }

  if (status === 'error' || !data) {
    return (
      <main className={styles.page}>
        <div className={styles.center}>
          <h1>Something went wrong</h1>
          <p>We couldn't load this topic. Please try again.</p>
          <Link to="/topics" className={styles.link}>Browse all topics</Link>
        </div>
      </main>
    )
  }

  const { topic } = data
  const stateMode = level !== 'US' || choosingState
  const where = levelPhrase(level)
  const stateName = level !== 'US' ? stateNameFor(level) : ''
  const scopeSentence = level === 'US'
    ? 'Here is what is moving in Congress right now, explained in plain language.'
    : `Here is what is moving in the ${stateName} legislature right now, explained in plain language.`
  const introText = `${topic.introBody ?? topic.intro} ${topic.introBody ? scopeSentence : ''}`.trim()
  const visibleStages = STAGES.filter((s) => !s.stateOnly || level !== 'US')
  const filtersActive = sort !== 'important' || stage !== 'all'
  const { bills, total, hasMore } = list

  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <nav className={styles.breadcrumb} aria-label="Breadcrumb">
          <Link to="/">Home</Link>
          <span className={styles.breadcrumbSep}>/</span>
          <Link to="/topics">Topics</Link>
          <span className={styles.breadcrumbSep}>/</span>
          <span className={styles.breadcrumbCurrent}>{topic.navLabel}</span>
        </nav>

        <header className={styles.hero}>
          <h1>{topic.title}</h1>
          <p className={styles.intro}>{introText}</p>
        </header>

        {/* Congress vs state switch. Always visible so every list says whose
            bills it holds. */}
        <div className={styles.levelSwitch}>
          <SegmentedControl
            label="Whose bills to show"
            value={stateMode ? 'state' : 'us'}
            onChange={(v) => (v === 'us' ? chooseCongress() : chooseStateMode())}
            options={[
              { value: 'us', label: 'U.S. Congress' },
              { value: 'state', label: 'State legislature' },
            ]}
          />
          {stateMode && (
            <select
              className={styles.select}
              aria-label="Choose a state"
              value={level !== 'US' ? level : ''}
              onChange={(e) => pickState(e.target.value)}
            >
              <option value="" disabled>Choose a state</option>
              {US_STATES.map((s) => (
                <option key={s.code} value={s.code}>{s.name}</option>
              ))}
            </select>
          )}
        </div>

        {choosingState && level === 'US' ? (
          <EmptyState
            icon="pin"
            title="Pick a state"
            body={`Choose a state above to see ${topic.navLabel.toLowerCase()} bills in its legislature.`}
          />
        ) : (
          <>
            <div className={styles.filterBar}>
              <div className={styles.stageChips} role="group" aria-label="Filter by stage">
                {visibleStages.map((s) => (
                  <Chip
                    key={s.value}
                    selected={stage === s.value}
                    onClick={() => updateFilters({ stage: s.value })}
                  >
                    {s.label}
                  </Chip>
                ))}
              </div>
              <label className={styles.sortLabel}>
                <span>Sort</span>
                <select
                  className={styles.select}
                  value={sort}
                  onChange={(e) => updateFilters({ sort: e.target.value })}
                >
                  {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </label>
            </div>

            {listStatus === 'loading' && (
              <div className={styles.listLoading}><div className={styles.spinner} /></div>
            )}

            {listStatus === 'error' && (
              <ErrorState
                title="We couldn't load these bills"
                body="Check your connection and try again."
                onRetry={loadFirstPage}
              />
            )}

            {listStatus === 'ready' && bills.length > 0 && (
              <>
                <p className={styles.countLabel} aria-live="polite">
                  {total != null && total > bills.length
                    ? `Showing ${bills.length} of ${total.toLocaleString()} bills in ${where}`
                    : `${bills.length} ${bills.length === 1 ? 'bill' : 'bills'} in ${where}`}
                </p>
                <div className={styles.billList}>
                  {bills.map((bill) => (
                    <Link key={bill.id} to={bill.path} className={styles.billCard}>
                      <div className={styles.billMeta}>
                        <Tag tone={bill.jurisdiction === 'US' ? 'navy' : 'brass'} className={styles.levelTag}>
                          {bill.jurisdictionLabel || (bill.jurisdiction === 'US' ? 'U.S. Congress' : stateNameFor(bill.jurisdiction))}
                        </Tag>
                        <span className={styles.billLabel}>{bill.billLabel}</span>
                        {bill.statusLabel && (
                          <>
                            <span className={styles.metaDot}>·</span>
                            <span className={styles.statusBadge}>{bill.statusLabel}</span>
                          </>
                        )}
                        {bill.latestActionDate && (
                          <>
                            <span className={styles.metaDot}>·</span>
                            <span>{bill.latestActionDate}</span>
                          </>
                        )}
                      </div>
                      <h2 className={styles.billTitle}>{bill.title}</h2>
                      {bill.summary && <p className={styles.billSummary}>{bill.summary}</p>}
                    </Link>
                  ))}
                </div>

                {hasMore && (
                  <div className={styles.loadMoreWrap}>
                    <Button variant="secondary" loading={loadingMore} onClick={handleLoadMore}>
                      Load more bills
                    </Button>
                    {loadMoreFailed && (
                      <p className={styles.loadMoreError} role="alert">That didn't load. Try again.</p>
                    )}
                  </div>
                )}
              </>
            )}

            {listStatus === 'ready' && bills.length === 0 && (
              filtersActive ? (
                <EmptyState
                  title="No bills match these filters"
                  body={`No ${topic.navLabel.toLowerCase()} bills in ${where} match these filters.`}
                  action={(
                    <Button variant="secondary" onClick={() => updateFilters({ sort: 'important', stage: 'all' })}>
                      Clear filters
                    </Button>
                  )}
                />
              ) : (
                <EmptyState
                  title="No bills here yet"
                  body={`No current ${topic.navLabel.toLowerCase()} bills in ${where} yet. New legislation is added every day.`}
                  action={<Button variant="secondary" to="/search">Search all bills</Button>}
                />
              )
            )}
          </>
        )}

        <p className={styles.footerNote}>
          CapitolKey explains real legislation in plain language, without taking a side.{' '}
          <Link to="/topics" className={styles.link}>See all topics</Link>
        </p>
      </div>
    </main>
  )
}
