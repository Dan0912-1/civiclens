import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams, useSearchParams, Link } from 'react-router-dom'
import { getApiBase } from '../lib/api'
import { setPageMeta } from '../lib/pageMeta'
import useFocusAfterLoad from '../lib/useFocusAfterLoad'
import { sentenceCase } from '../lib/sentenceCase'
import { Button, EmptyState, ErrorState, Skeleton } from '../components/ui'
import BrowseBillCard, { BrowseBillCardSkeleton } from '../components/BrowseBillCard'
import FilterBar from '../components/FilterBar'
import LoadMore from '../components/LoadMore'
import { formatCount, countNoun } from '../lib/formatCount'
import { readCachedProfile } from '../lib/userProfile'
import { US_STATES, stateNameFor, levelPhrase } from '../lib/usStates'
import { BROWSE_SORTS, BROWSE_STAGES, BROWSE_PAGE_SIZE, isBrowseSort, validStage, browseUrl } from '../lib/browse'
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

const STATE_PREF_KEY = 'ck_browse_state'

// Loading shapes. Six cards fill the first screen at every width. The intro
// skeleton is 7 lines on a phone and 3 from 601px (CSS introSkeleton): the
// most common lengths across the 14 topics, measured at 390 (6 to 9 lines)
// and 1280 (3 to 4).
const LIST_SKELETON_CARDS = 6
const INTRO_SKELETON_LINES = 7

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
  const sort = isBrowseSort(sortRaw) ? sortRaw : 'important'
  const stage = validStage(searchParams.get('stage'), level)
  return { level, sort, stage }
}

function isDefaultFilters({ level, sort, stage }) {
  return level === 'US' && sort === 'important' && stage === 'all'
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
  const [topicAttempt, setTopicAttempt] = useState(0)
  // Focus targets once a retry or the last "Load more" removes its button:
  // the page heading after a topic retry, the count line (or the error's
  // heading) after the list reloads or grows.
  const containerRef = useRef(null)
  const listFocusTarget = () => containerRef.current?.querySelector('p[role=status], [role=alert] h2')
  const armTopicFocus = useFocusAfterLoad(status !== 'loading', () => containerRef.current?.querySelector('h1'))
  const armListFocus = useFocusAfterLoad(listStatus !== 'loading', listFocusTarget)
  const armMoreFocus = useFocusAfterLoad(!loadingMore, listFocusTarget)
  const retryTopic = useCallback(() => { armTopicFocus(); setTopicAttempt((a) => a + 1) }, [armTopicFocus])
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
  }, [slug, topicAttempt])

  // Fill the list whenever the filters change. Default filters reuse the topic
  // payload (no second request); anything else asks the browse endpoint.
  const loadFirstPage = useCallback(() => {
    if (status !== 'ready' || !data) return
    abortRef.current?.abort()
    // An aborted "Load more" never clears its own flag.
    setLoadingMore(false)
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
    fetch(browseUrl({ ...filters, topic: slug }, 0), { signal: controller.signal })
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
      const res = await fetch(browseUrl({ ...filters, topic: slug }, list.nextOffset), { signal: controller.signal })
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
    merged.stage = validStage(merged.stage, merged.level)
    const params = {}
    if (merged.level !== 'US') params.level = merged.level.toLowerCase()
    if (merged.sort !== 'important') params.sort = merged.sort
    if (merged.stage !== 'all') params.stage = merged.stage
    setSearchParams(params, { replace: true })
  }

  // The phone filter panel's "N bills match" line.
  async function countForFilters(draft, signal) {
    const res = await fetch(browseUrl({ level, topic: slug, sort: draft.sort, stage: draft.stage }, 0), { signal })
    if (!res.ok) return null
    const json = await res.json()
    return { value: json.total ?? (json.bills || []).length, noun: 'bill' }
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

  const ready = status === 'ready' && data
  const topic = ready ? data.topic : null
  const stateMode = level !== 'US' || choosingState
  const where = levelPhrase(level)
  const stateName = level !== 'US' ? stateNameFor(level) : ''
  const scopeSentence = level === 'US'
    ? 'Here is what is moving in Congress right now, explained in plain language.'
    : `Here is what is moving in the ${stateName} legislature right now, explained in plain language.`
  const introText = topic ? `${topic.introBody ?? topic.intro} ${topic.introBody ? scopeSentence : ''}`.trim() : ''
  const visibleStages = BROWSE_STAGES.filter((s) => !s.stateOnly || level !== 'US')
  const filtersActive = sort !== 'important' || stage !== 'all'
  const { bills, total, hasMore } = list
  // The list is settled once it, and any page being added, has landed.
  const listSettled = ready && listStatus !== 'loading' && !loadingMore
  // Skeleton cards stand in for the next page while it loads, so the button
  // and footer move when the press lands, not when the data does.
  const moreSkeletons = loadingMore ? Math.max(1, Math.min(BROWSE_PAGE_SIZE, (total ?? 0) - bills.length)) : 0

  if (status === 'notfound' || status === 'error') {
    return (
      <main className={styles.page}>
        <div className={styles.container} ref={containerRef}>
          <Breadcrumb current={status === 'notfound' ? 'Not found' : null} />
          {status === 'notfound' ? (
            <EmptyState
              headingLevel={1}
              title="Topic not found"
              body="We don’t have a page for that topic yet. Every topic we cover is on the topics page."
              action={<Button variant="secondary" to="/topics">Browse all topics</Button>}
            />
          ) : (
            <ErrorState
              headingLevel={1}
              title="This topic didn’t load"
              body="Check your connection and try again."
              onRetry={retryTopic}
            />
          )}
        </div>
      </main>
    )
  }

  return (
    <main className={styles.page}>
      <div className={styles.container} ref={containerRef}>
        <Breadcrumb current={topic ? sentenceCase(topic.navLabel) : undefined} />

        {topic ? (
          <header className={styles.hero}>
            <h1>{sentenceCase(topic.title)}</h1>
            <p className={styles.intro}>{introText}</p>
          </header>
        ) : (
          <header className={styles.hero}>
            <h1 className={styles.srOnly}>Loading topic</h1>
            <div aria-hidden="true">
              <span className={styles.titleSkeleton}><Skeleton width="55%" /></span>
              <span className={styles.introSkeleton}><Skeleton lines={INTRO_SKELETON_LINES} /></span>
            </div>
          </header>
        )}

        {/* Congress vs state switch, sort and stage. Always visible so every
            list says whose bills it holds. */}
        <FilterBar
          level={{
            label: 'Whose bills to show',
            value: stateMode ? 'state' : 'us',
            onChange: (v) => (v === 'us' ? chooseCongress() : chooseStateMode()),
            options: [
              { value: 'us', label: 'U.S. Congress' },
              { value: 'state', label: 'State legislature' },
            ],
          }}
          state={stateMode ? {
            label: 'Choose a state',
            value: level !== 'US' ? level : '',
            options: US_STATES,
            placeholder: 'Choose a state',
            placeholderDisabled: true,
            onChange: pickState,
          } : null}
          showFilters={!(choosingState && level === 'US')}
          sort={{ value: sort, options: BROWSE_SORTS, onChange: (v) => updateFilters({ sort: v }) }}
          stage={{ value: stage, options: visibleStages, onChange: (v) => updateFilters({ stage: v }) }}
          defaults={{ sort: 'important', stage: 'all' }}
          onApply={(d) => updateFilters({ sort: d.sort, stage: d.stage })}
          countFor={countForFilters}
        />

        {choosingState && level === 'US' ? (
          <EmptyState
            icon="pin"
            title="Pick a state"
            body={`Choose a state above to see ${(topic?.navLabel || 'these').toLowerCase()} bills in its legislature.`}
          />
        ) : (
          <>
            {(!ready || listStatus === 'loading') && (
              <div role="status">
                <span className={styles.srOnly}>Loading bills</span>
                <p className={styles.countLabel} aria-hidden="true"><Skeleton width="40%" /></p>
                <div className={styles.billList} aria-hidden="true">
                  {Array.from({ length: LIST_SKELETON_CARDS }, (_, i) => <BrowseBillCardSkeleton key={i} row />)}
                </div>
              </div>
            )}

            {ready && listStatus === 'error' && (
              <ErrorState
                title="These bills didn’t load"
                body="Check your connection and try again."
                onRetry={() => { armListFocus(); loadFirstPage() }}
              />
            )}

            {ready && listStatus === 'ready' && bills.length > 0 && (
              <>
                <p className={styles.countLabel} role="status" aria-live="polite">
                  {total != null && total > bills.length
                    ? `Showing ${formatCount(bills.length)} of ${countNoun(total, 'bill')} in ${where}`
                    : `${countNoun(bills.length, 'bill')} in ${where}`}
                </p>
                <div className={styles.billList}>
                  {bills.map((bill) => (
                    <BrowseBillCard key={bill.id} bill={bill} />
                  ))}
                  {Array.from({ length: moreSkeletons }, (_, i) => <BrowseBillCardSkeleton key={`more-${i}`} row />)}
                </div>

                {hasMore && (
                  <LoadMore
                    label="Load more bills"
                    loading={loadingMore}
                    failed={loadMoreFailed}
                    onLoadMore={() => { armMoreFocus(); handleLoadMore() }}
                  />
                )}
              </>
            )}

            {ready && listStatus === 'ready' && bills.length === 0 && (
              filtersActive ? (
                <EmptyState
                  title="No bills match these filters"
                  body={`No ${topic.navLabel.toLowerCase()} bills in ${where} are at this stage. Pick another stage, or clear the filters.`}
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

        {/* Held back until the list has landed: it sits under the list, so
            showing it earlier would push it down as cards arrive. */}
        {listSettled && (
          <p className={styles.footerNote}>
            CapitolKey explains real legislation in plain language, without taking a side.{' '}
            <Link to="/topics" className={styles.link}>See all topics</Link>
          </p>
        )}
      </div>
    </main>
  )
}

// Home / Topics / current. `current` undefined: a skeleton while the topic
// loads; null: no current page (the topic failed to load).
function Breadcrumb({ current }) {
  return (
    <nav className={styles.breadcrumb} aria-label="Breadcrumb">
      <Link to="/">Home</Link>
      <span className={styles.breadcrumbSep} aria-hidden="true">/</span>
      <Link to="/topics">Topics</Link>
      {current !== null && <span className={styles.breadcrumbSep} aria-hidden="true">/</span>}
      {current === undefined
        ? <span className={styles.breadcrumbSkeleton}><Skeleton width="100%" /></span>
        : current && <span className={styles.breadcrumbCurrent} aria-current="page">{current}</span>}
    </nav>
  )
}
