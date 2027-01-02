import { supabase, getSessionSafe } from './supabase'

const STORAGE_KEY = 'ck_offline_queue'
const MAX_QUEUE_SIZE = 50
// Items are kept through rate limits, sign-in lapses and server errors, so
// something has to end the ones that will never succeed.
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

function readQueue() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
  } catch {
    return []
  }
}

function writeQueue(queue) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(queue))
}

// Worth another try later; any other 4xx will get the same answer again.
// Status 0 is how supabase-js reports a request that never reached the server.
function isRetryable(status) {
  return !status || status === 401 || status === 408 || status === 429 || status >= 500
}

// Which account was signed in when an item was queued (the id only, never the
// token), so a kept item is not sent under anyone else's.
function signedInUserId() {
  try {
    const key = Object.keys(localStorage).find(k => k.startsWith('sb-') && k.endsWith('-auth-token'))
    const stored = JSON.parse(localStorage.getItem(key))
    return (stored?.user || stored?.currentSession?.user)?.id || null
  } catch {
    return null
  }
}

/**
 * Add a failed request to the offline queue for later replay.
 * @param {string} url - The request URL (or a descriptor like 'supabase:bookmarks:upsert')
 * @param {string} method - HTTP method (POST, DELETE, etc.)
 * @param {object|string} body - Request body (will be JSON-stringified if object)
 * @param {object} [headers] - Optional headers to include on replay
 */
export function enqueue(url, method, body, headers = {}) {
  const queue = readQueue()
  // Strip Authorization header — tokens expire and should not be persisted.
  // Fresh tokens are obtained at replay time via getSessionSafe().
  const { Authorization, authorization, ...safeHeaders } = headers
  const userId = signedInUserId()
  queue.push({
    // Tells apart two otherwise identical items when a flush removes one.
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    ...(userId && { userId }),
    url,
    method,
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: safeHeaders,
    timestamp: Date.now(),
  })
  // Drop oldest items if over max size
  while (queue.length > MAX_QUEUE_SIZE) {
    queue.shift()
  }
  writeQueue(queue)
}

/**
 * Replay a single Supabase bookmark operation.
 * Returns true when the item is finished with (sent, or refused for good),
 * false to keep it for later.
 */
async function replaySupabaseBookmark(item) {
  if (!supabase) return true // can't replay without client — discard
  const body = JSON.parse(item.body)

  if (item.method === 'POST') {
    // upsert bookmark. Preserve saved_status_stage if the enqueuer stored
    // it (addBookmark does) — otherwise replayed rows lose the staleness
    // baseline and the "status changed since you saved this" banner never
    // fires for offline-created bookmarks.
    const row = {
      user_id: body.user_id,
      bill_id: body.bill_id,
      bill_data: body.bill_data,
    }
    if (body.saved_status_stage != null) row.saved_status_stage = body.saved_status_stage
    const { error, status } = await supabase
      .from('bookmarks')
      .upsert(row, { onConflict: 'user_id,bill_id' })
    return !error || !isRetryable(status)
  }

  if (item.method === 'DELETE') {
    const { error, status } = await supabase
      .from('bookmarks')
      .delete()
      .eq('user_id', body.user_id)
      .eq('bill_id', body.bill_id)
    return !error || !isRetryable(status)
  }

  return true // unknown method — discard
}

const itemKey = (item) => JSON.stringify(item)

// Signing out or switching accounts empties the queue, which can happen while
// a flush is still working through the copy it read at the start.
function stillQueued(item) {
  const key = itemKey(item)
  return readQueue().some(queued => itemKey(queued) === key)
}

async function replayQueue() {
  const handled = new Set()

  for (const item of readQueue()) {
    if (Date.now() - item.timestamp > MAX_AGE_MS) {
      handled.add(itemKey(item))
      continue
    }

    try {
      // Supabase bookmark operations stored with a descriptor URL
      if (item.url === 'supabase:bookmarks') {
        if (!stillQueued(item)) continue
        if (await replaySupabaseBookmark(item)) handled.add(itemKey(item))
        continue
      }

      // Standard fetch replay — obtain fresh auth token
      const session = await getSessionSafe()
      if (!stillQueued(item)) continue
      if (item.userId) {
        // Without that account's token this would only be refused, or be
        // recorded as someone else's. Wait for it, until the item ages out.
        if (!session?.access_token) continue
        if (session.user?.id !== item.userId) {
          handled.add(itemKey(item))
          continue
        }
      }
      const authHeader = session?.access_token
        ? { Authorization: `Bearer ${session.access_token}` }
        : {}
      const resp = await fetch(item.url, {
        method: item.method,
        headers: {
          'Content-Type': 'application/json',
          ...item.headers,
          ...authHeader,
        },
        body: item.body,
      })
      if (resp.ok || !isRetryable(resp.status)) handled.add(itemKey(item))
    } catch {
      // Network error — still offline, keep this and all remaining items
      break
    }
  }

  // Read again so that anything queued while this was running survives.
  if (handled.size) writeQueue(readQueue().filter(item => !handled.has(itemKey(item))))
}

let flushing = null

/**
 * Replay all queued requests. Removes the ones that were sent or refused for
 * good, and stops on network errors (still offline). A call made while a flush
 * is running joins it, so nothing is sent twice.
 */
export function flush() {
  if (!flushing) flushing = replayQueue().finally(() => { flushing = null })
  return flushing
}

/**
 * Returns the number of pending items in the offline queue.
 */
export function getPendingCount() {
  return readQueue().length
}
