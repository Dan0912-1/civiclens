import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

// Did this page load come from a "Reset password" link? With PKCE sign-in the
// link looks like any other (?code=...), and supabase-js announces it as a
// plain SIGNED_IN, not PASSWORD_RECOVERY. What tells it apart is the note
// supabase-js stored when the reset was requested. Read it before createClient,
// which uses the note up.
function openedFromResetLink() {
  try {
    if (!new URLSearchParams(window.location.search).get('code')) return false
    return Object.keys(localStorage).some((k) => k.startsWith('sb-')
      && k.endsWith('-code-verifier') && localStorage.getItem(k).includes('/PASSWORD_RECOVERY'))
  } catch { return false }
}
const fromResetLink = openedFromResetLink()

// The account this browser was signed in to when the page loaded. Read before
// createClient, which can replace it with the account of a sign-in link.
function storedSessionUserId() {
  try {
    const key = Object.keys(localStorage).find((k) => k.startsWith('sb-') && k.endsWith('-auth-token'))
    const stored = key ? JSON.parse(localStorage.getItem(key)) : null
    if (stored?.user?.id) return stored.user.id
    const payload = stored?.access_token?.split('.')[1]
    return payload ? JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).sub || null : null
  } catch { return null }
}
export const signedInAtLoad = storedSessionUserId()

export const supabase = url && anonKey ? createClient(url, anonKey, {
  auth: {
    detectSessionInUrl: true,
    flowType: 'pkce',
    autoRefreshToken: true,
    persistSession: true,
  },
}) : null

// Resolves true once a reset link has signed the user in, so they can choose a
// new password. False for every other page load, and for a link that failed.
export const passwordRecoveryReady = supabase && fromResetLink
  ? supabase.auth.initialize().then(({ error }) => !error).catch(() => false)
  : Promise.resolve(false)

// Did this page load come from a sign-in or reset link that did not work? An
// expired or used link comes back with error_description in the address; a
// link opened in another browser than the one that asked for it comes back
// with a code that can't be exchanged. Resolves 'reset' when it was clearly a
// reset link, 'other' when it may have been a sign-in, and false when the
// page load was not a link or the link worked.
function authLinkKind() {
  try {
    const params = `${window.location.search}&${window.location.hash}`
    if (!/[?&#]code=/.test(params) && !params.includes('error_description=')) return null
    return fromResetLink || params.includes('otp_expired') ? 'reset' : 'other'
  } catch { return null }
}
const linkKind = authLinkKind()
// A code can only be exchanged by the browser that asked for the link, which
// holds the matching verifier. Without one supabase-js ignores the code and
// reports no error, so that case is decided here. Read before createClient.
function codeWithoutVerifier() {
  try {
    if (!new URLSearchParams(window.location.search).get('code')) return false
    return !Object.keys(localStorage).some((k) => k.startsWith('sb-') && k.endsWith('-code-verifier'))
  } catch { return false }
}
const unusableCode = codeWithoutVerifier()
export const authLinkFailed = !supabase || !linkKind
  ? Promise.resolve(false)
  : unusableCode
    ? Promise.resolve(linkKind)
    : supabase.auth.initialize().then(({ error }) => (error ? linkKind : false)).catch(() => linkKind)

// Force-wipe all Supabase auth storage. Used as a fallback when the
// navigator.locks-based cross-tab serialization wedges (orphaned lock from
// a hot-reload, Safari bug, or a concurrent tab holding the lock).
export function wipeAuthStorage() {
  try {
    Object.keys(localStorage)
      .filter((k) => k.startsWith('sb-'))
      .forEach((k) => localStorage.removeItem(k))
  } catch {}
}

// Race a supabase.auth.* call against a timeout. On timeout, wipe any
// stored session so the next attempt starts clean, and return a normalized
// { data, error } shape that mirrors supabase-js.
//
// Use for write-path auth ops (signIn*, signUp, setSession, resend,
// resetPasswordForEmail). For reads, use getSessionSafe(). Pass
// wipeOnTimeout: false for a call that needs the current session to survive.
export async function withAuthTimeout(op, { timeoutMs = 8000, label = 'auth', wipeOnTimeout = true } = {}) {
  let timeoutId
  const timeoutPromise = new Promise((resolve) => {
    timeoutId = setTimeout(() => {
      if (wipeOnTimeout) wipeAuthStorage()
      resolve({
        data: null,
        error: {
          message: `${label} timed out. Close other CapitolKey tabs and try again.`,
          __timeout: true,
        },
      })
    }, timeoutMs)
  })
  try {
    return await Promise.race([op, timeoutPromise])
  } finally {
    clearTimeout(timeoutId)
  }
}

// getSession() can hang for 5+ seconds due to orphaned Supabase auth locks.
// This helper tries getSession() with a 2s timeout, then falls back to reading
// the token directly from localStorage (bypassing the lock entirely).
export async function getSessionSafe() {
  if (!supabase) return null
  try {
    const result = await Promise.race([
      supabase.auth.getSession(),
      new Promise(r => setTimeout(() => r(null), 2000)),
    ])
    const session = result?.data?.session
    if (session?.access_token) {
      if (!session.expires_at || session.expires_at > Math.floor(Date.now() / 1000)) {
        return session
      }
      // fall through to refresh path below with the refresh_token we have
    }
  } catch {}

  // Fallback: read token directly from localStorage (bypass lock)
  let stored = null
  let key = null
  try {
    key = Object.keys(localStorage).find(k => k.startsWith('sb-') && k.endsWith('-auth-token'))
    if (key) {
      const parsed = JSON.parse(localStorage.getItem(key))
      stored = parsed?.access_token ? parsed : parsed?.currentSession
    }
  } catch {}

  if (!stored?.access_token) return null

  // Token still valid: return it
  if (!stored.expires_at || stored.expires_at > Math.floor(Date.now() / 1000)) {
    return stored
  }

  // Token expired but we have a refresh_token: try to refresh. This is the
  // common path when a tab sits idle past the 1hr access-token lifetime —
  // without this, createClassroom / assign / etc. would bounce to "Please
  // sign in" even though the user has a live refresh_token.
  if (stored.refresh_token) {
    try {
      const result = await Promise.race([
        supabase.auth.refreshSession({ refresh_token: stored.refresh_token }),
        new Promise(r => setTimeout(() => r(null), 5000)),
      ])
      if (result?.data?.session?.access_token) return result.data.session
    } catch {}

    // If supabase-js's refreshSession hung or failed (typically because the
    // LocalLock is wedged — the same cause that timed out getSession above),
    // hit the token endpoint directly. Bypasses supabase-js entirely so a
    // stuck lock can't block account deletion / any other auth-gated write.
    try {
      const resp = await Promise.race([
        fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: anonKey,
            Authorization: `Bearer ${anonKey}`,
          },
          body: JSON.stringify({ refresh_token: stored.refresh_token }),
        }),
        new Promise((r) => setTimeout(() => r(null), 5000)),
      ])
      if (resp?.ok) {
        const data = await resp.json().catch(() => null)
        if (data?.access_token) {
          const expiresIn = data.expires_in || 3600
          const fresh = {
            access_token: data.access_token,
            refresh_token: data.refresh_token || stored.refresh_token,
            expires_in: expiresIn,
            expires_at: data.expires_at || Math.floor(Date.now() / 1000) + expiresIn,
            token_type: data.token_type || 'bearer',
            user: data.user || stored.user,
          }
          // Supabase refresh tokens are single-use: this call just spent the
          // stored one. Write the new pair back where supabase-js reads its
          // session, or its next auto-refresh replays the spent token and
          // Supabase ends the session (the "randomly signed out" reports).
          try {
            if (key) localStorage.setItem(key, JSON.stringify(fresh))
          } catch {}
          return fresh
        }
      }
    } catch {}
  }

  return null
}

// Cross-tab auth coordination. Supabase-js v2 broadcasts auth changes via
// its own BroadcastChannel, but that can miss when a sign-in on one tab
// races with a live session on another. We add a belt-and-suspenders
// channel so any tab that signs in/out triggers a reload of its peers.
const AUTH_CHANNEL_NAME = 'capitolkey-auth'
let authChannel = null
try {
  if (typeof BroadcastChannel !== 'undefined') {
    authChannel = new BroadcastChannel(AUTH_CHANNEL_NAME)
  }
} catch {}

export function broadcastAuthChange(event) {
  try {
    authChannel?.postMessage({ event, at: Date.now() })
  } catch {}
}

export function onAuthBroadcast(handler) {
  if (!authChannel) return () => {}
  const listener = (e) => handler(e.data)
  authChannel.addEventListener('message', listener)
  return () => authChannel.removeEventListener('message', listener)
}
