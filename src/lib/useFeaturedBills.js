import { useCallback, useEffect, useState } from 'react'
import { getApiBase } from './api'
import useSkeletonTiming from './useSkeletonTiming'

// GET /api/featured, fetched once for Home: the hero shows the first bill and
// "Moving this week" the rest. The backend ranks the `curated_bills` table,
// which a daily job (6:00 UTC, api/server.js refreshCuratedBills) fills with
// recently updated bills from Congress.gov.
//
// `status` already includes the Phase 3 skeleton timing, so every reader
// (hero, section, Home's layout) switches at the same moment:
//   'loading' — request in flight, or the skeleton's 300ms minimum still
//               running; `skeletonVisible` is false for the first 150ms
//   'ok'      — `bills` (0 to 3 rows) and `rankedAt`
//   'error'   — `retry()` re-runs the fetch
export default function useFeaturedBills() {
  const [state, setState] = useState({ status: 'loading', bills: [], rankedAt: null })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const resp = await fetch(`${getApiBase()}/api/featured`)
        if (!resp.ok) throw new Error('fetch failed')
        const data = await resp.json()
        if (cancelled) return
        setState({ status: 'ok', bills: Array.isArray(data.bills) ? data.bills : [], rankedAt: data.rankedAt || null })
      } catch {
        if (!cancelled) setState({ status: 'error', bills: [], rankedAt: null })
      }
    }
    load()
    return () => { cancelled = true }
  }, [attempt])

  const skeleton = useSkeletonTiming(state.status === 'loading')

  const retry = useCallback(() => {
    setState({ status: 'loading', bills: [], rankedAt: null })
    setAttempt(a => a + 1)
  }, [])

  return {
    ...state,
    status: skeleton.pending ? 'loading' : state.status,
    skeletonVisible: skeleton.visible,
    retry,
  }
}

// Whether the hero holds a card (while loading, its space is held).
export function heroHasBill(featured) {
  return featured.status === 'loading' || featured.bills.length > 0
}
