// Shared client side of /api/bills/browse (api/billBrowse.js): the filter
// vocabulary the topic pages and Search show, and the request URL.
import { getApiBase } from './api'

// Bills per page from /api/bills/browse (api/billBrowse.js BROWSE_PAGE_SIZE).
export const BROWSE_PAGE_SIZE = 24

export const BROWSE_SORTS = [
  { value: 'important', label: 'Most important' },
  { value: 'recent', label: 'Latest action' },
]

export const BROWSE_STAGES = [
  { value: 'all', label: 'All stages' },
  { value: 'introduced', label: 'Introduced' },
  { value: 'committee', label: 'In committee' },
  { value: 'passed', label: 'Passed a chamber' },
  { value: 'law', label: 'Became law' },
  // Federal bills that failed drop out of the curated pool, so this only
  // means something for states.
  { value: 'stopped', label: 'Stopped', stateOnly: true },
]

// Topic words offered as search suggestions (Search and /ask).
export const SEARCH_SUGGESTIONS = [
  'Student loans',
  'Climate',
  'Healthcare',
  'Gun policy',
  'Immigration',
  'Education',
]

export function isBrowseSort(v) {
  return BROWSE_SORTS.some((s) => s.value === v)
}

// A stage value that exists and applies at this level, else 'all'.
export function validStage(v, level) {
  const def = BROWSE_STAGES.find((s) => s.value === v)
  return def && (!def.stateOnly || (level && level !== 'US')) ? v : 'all'
}

/**
 * @param {object} f  { level: 'US'|state code, topic?, sort?, stage?, chamber?, q? }
 * @param {number} offset
 */
export function browseUrl(f, offset = 0) {
  const qs = new URLSearchParams({ level: f.level || 'US', offset: String(offset) })
  if (f.topic) qs.set('topic', f.topic)
  if (f.sort) qs.set('sort', f.sort)
  if (f.stage && f.stage !== 'all') qs.set('stage', f.stage)
  if (f.chamber && f.chamber !== 'All') qs.set('chamber', f.chamber)
  if (f.q) qs.set('q', f.q)
  return `${getApiBase()}/api/bills/browse?${qs}`
}

// Topic list for filter menus, fetched once per session.
let topicsPromise = null
export function loadTopics() {
  if (!topicsPromise) {
    topicsPromise = fetch(`${getApiBase()}/api/topics`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('topics failed'))))
      .then((json) => json.topics || [])
      .catch(() => { topicsPromise = null; return [] })
  }
  return topicsPromise
}
