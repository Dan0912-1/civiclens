import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import BrowseBillCard, { BrowseBillCardSkeleton } from '../components/BrowseBillCard.jsx'
import FilterBar from '../components/FilterBar'
import LoadMore from '../components/LoadMore'
import NonpartisanTag from '../components/NonpartisanTag.jsx'
import { Button, Chip, EmptyState, ErrorState, Field, Icon, Input, Skeleton } from '../components/ui'
import {
  BROWSE_SORTS, BROWSE_STAGES, BROWSE_PAGE_SIZE, SEARCH_SUGGESTIONS,
  isBrowseSort, validStage, browseUrl, loadTopics,
} from '../lib/browse'
import { ASK_LEDE, ASK_PRIVACY, ASK_RULES, ASK_RULES_HEADING } from '../lib/askCopy'
import { US_STATES, levelPhrase } from '../lib/usStates'
import { readCachedProfile } from '../lib/userProfile'
import { formatCount, countNoun } from '../lib/formatCount'
import { sentenceCase } from '../lib/sentenceCase'
import useFocusAfterLoad from '../lib/useFocusAfterLoad'
import styles from './Ask.module.css'

const CHAMBERS = new Set(['All', 'House', 'Senate'])

/**
 * /ask: what Ask CapitolKey is, its neutrality rules, and a bill finder.
 * Questions are asked on a bill's own page (BillQA), so every card here
 * opens its bill at #ask, and the bill page's Back returns to this list.
 *
 * The finder is Search's browse list (GET /api/bills/browse, the same
 * FilterBar and BrowseBillCard): a keyword matches titles in the bills we
 * track. Bill numbers go to Search, which looks them up.
 *
 * Every filter lives in the URL (?q=&tab=state&state=CT&topic=&stage=&sort=
 * &chamber=), so Back from a bill lands on the same list.
 */
export default function Ask() {
  const [searchParams, setSearchParams] = useSearchParams()
  const suggestionsId = useId()
  const [rulesOpen, setRulesOpen] = useState(false)

  const q = searchParams.get('q') || ''
  const tab = searchParams.get('tab') === 'state' ? 'state' : 'federal'
  const stateParam = String(searchParams.get('state') || '').toUpperCase()
  // A state search with no state in the URL starts on the student's own
  // state when their profile has one.
  const [profileState] = useState(() => {
    const code = String(readCachedProfile()?.state || '').toUpperCase()
    return US_STATES.some(s => s.code === code) ? code : ''
  })
  const stateCode = US_STATES.some(s => s.code === stateParam) ? stateParam : (tab === 'state' ? profileState : '')
  const levelCode = tab === 'state' ? stateCode : 'US'
  const topic = searchParams.get('topic') || ''
  const sort = isBrowseSort(searchParams.get('sort')) ? searchParams.get('sort') : ''
  const stage = validStage(searchParams.get('stage') || 'all', levelCode || 'STATE')
  const chamber = CHAMBERS.has(searchParams.get('chamber')) ? searchParams.get('chamber') : 'All'

  const [inputValue, setInputValue] = useState(q)
  const [inputError, setInputError] = useState('')
  const inputRef = useRef(null)
  // Back/forward: the box follows the URL.
  useEffect(() => { setInputValue(q) }, [q])

  // One URL update for any change; defaults stay out of the URL. A new
  // search or level is a history entry (Back returns to the last list);
  // filter tweaks replace it.
  function update(next, { push = false } = {}) {
    const f = { q, tab, state: stateCode, topic, stage, sort, chamber, ...next }
    const out = {}
    if (f.q) out.q = f.q
    if (f.tab === 'state') {
      out.tab = 'state'
      if (f.state) out.state = f.state
    }
    if (f.topic) out.topic = f.topic
    if (f.stage && f.stage !== 'all') out.stage = f.stage
    if (f.sort && f.sort !== 'important') out.sort = f.sort
    if (f.chamber && f.chamber !== 'All') out.chamber = f.chamber
    setSearchParams(out, { replace: !push })
  }

  const [topics, setTopics] = useState([])
  useEffect(() => {
    let cancelled = false
    loadTopics().then((t) => { if (!cancelled) setTopics(t) })
    return () => { cancelled = true }
  }, [])

  // ── The list ──
  const filters = { level: levelCode, topic, stage, sort: sort || 'important', chamber, q }
  const filtersKey = JSON.stringify(filters)
  const [list, setList] = useState({ bills: [], total: null, hasMore: false, nextOffset: 0 })
  // 'loading' from the first frame when there is a list to fetch, so the
  // skeleton holds its place (an empty first frame let the page jump).
  const [status, setStatus] = useState(() => (levelCode ? 'loading' : 'idle')) // idle | loading | ready | error
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreFailed, setMoreFailed] = useState(false)
  const abortRef = useRef(null)

  const loadFirstPage = useCallback(() => {
    abortRef.current?.abort()
    if (!levelCode) {
      setStatus('idle')
      return
    }
    const controller = new AbortController()
    abortRef.current = controller
    setMoreFailed(false)
    setLoadingMore(false)
    setStatus('loading')
    fetch(browseUrl(filters, 0), { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('browse failed'))))
      .then((json) => {
        if (controller.signal.aborted) return
        setList({
          bills: json.bills || [],
          total: json.total ?? (json.bills || []).length,
          hasMore: !!json.hasMore,
          nextOffset: json.nextOffset ?? 0,
        })
        setStatus('ready')
      })
      .catch(() => { if (!controller.signal.aborted) setStatus('error') })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtersKey])

  useEffect(() => {
    loadFirstPage()
    return () => abortRef.current?.abort()
  }, [loadFirstPage])

  async function loadMore() {
    if (loadingMore || !list.hasMore) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoadingMore(true)
    setMoreFailed(false)
    try {
      const res = await fetch(browseUrl(filters, list.nextOffset), { signal: controller.signal })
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
      // Keep the list; LoadMore says the page didn't load and retries.
      if (!controller.signal.aborted) setMoreFailed(true)
    } finally {
      if (!controller.signal.aborted) setLoadingMore(false)
    }
  }

  // The phone filter sheet's "N bills match" line.
  async function countFor(draft, signal) {
    if (!levelCode) return null
    const res = await fetch(browseUrl({ ...filters, topic: draft.topic, stage: draft.stage, sort: draft.sort, chamber: draft.chamber }, 0), { signal })
    if (!res.ok) return null
    const json = await res.json()
    return { value: json.total ?? (json.bills || []).length, noun: 'bill' }
  }

  function handleSubmit(e) {
    e.preventDefault()
    const next = inputValue.trim()
    if (next.length === 1) {
      setInputError('Type at least 2 characters to search.')
      inputRef.current?.focus()
      return
    }
    setInputError('')
    update({ q: next }, { push: true })
  }

  // "Clear filters" keeps the keyword; "Clear search and filters" (a
  // keyword with nothing else to clear) drops it too.
  function clearFilters() {
    update({ topic: '', stage: 'all', sort: '', chamber: 'All' })
  }

  function clearSearch() {
    setInputValue('')
    setInputError('')
    update({ q: '', topic: '', stage: 'all', sort: '', chamber: 'All' }, { push: true })
  }

  // Focus after a retry or the last Load more removes its button: the count
  // line, or the error's heading if it failed again.
  const findRef = useRef(null)
  const focusTarget = () => findRef.current?.querySelector('p[role=status], [role=alert] h3')
  const armRetry = useFocusAfterLoad(status !== 'loading', focusTarget)
  const armMore = useFocusAfterLoad(!loadingMore, focusTarget)

  const moreSkeletons = loadingMore
    ? Math.max(1, Math.min(BROWSE_PAGE_SIZE, (list.total ?? 0) - list.bills.length))
    : 0
  const filtersActive = !!topic || stage !== 'all' || !!sort || chamber !== 'All'

  return (
    <main className={styles.page}>
      <div className={styles.container}>
        <header className={styles.header}>
          <div className={styles.titleRow}>
            <h1 className={styles.heading}>Ask about a bill</h1>
            <NonpartisanTag />
          </div>
          <p className={styles.lede}>{ASK_LEDE}</p>
          <p className={styles.lede}>Find a bill below, open it, and ask.</p>
          <details className={styles.rules} onToggle={e => setRulesOpen(e.currentTarget.open)}>
            <summary className={styles.rulesSummary}>
              <span>{ASK_RULES_HEADING}</span>
              <Icon name={rulesOpen ? 'chevronUp' : 'chevronDown'} size={20} />
            </summary>
            <ul className={styles.rulesList}>
              {ASK_RULES.map(rule => <li key={rule}>{rule}</li>)}
            </ul>
          </details>
        </header>

        <section className={styles.finder} aria-labelledby="find-heading" ref={findRef}>
          <h2 id="find-heading" className={styles.sectionHeading}>Find a bill</h2>

          {/* A plain GET form, so it also works before the app has loaded. */}
          <form className={styles.searchForm} action="/ask" method="get" onSubmit={handleSubmit} noValidate role="search">
            <Field
              label="Search bills"
              hideLabel
              hintBelow
              hint="Keywords match bill titles in the bills we track."
              error={inputError}
              className={styles.searchField}
            >
              <Input
                ref={inputRef}
                type="search"
                name="q"
                icon="search"
                size="lg"
                enterKeyHint="search"
                value={inputValue}
                onChange={e => {
                  setInputValue(e.target.value)
                  if (inputError && e.target.value.trim().length !== 1) setInputError('')
                }}
                placeholder="Search bills…"
              />
            </Field>
            <Button type="submit" variant="primary" size="lg" className={styles.searchBtn}>
              Search
            </Button>
          </form>
          <p className={styles.numberLine}>
            <Link className={styles.textLink} to="/search">
              Search by bill number
              <Icon name="arrowRight" size={16} />
            </Link>
          </p>

          <div className={styles.suggestions}>
            <p id={suggestionsId} className={styles.suggestionsLabel}>Suggestions</p>
            <div className={styles.suggestionChips} role="group" aria-labelledby={suggestionsId}>
              {SEARCH_SUGGESTIONS.map(word => (
                <Chip key={word} onClick={() => { setInputError(''); setInputValue(word); update({ q: word }, { push: true }) }}>
                  {word}
                </Chip>
              ))}
            </div>
          </div>

          <FilterBar
            level={{
              label: 'Federal or state bills',
              value: tab,
              onChange: (next) => update({ tab: next, chamber: 'All', stage: validStage(stage, next === 'state' ? 'STATE' : 'US') }, { push: true }),
              options: [{ value: 'federal', label: 'Federal' }, { value: 'state', label: 'State' }],
            }}
            state={tab === 'state' ? {
              label: 'State',
              value: stateCode,
              options: US_STATES,
              placeholder: 'Select a state',
              onChange: (code) => update({ state: code, chamber: 'All' }),
            } : null}
            topic={{
              value: topic,
              options: topics.map((t) => ({ value: t.slug, label: sentenceCase(t.navLabel) })),
              onChange: (v) => update({ topic: v }),
            }}
            sort={{ value: sort || 'important', options: BROWSE_SORTS, onChange: (v) => update({ sort: v }) }}
            chamber={{ value: chamber, onChange: (v) => update({ chamber: v }) }}
            stage={{
              value: stage,
              options: BROWSE_STAGES.filter((st) => !st.stateOnly || tab === 'state'),
              onChange: (v) => update({ stage: v }),
            }}
            showFilters={Boolean(levelCode)}
            defaults={{ topic: '', sort: 'important', chamber: 'All', stage: 'all' }}
            onApply={(draft) => update({ topic: draft.topic, sort: draft.sort, chamber: draft.chamber, stage: draft.stage })}
            countFor={countFor}
          />

          {!levelCode && (
            <EmptyState
              icon="pin"
              title="Select a state"
              body="Choose a legislature from the menu above to browse its bills."
              headingLevel={3}
            />
          )}

          {levelCode && status === 'loading' && (
            <div role="status">
              <span className={styles.srOnly}>Loading bills</span>
              <p className={styles.meta} aria-hidden="true"><Skeleton width="40%" /></p>
              <div className={styles.list} aria-hidden="true">
                {[...Array(6)].map((_, i) => <BrowseBillCardSkeleton key={i} row />)}
              </div>
            </div>
          )}

          {levelCode && status === 'error' && (
            <ErrorState
              title="These bills didn’t load"
              body="Check your connection and try again."
              onRetry={() => { armRetry(); loadFirstPage() }}
              headingLevel={3}
            />
          )}

          {levelCode && status === 'ready' && list.bills.length > 0 && (
            <>
              <p className={styles.meta} role="status" aria-live="polite">
                {list.total != null && list.total > list.bills.length
                  ? `Showing ${formatCount(list.bills.length)} of ${countNoun(list.total, 'bill')}`
                  : countNoun(list.bills.length, 'bill')}
                {q ? ` matching “${q}”` : ''} in {levelPhrase(levelCode)}
              </p>
              <div className={styles.list}>
                {list.bills.map((bill) => <BrowseBillCard key={bill.id} bill={bill} headingLevel={3} hash="#ask" />)}
                {[...Array(moreSkeletons)].map((_, i) => <BrowseBillCardSkeleton key={`more-${i}`} row />)}
              </div>
              {list.hasMore && (
                <LoadMore
                  label="Load more bills"
                  loading={loadingMore}
                  failed={moreFailed}
                  onLoadMore={() => { armMore(); loadMore() }}
                />
              )}
            </>
          )}

          {levelCode && status === 'ready' && list.bills.length === 0 && (
            <EmptyState
              title="No bills match"
              body={`Nothing in ${levelPhrase(levelCode)} matches ${q ? `“${q}” with ` : ''}these filters. ${filtersActive ? 'Try another stage, topic or chamber, or clear the filters.' : q ? 'Check the spelling, or try a shorter or broader word.' : 'Try the other level, or search by keyword.'}`}
              action={filtersActive
                ? <Button variant="secondary" onClick={clearFilters}>Clear filters</Button>
                : q ? <Button variant="secondary" onClick={clearSearch}>Clear search and filters</Button> : undefined}
              headingLevel={3}
            />
          )}
        </section>

        <p className={styles.privacy}>
          {ASK_PRIVACY}{' '}
          <Link className={styles.privacyLink} to="/privacy">Privacy Policy</Link>
        </p>
      </div>
    </main>
  )
}
