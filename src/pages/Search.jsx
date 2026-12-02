import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useSearchParams, useNavigate, useLocation, Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import {
  getBookmarks, addBookmark, removeBookmark,
  readCachedProfile, resolveProfile,
} from '../lib/userProfile'
import { getApiBase } from '../lib/api'
import { trackInteraction } from '../lib/interactions'
import { supabase, getSessionSafe } from '../lib/supabase'
import BillCard from '../components/BillCard.jsx'
import BrowseBillCard, { BrowseBillCardSkeleton } from '../components/BrowseBillCard.jsx'
import { BROWSE_SORTS, BROWSE_STAGES, BROWSE_PAGE_SIZE, isBrowseSort, validStage, browseUrl, loadTopics } from '../lib/browse'
import { levelPhrase } from '../lib/usStates'
import { Button, Card, Chip, EmptyState, ErrorState, Field, Input, Skeleton } from '../components/ui'
import FilterBar from '../components/FilterBar'
import LoadMore from '../components/LoadMore'
import BillCardSkeleton from '../components/BillCardSkeleton'
import { formatCount, countNoun } from '../lib/formatCount'
import { makeBillId, stripBillForPersonalize } from '../lib/billId'
import useFocusAfterLoad from '../lib/useFocusAfterLoad'
import { sentenceCase } from '../lib/sentenceCase'
import styles from './Search.module.css'

const API_BASE = getApiBase()

const US_STATES = [
  { code: 'AL', name: 'Alabama' }, { code: 'AK', name: 'Alaska' },
  { code: 'AZ', name: 'Arizona' }, { code: 'AR', name: 'Arkansas' },
  { code: 'CA', name: 'California' }, { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' }, { code: 'DE', name: 'Delaware' },
  { code: 'FL', name: 'Florida' }, { code: 'GA', name: 'Georgia' },
  { code: 'HI', name: 'Hawaii' }, { code: 'ID', name: 'Idaho' },
  { code: 'IL', name: 'Illinois' }, { code: 'IN', name: 'Indiana' },
  { code: 'IA', name: 'Iowa' }, { code: 'KS', name: 'Kansas' },
  { code: 'KY', name: 'Kentucky' }, { code: 'LA', name: 'Louisiana' },
  { code: 'ME', name: 'Maine' }, { code: 'MD', name: 'Maryland' },
  { code: 'MA', name: 'Massachusetts' }, { code: 'MI', name: 'Michigan' },
  { code: 'MN', name: 'Minnesota' }, { code: 'MS', name: 'Mississippi' },
  { code: 'MO', name: 'Missouri' }, { code: 'MT', name: 'Montana' },
  { code: 'NE', name: 'Nebraska' }, { code: 'NV', name: 'Nevada' },
  { code: 'NJ', name: 'New Jersey' },
  { code: 'NM', name: 'New Mexico' }, { code: 'NY', name: 'New York' },
  { code: 'NC', name: 'North Carolina' }, { code: 'ND', name: 'North Dakota' },
  { code: 'OH', name: 'Ohio' }, { code: 'OK', name: 'Oklahoma' },
  { code: 'OR', name: 'Oregon' }, { code: 'PA', name: 'Pennsylvania' },
  { code: 'RI', name: 'Rhode Island' }, { code: 'SC', name: 'South Carolina' },
  { code: 'SD', name: 'South Dakota' }, { code: 'TN', name: 'Tennessee' },
  { code: 'TX', name: 'Texas' }, { code: 'UT', name: 'Utah' },
  { code: 'VT', name: 'Vermont' }, { code: 'VA', name: 'Virginia' },
  { code: 'WA', name: 'Washington' }, { code: 'WV', name: 'West Virginia' },
  { code: 'WI', name: 'Wisconsin' }, { code: 'WY', name: 'Wyoming' },
]

const SUGGESTION_CHIPS = [
  'Student loans',
  'Climate',
  'Healthcare',
  'Gun policy',
  'Immigration',
  'Education',
]

export default function Search() {
  const [searchParams, setSearchParams] = useSearchParams()
  // Arrived from the menu's "Ask About a Bill". Held in state because every
  // search rewrites the query string, and the hint should outlast the first
  // search.
  const [askMode] = useState(() => searchParams.get('ask') === '1')
  const navigate = useNavigate()
  const location = useLocation()
  const { user, loading: authLoading } = useAuth()

  // Seeded synchronously from this tab's cache (the old code read it in a
  // useMemo; the object identity still has to be stable or personalizeBill's
  // memoization breaks). A signed-in student in a fresh tab has no cache, so
  // the effect below fills it in from Supabase — without it, "personalize this
  // result" bounced them to the questionnaire they'd already completed.
  const [profile, setProfile] = useState(readCachedProfile)

  useEffect(() => {
    if (profile || authLoading || !user) return
    let cancelled = false
    resolveProfile(user).then(p => {
      if (!cancelled && p) setProfile(p)
    })
    return () => { cancelled = true }
  }, [profile, authLoading, user])

  const initialQuery = searchParams.get('q') || ''
  const initialTab = searchParams.get('tab') || 'federal'
  const [inputValue, setInputValue] = useState(initialQuery)
  // Inline validation: the Search button stays enabled and a short query
  // explains itself here instead (it used to grey out at 50% opacity).
  const [inputError, setInputError] = useState('')
  const inputRef = useRef(null)
  const [bills, setBills] = useState([])
  // A ?q= link starts in its loading state, so the first frame is the
  // skeleton rather than the empty prompt.
  const [loading, setLoading] = useState(() => !!initialQuery)
  const [loadingMore, setLoadingMore] = useState(false)
  // A failed "Load more" keeps the results and says so under them.
  const [loadMoreFailed, setLoadMoreFailed] = useState(false)
  const [error, setError] = useState('')
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [totalResults, setTotalResults] = useState(0)
  const [hasSearched, setHasSearched] = useState(false)

  // Filters
  const [activeTab, setActiveTab] = useState(initialTab)
  const [chamberFilter, setChamberFilter] = useState('All')
  // The state is part of the URL (?q=prison&tab=state&state=CT), so a state
  // search can be shared or reloaded. QA: the URL dropped it.
  const [selectedState, setSelectedState] = useState(() => {
    const fromUrl = String(searchParams.get('state') || '').toUpperCase()
    return US_STATES.some(s => s.code === fromUrl) ? fromUrl : (profile?.state || '')
  })
  // Browse filters live in the URL too (?tab=state&state=CT&topic=housing&stage=law&sort=recent)
  // so a filtered list can be shared. With no keyword the page browses every
  // bill we track; with a keyword and no browse filter it runs the relevance
  // search; a keyword plus a topic, stage or sort narrows the browse list.
  const topicFilter = searchParams.get('topic') || ''
  const sortFilter = isBrowseSort(searchParams.get('sort')) ? searchParams.get('sort') : ''
  const stageParamRaw = searchParams.get('stage') || 'all'
  function searchParamsFor(q, tab, stateCode = selectedState || profile?.state || '', filters = {}) {
    const f = { topic: topicFilter, stage: stageParamRaw, sort: sortFilter, ...filters }
    const out = {}
    if (q) out.q = q
    out.tab = tab
    if (tab === 'state' && stateCode) out.state = stateCode
    if (f.topic) out.topic = f.topic
    if (f.stage && f.stage !== 'all') out.stage = f.stage
    if (f.sort) out.sort = f.sort
    return out
  }

  const [topics, setTopics] = useState([])
  useEffect(() => {
    let cancelled = false
    loadTopics().then((t) => { if (!cancelled) setTopics(t) })
    return () => { cancelled = true }
  }, [])

  // Personalization state
  const [analyses, setAnalyses] = useState({})
  const [personalizingBills, setPersonalizingBills] = useState(new Set())
  const [failedBills, setFailedBills] = useState(new Set())
  const [bookmarkedIds, setBookmarkedIds] = useState(new Set())

  useEffect(() => {
    if (!user) return
    getBookmarks(user.id).then(bm => setBookmarkedIds(new Set(bm.map(b => b.bill_id))))
  }, [user])

  // Fetch when URL search param changes
  const activeQuery = searchParams.get('q') || ''
  const activeTabParam = searchParams.get('tab') || 'federal'

  useEffect(() => {
    if (activeTabParam !== activeTab) setActiveTab(activeTabParam)
  }, [activeTabParam])

  // Back/forward between state searches follows the URL's state.
  const stateParam = String(searchParams.get('state') || '').toUpperCase()
  useEffect(() => {
    if (stateParam && stateParam !== selectedState && US_STATES.some(s => s.code === stateParam)) setSelectedState(stateParam)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateParam])

  // ── Browse mode (our own bill database; see api/billBrowse.js) ──
  const levelCode = activeTab === 'state' ? (selectedState || profile?.state || '') : 'US'
  const stageFilter = validStage(stageParamRaw, levelCode || 'STATE')
  const useBrowse = !activeQuery || !!topicFilter || stageFilter !== 'all' || !!sortFilter
  const browseFilters = {
    level: levelCode,
    topic: topicFilter,
    stage: stageFilter,
    sort: sortFilter || 'important',
    chamber: chamberFilter,
    q: activeQuery,
  }
  const browseKey = JSON.stringify(browseFilters)
  const [browse, setBrowse] = useState({ bills: [], total: null, hasMore: false, nextOffset: 0 })
  // Starts as 'loading' when there is a list to fetch, so the first frame is
  // the skeleton (an empty first frame let the disclaimer jump).
  const [browseStatus, setBrowseStatus] = useState(() => (useBrowse && levelCode ? 'loading' : 'idle')) // idle | loading | ready | error
  const [browseLoadingMore, setBrowseLoadingMore] = useState(false)
  const [browseMoreFailed, setBrowseMoreFailed] = useState(false)
  const browseAbortRef = useRef(null)

  const loadBrowseFirstPage = useCallback(() => {
    browseAbortRef.current?.abort()
    if (!useBrowse || !levelCode) {
      setBrowseStatus('idle')
      return
    }
    const controller = new AbortController()
    browseAbortRef.current = controller
    setBrowseMoreFailed(false)
    setBrowseLoadingMore(false)
    setBrowseStatus('loading')
    fetch(browseUrl(browseFilters, 0), { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('browse failed'))))
      .then((json) => {
        if (controller.signal.aborted) return
        setBrowse({
          bills: json.bills || [],
          total: json.total ?? (json.bills || []).length,
          hasMore: !!json.hasMore,
          nextOffset: json.nextOffset ?? 0,
        })
        setBrowseStatus('ready')
      })
      .catch(() => { if (!controller.signal.aborted) setBrowseStatus('error') })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useBrowse, browseKey])

  useEffect(() => {
    loadBrowseFirstPage()
    return () => browseAbortRef.current?.abort()
  }, [loadBrowseFirstPage])

  async function handleBrowseLoadMore() {
    if (browseLoadingMore || !browse.hasMore) return
    browseAbortRef.current?.abort()
    const controller = new AbortController()
    browseAbortRef.current = controller
    setBrowseLoadingMore(true)
    setBrowseMoreFailed(false)
    try {
      const res = await fetch(browseUrl(browseFilters, browse.nextOffset), { signal: controller.signal })
      if (!res.ok) throw new Error('browse failed')
      const json = await res.json()
      if (controller.signal.aborted) return
      setBrowse((prev) => {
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
      if (!controller.signal.aborted) setBrowseMoreFailed(true)
    } finally {
      if (!controller.signal.aborted) setBrowseLoadingMore(false)
    }
  }

  function setBrowseFilter(next) {
    setSearchParams(searchParamsFor(activeQuery, activeTab, undefined, next), { replace: true })
  }

  // The sort menu's "Best match" (keyword search) and "Most important" (no
  // keyword) are the defaults, which the URL leaves out.
  function sortParam(v) {
    return v === 'relevance' || (v === 'important' && !activeQuery) ? '' : v
  }

  // The phone filter panel's Apply: every filter in one URL update.
  function applyPanelFilters(draft) {
    setChamberFilter(draft.chamber)
    setSearchParams(
      searchParamsFor(activeQuery, activeTab, undefined, { topic: draft.topic, stage: draft.stage, sort: sortParam(draft.sort) }),
      { replace: true },
    )
  }

  // The panel's "N bills match" line. A browse list asks the browse endpoint
  // for its total; a plain keyword search knows its total only for both
  // chambers (the chamber filter runs on the loaded results), so it says
  // nothing otherwise.
  async function countForFilters(draft, signal) {
    if (!levelCode) return null
    const sortValue = sortParam(draft.sort)
    const browse = !activeQuery || !!draft.topic || draft.stage !== 'all' || !!sortValue
    if (!browse) return draft.chamber === 'All' && hasSearched && !loading ? { value: totalResults, noun: 'result' } : null
    const res = await fetch(browseUrl({
      level: levelCode, topic: draft.topic, stage: draft.stage, sort: sortValue || 'important', chamber: draft.chamber, q: activeQuery,
    }, 0), { signal })
    if (!res.ok) return null
    const json = await res.json()
    return { value: json.total ?? (json.bills || []).length, noun: 'bill' }
  }

  function clearBrowseFilters() {
    setChamberFilter('All')
    setSearchParams(searchParamsFor(activeQuery, activeTab, undefined, { topic: '', stage: 'all', sort: '' }), { replace: true })
  }

  // Single AbortController shared by EVERY fetch path (URL-driven effect,
  // load-more, retry, state-select). Each new search aborts the previous one,
  // so a quick state-A → state-B switch can't land A's results last. The
  // effect-only controller used to cover just the URL-driven path.
  const abortRef = useRef(null)

  useEffect(() => {
    if (!activeQuery || useBrowse) {
      abortRef.current?.abort()
      setLoading(false)
      if (activeQuery) setInputValue(activeQuery)
      return
    }
    if (activeTab === 'state' && !(selectedState || profile?.state)) {
      abortRef.current?.abort()
      setBills([])
      setTotalResults(0)
      setHasMore(false)
      setHasSearched(false)
      setLoading(false)
      return
    }
    setInputValue(activeQuery)
    fetchResults(activeQuery, 1, true, activeTab)
    return () => abortRef.current?.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeQuery, activeTab, selectedState, profile?.state, useBrowse])

  async function fetchResults(query, pageNum, reset = false, tab = activeTab, stateOverride) {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const { signal } = controller

    if (reset) {
      setLoading(true)
      setBills([])
      setPage(1)
      setAnalyses({})
      setPersonalizingBills(new Set())
      setFailedBills(new Set())
    } else {
      setLoadingMore(true)
    }
    setLoadMoreFailed(false)
    setError('')
    setHasSearched(true)

    const stateParam = tab === 'state' ? (stateOverride || selectedState || profile?.state || 'US') : 'US'
    try {
      const resp = await fetch(`${API_BASE}/api/search?q=${encodeURIComponent(query)}&page=${pageNum}&state=${stateParam}`, { signal })
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}))
        throw new Error(data.error || 'Search failed')
      }
      const data = await resp.json()
      if (signal.aborted) return
      if (reset) {
        setBills(data.bills || [])
      } else {
        setBills(prev => [...prev, ...(data.bills || [])])
      }
      setPage(pageNum)
      setHasMore(data.pagination?.hasMore || false)
      setTotalResults(data.pagination?.totalResults || 0)
    } catch (err) {
      if (err.name === 'AbortError' || signal.aborted) return
      // A failed next page keeps the results already shown.
      if (reset) setError(err.message || 'Unable to search. Please try again.')
      else setLoadMoreFailed(true)
    } finally {
      // A superseding search already owns the loading flags — don't let the
      // aborted request clear them mid-flight.
      if (!signal.aborted) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }

  // Client-side chamber filter
  const filteredBills = useMemo(() => {
    if (chamberFilter === 'All') return bills
    return bills.filter(b => b.originChamber === chamberFilter)
  }, [bills, chamberFilter])

  function handleSubmit(e) {
    e.preventDefault()
    const q = inputValue.trim()
    if (q.length < 2) {
      setInputError(q ? 'Type at least 2 characters to search.' : 'Type a topic, keyword or bill number to search.')
      inputRef.current?.focus()
      return
    }
    setInputError('')
    setSearchParams(searchParamsFor(q, activeTab))
  }

  // SegmentedControl plays the selection haptic itself.
  function handleTabSwitch(tab) {
    setActiveTab(tab)
    setChamberFilter('All')
    setSearchParams(searchParamsFor(activeQuery, tab, undefined, { stage: validStage(stageParamRaw, tab === 'state' ? 'STATE' : 'US') }))
  }

  function handleChipClick(topic) {
    setInputError('')
    setInputValue(topic)
    setSearchParams(searchParamsFor(topic, activeTab))
  }

  function handleLoadMore() {
    if (activeQuery) fetchResults(activeQuery, page + 1, false)
  }

  const personalizeBill = useCallback(async (bill) => {
    // Resolve rather than trusting the render-time value: the student may have
    // tapped before the Supabase fallback landed, and bouncing them to the
    // questionnaire they already filled out is the bug we're fixing.
    const resolved = profile || (authLoading ? null : await resolveProfile(user))
    if (!resolved) {
      navigate('/profile', {
        state: {
          returnTo: `/search?${searchParams.toString()}`,
          returnState: { personalizeBill: stripBillForPersonalize(bill) },
        },
      })
      return
    }
    const billId = makeBillId(bill)
    setPersonalizingBills(prev => new Set(prev).add(billId))

    // Single attempt; returns true if analysis came back successfully
    const attempt = async () => {
      try {
        const resp = await fetch(`${API_BASE}/api/personalize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bill: stripBillForPersonalize(bill), profile: resolved })
        })
        if (!resp.ok) return false
        const data = await resp.json()
        if (data?.analysis) {
          setAnalyses(prev => ({ ...prev, [billId]: data.analysis }))
          return true
        }
        return false
      } catch {
        return false
      }
    }

    try {
      let success = await attempt()
      if (!success) {
        // Client-side retry once after a brief delay (server already retries 4x)
        await new Promise(r => setTimeout(r, 1500))
        success = await attempt()
      }
      if (!success) {
        setFailedBills(prev => new Set(prev).add(billId))
      }
    } finally {
      setPersonalizingBills(prev => {
        const next = new Set(prev)
        next.delete(billId)
        return next
      })
    }
  }, [profile, authLoading, user, navigate, searchParams])

  // Completing a profile resumes the exact action the student initiated.
  // Clear the route state first so rerenders and back/forward navigation
  // cannot accidentally trigger another LLM request.
  const resumedPersonalizationRef = useRef(false)
  useEffect(() => {
    const pendingBill = location.state?.personalizeBill
    if (!pendingBill || !profile || resumedPersonalizationRef.current) return
    resumedPersonalizationRef.current = true
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null })
    personalizeBill(pendingBill)
  }, [location.pathname, location.search, location.state, navigate, personalizeBill, profile])

  const handleTrackInteraction = useCallback(async ({ billId, actionType, topicTag }) => {
    let token = null
    if (user && supabase) {
      const session = await getSessionSafe()
      token = session?.access_token
    }
    trackInteraction(user?.id, token, { billId, actionType, topicTag })
  }, [user])

  // Ref mirror keeps this callback stable (see Results.jsx for rationale —
  // memoized BillCards need stable handler identities).
  const bookmarkedIdsRef = useRef(bookmarkedIds)
  useEffect(() => { bookmarkedIdsRef.current = bookmarkedIds }, [bookmarkedIds])

  // Resolves 'added' | 'removed' | 'failed' so BillCard can pick the haptic
  // for the outcome (src/lib/haptics.js).
  const toggleBookmark = useCallback(async (billId, bill, analysis) => {
    if (!user) return
    // Optimistic, rolled back on failure (as in Results.jsx) so the star
    // matches the error haptic BillCard plays.
    if (bookmarkedIdsRef.current.has(billId)) {
      setBookmarkedIds(prev => { const next = new Set(prev); next.delete(billId); return next })
      const ok = await removeBookmark(user.id, billId)
      if (!ok) setBookmarkedIds(prev => new Set(prev).add(billId))
      return ok ? 'removed' : 'failed'
    } else {
      setBookmarkedIds(prev => new Set(prev).add(billId))
      const ok = await addBookmark(user.id, billId, { bill, analysis })
      if (!ok) setBookmarkedIds(prev => { const next = new Set(prev); next.delete(billId); return next })
      return ok ? 'added' : 'failed'
    }
  }, [user])

  // Focus targets once a retry or the last "Load more" removes its button:
  // the count line, or the error's heading if it failed again.
  const containerRef = useRef(null)
  const listFocusTarget = () => containerRef.current?.querySelector('p[role=status], [role=alert] h2')
  const armBrowseRetry = useFocusAfterLoad(browseStatus !== 'loading', listFocusTarget)
  const armBrowseMore = useFocusAfterLoad(!browseLoadingMore, listFocusTarget)
  const armKeywordRetry = useFocusAfterLoad(!loading, listFocusTarget)
  const armKeywordMore = useFocusAfterLoad(!loadingMore, listFocusTarget)

  const filterLabel = [
    activeTab === 'state'
      ? (US_STATES.find(s => s.code === (selectedState || profile?.state))?.name || 'State')
      : 'Federal',
    chamberFilter !== 'All' ? chamberFilter : null,
  ].filter(Boolean).join(' · ')

  // Skeleton cards stand in for the next page while it loads (no spinner),
  // so the list grows when "Load more" is pressed, not when data lands.
  const browseMoreSkeletons = browseLoadingMore
    ? Math.max(1, Math.min(BROWSE_PAGE_SIZE, (browse.total ?? 0) - browse.bills.length))
    : 0
  // Keyword pages are filtered by chamber on the client, so with a chamber
  // picked a page may add nothing visible: no placeholders then.
  const keywordMoreSkeletons = loadingMore && chamberFilter === 'All' ? Math.max(1, Math.min(4, totalResults - bills.length)) : 0
  const browseFiltersActive = !!topicFilter || stageFilter !== 'all' || !!sortFilter || chamberFilter !== 'All'

  return (
    <main className={styles.page}>
      <div className={styles.container} ref={containerRef}>

        <div className={styles.header}>
          <h1 className={styles.heading}>Search bills</h1>
          <p className={styles.subhead}>Search by keyword or bill number, or browse every bill by topic, stage, and latest action.</p>
        </div>

        {askMode && (
          <p className={styles.profileHint}>
            <strong>Ask CapitolKey</strong> answers your questions about any bill, using the bill&rsquo;s own text.
            Find a bill below, open it, and tap <strong>Ask a question about this bill</strong>.
          </p>
        )}

        {/* Search card */}
        <Card variant="ruled" padding="md" className={styles.searchCard}>
          <form className={styles.searchForm} onSubmit={handleSubmit} noValidate role="search">
            <Field
              label="Search bills"
              hideLabel
              hintBelow
              hint={'Try a topic like “climate” or a bill number like “HR\u00a01234” or “S\u00a05678”'}
              error={inputError}
              className={styles.searchField}
            >
              <Input
                ref={inputRef}
                type="search"
                icon="search"
                size="lg"
                enterKeyHint="search"
                value={inputValue}
                onChange={e => {
                  setInputValue(e.target.value)
                  if (inputError && e.target.value.trim().length >= 2) setInputError('')
                }}
                placeholder="Search bills…"
              />
            </Field>
            <Button type="submit" variant="primary" size="lg" className={styles.searchBtn}>
              Search
            </Button>
          </form>
        </Card>

        <FilterBar
          level={{
            label: 'Federal or state bills',
            value: activeTab,
            onChange: handleTabSwitch,
            options: [{ value: 'federal', label: 'Federal' }, { value: 'state', label: 'State' }],
          }}
          state={activeTab === 'state' ? {
            label: 'State',
            value: selectedState,
            options: US_STATES,
            placeholder: 'Select a state',
            onChange: (code) => {
              setSelectedState(code)
              setChamberFilter('All')
              setSearchParams(searchParamsFor(activeQuery, 'state', code), { replace: true })
            },
          } : null}
          note={activeTab === 'state' && (
            <p className={styles.stateNote}>
              New Hampshire isn&rsquo;t currently supported. The NH legislature&rsquo;s website uses bot-protection that blocks automated access to bill text. We&rsquo;re working on a solution.
            </p>
          )}
          topic={{
            value: topicFilter,
            options: topics.map((t) => ({ value: t.slug, label: sentenceCase(t.navLabel) })),
            onChange: (v) => setBrowseFilter({ topic: v }),
          }}
          sort={{
            value: sortFilter || (activeQuery ? 'relevance' : 'important'),
            options: activeQuery ? [{ value: 'relevance', label: 'Best match' }, ...BROWSE_SORTS] : BROWSE_SORTS,
            onChange: (v) => setBrowseFilter({ sort: sortParam(v) }),
          }}
          chamber={{ value: chamberFilter, onChange: setChamberFilter }}
          stage={{
            value: stageFilter,
            options: BROWSE_STAGES.filter((st) => !st.stateOnly || activeTab === 'state'),
            onChange: (v) => setBrowseFilter({ stage: v }),
          }}
          showFilters={!(activeTab === 'state' && !levelCode)}
          defaults={{ topic: '', sort: activeQuery ? 'relevance' : 'important', chamber: 'All', stage: 'all' }}
          onApply={applyPanelFilters}
          countFor={countForFilters}
        />

        {/* ── Browse results (no keyword, or a keyword narrowed by topic/stage/sort) ── */}
        {useBrowse && (
          activeTab === 'state' && !levelCode ? (
            <EmptyState
              icon="pin"
              title="Select a state"
              body="Choose a legislature from the menu above to browse its bills."
            />
          ) : (
            <>
              {!activeQuery && (
                <div className={styles.suggestionRow}>
                  <span className={styles.suggestionLead}>Popular searches</span>
                  {SUGGESTION_CHIPS.map(chip => (
                    <Chip key={chip} onClick={() => handleChipClick(chip)}>{chip}</Chip>
                  ))}
                </div>
              )}

              {activeQuery && (
                <p className={styles.modeNote}>
                  With a topic, stage, or sort picked, we match &ldquo;{activeQuery}&rdquo; against bill titles in the
                  bills we track, so you may see fewer results than the full search.{' '}
                  <button
                    type="button"
                    className={styles.modeNoteLink}
                    onClick={() => setBrowseFilter({ topic: '', stage: 'all', sort: '' })}
                  >
                    Back to full search
                  </button>
                </p>
              )}

              {browseStatus === 'loading' && (
                <div role="status">
                  <span className={styles.srOnly}>Loading bills</span>
                  <p className={styles.meta} aria-hidden="true"><Skeleton width="40%" /></p>
                  <div className={styles.browseList} aria-hidden="true">
                    {[...Array(6)].map((_, i) => <BrowseBillCardSkeleton key={i} row />)}
                  </div>
                </div>
              )}

              {browseStatus === 'error' && (
                <ErrorState
                  title="These bills didn’t load"
                  body="Check your connection and try again."
                  onRetry={() => { armBrowseRetry(); loadBrowseFirstPage() }}
                />
              )}

              {browseStatus === 'ready' && browse.bills.length > 0 && (
                <>
                  <p className={styles.meta} role="status" aria-live="polite">
                    {browse.total != null && browse.total > browse.bills.length
                      ? `Showing ${formatCount(browse.bills.length)} of ${countNoun(browse.total, 'bill')}`
                      : countNoun(browse.bills.length, 'bill')}
                    {activeQuery ? ` matching “${activeQuery}”` : ''} in {levelPhrase(levelCode)}
                  </p>
                  <div className={styles.browseList}>
                    {browse.bills.map((bill) => <BrowseBillCard key={bill.id} bill={bill} />)}
                    {[...Array(browseMoreSkeletons)].map((_, i) => <BrowseBillCardSkeleton key={`more-${i}`} row />)}
                  </div>
                  {browse.hasMore && (
                    <LoadMore
                      label="Load more bills"
                      loading={browseLoadingMore}
                      failed={browseMoreFailed}
                      onLoadMore={() => { armBrowseMore(); handleBrowseLoadMore() }}
                    />
                  )}
                </>
              )}

              {browseStatus === 'ready' && browse.bills.length === 0 && (
                <EmptyState
                  title="No bills match"
                  body={`Nothing in ${levelPhrase(levelCode)} matches ${activeQuery ? `“${activeQuery}” with ` : ''}these filters. ${browseFiltersActive ? 'Try another stage, topic or chamber, or clear the filters.' : 'Try the other level, or search by keyword.'}`}
                  action={browseFiltersActive ? <Button variant="secondary" onClick={clearBrowseFilters}>Clear filters</Button> : undefined}
                />
              )}
            </>
          )
        )}

        {!useBrowse && (<>
        {/* Profile hint */}
        {/* Shown while results load too, so they don't drop when it appears. */}
        {!profile && (loading || (hasSearched && bills.length > 0)) && (
          <div className={styles.profileHint}>
            Want personalized explanations?{' '}
            <Link className={styles.profileHintLink} to="/profile" state={{ returnTo: `/search?${searchParams.toString()}` }}>
              Set up your profile
            </Link>{' '}
            to unlock the Personalize button on each bill.
          </div>
        )}

        {/* Loading skeletons, shaped like the result cards */}
        {loading && (
          <div role="status">
            <span className={styles.srOnly}>Searching</span>
            <p className={styles.meta} aria-hidden="true"><Skeleton width="40%" /></p>
            <div className={styles.grid} aria-hidden="true">
              {[...Array(6)].map((_, i) => <BillCardSkeleton key={i} />)}
            </div>
          </div>
        )}

        {/* Error */}
        {error && (
          <ErrorState
            title="Search didn’t load"
            body={error}
            onRetry={activeQuery ? () => { armKeywordRetry(); fetchResults(activeQuery, 1, true) } : undefined}
          />
        )}

        {/* Results */}
        {!loading && !error && filteredBills.length > 0 && (
          <>
            <h2 className={styles.srOnly}>Results</h2>
            <p className={styles.meta} role="status" aria-live="polite">
              {totalResults > bills.length
                ? `Showing ${formatCount(bills.length)} of ${countNoun(totalResults, 'result')}`
                : countNoun(totalResults, 'result')} for &ldquo;{activeQuery}&rdquo; &middot; {filterLabel}
            </p>
            <div className={styles.grid}>
              {filteredBills.map(bill => {
                const billId = makeBillId(bill)
                return (
                  <BillCard
                    key={billId}
                    bill={bill}
                    analysis={analyses[billId] || null}
                    personalizationFailed={failedBills.has(billId)}
                    personalizing={personalizingBills.has(billId)}
                    onPersonalize={personalizeBill}
                    isBookmarked={bookmarkedIds.has(billId)}
                    onToggleBookmark={user ? toggleBookmark : undefined}
                    onTrackInteraction={handleTrackInteraction}
                  />
                )
              })}
              {[...Array(keywordMoreSkeletons)].map((_, i) => <BillCardSkeleton key={`more-${i}`} />)}
            </div>
            {hasMore && (
              <LoadMore
                label="Load more results"
                loading={loadingMore}
                failed={loadMoreFailed}
                onLoadMore={() => { armKeywordMore(); handleLoadMore() }}
              />
            )}
          </>
        )}

        {/* Chamber filter empty (bills exist but none match chamber) */}
        {!loading && !error && hasSearched && bills.length > 0 && filteredBills.length === 0 && (
          <EmptyState
            title={`No ${chamberFilter} bills in these results`}
            body={`None of the results loaded so far for “${activeQuery}” started in the ${chamberFilter}. Show both chambers to see them.`}
            action={<Button variant="secondary" onClick={() => setChamberFilter('All')}>Show both chambers</Button>}
          />
        )}

        {/* Empty state */}
        {!loading && !error && hasSearched && bills.length === 0 && (
          <EmptyState
            title={`No bills match “${activeQuery}”`}
            body={`Check the spelling, try a shorter or broader word, or search ${activeTab === 'state' ? 'Congress' : 'a state legislature'} instead. A bill number works too, like “HR\u00a01234”.`}
            action={(
              <Button
                variant="secondary"
                onClick={() => { setChamberFilter('All'); setInputValue(''); setSearchParams(searchParamsFor('', activeTab, undefined, { topic: '', stage: 'all', sort: '' })) }}
              >
                Clear search and filters
              </Button>
            )}
          />
        )}

        {/* Initial prompt before any search */}
        {!hasSearched && !loading && (
          activeTab === 'state' && !(selectedState || profile?.state) ? (
            <EmptyState
              icon="pin"
              title="Select a state to search"
              body="Choose the legislature you want to search from the menu above."
            />
          ) : (
            <EmptyState
              title="What legislation are you looking for?"
              body="Search by topic, keyword, or bill number."
            >
              <div className={styles.suggestionChips}>
                {SUGGESTION_CHIPS.map(chip => (
                  <Chip key={chip} onClick={() => handleChipClick(chip)}>
                    {chip}
                  </Chip>
                ))}
              </div>
            </EmptyState>
          )
        )}

        </>)}

        <div className={styles.disclaimer}>
          <strong>CapitolKey is strictly nonpartisan.</strong> We explain impact, not position.
          Bill data from <a className={styles.disclaimerLink} href="https://legiscan.com" target="_blank" rel="noopener noreferrer">LegiScan</a>.
          Personalizations generated by AI.
        </div>

      </div>
    </main>
  )
}
