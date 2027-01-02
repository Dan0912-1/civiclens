import { createContext, useContext, useState, useEffect, useRef, useCallback, Fragment } from 'react'
import {
  supabase, getSessionSafe, withAuthTimeout, wipeAuthStorage, broadcastAuthChange, onAuthBroadcast,
  passwordRecoveryReady, authLinkFailed, signedInAtLoad,
} from '../lib/supabase'
import {
  saveProfile, readProfileRow, seedProfileIfAbsent, PROFILE_READ_FAILED,
  forgetUnsavedProfile,
} from '../lib/userProfile'
import { resetPushState, teardownPushNotifications } from '../lib/pushNotifications'
import { phIdentify, phReset, phCapture } from '../lib/posthog'
import { Capacitor } from '@capacitor/core'
import { Browser } from '@capacitor/browser'
import { App } from '@capacitor/app'
import { SignInWithApple } from '@capacitor-community/apple-sign-in'
import AuthModal from '../components/AuthModal.jsx'

const isNative = Capacitor.getPlatform() !== 'web'
const isIOS = Capacitor.getPlatform() === 'ios'

function generateNonce(length = 32) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  const values = crypto.getRandomValues(new Uint8Array(length))
  return Array.from(values, (v) => chars[v % chars.length]).join('')
}

async function sha256(message) {
  const msgBuffer = new TextEncoder().encode(message)
  const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Per-person data that must not outlive a sign-out on a shared device. The two
// classroom keys mirror JOINED_KEY / ANON_ID_KEY in src/lib/classroom.js (kept
// inline so the entry chunk doesn't pull in the classroom module): without
// clearing them, the next student on a shared Chromebook or iPad saw the
// previous student's classes and had completions credited to them. Each call
// is guarded because a storage-blocked browser throws on removeItem too.
function clearLocalUserState() {
  const drop = (store, key) => { try { store.removeItem(key) } catch {} }
  localOwner = null
  drop(sessionStorage, LOCAL_OWNER_KEY)
  forgetUnsavedProfile()
  drop(sessionStorage, 'civicProfile')
  drop(sessionStorage, 'civicInteractions')
  drop(sessionStorage, 'ck_joined_classrooms')
  drop(localStorage, 'ck_joined_classrooms')
  drop(localStorage, 'ck_anon_student_id')
  drop(localStorage, 'ck_offline_queue')
}

// Whose answers this tab holds: the account it was last signed in to, or
// nobody (anonymous work, which a sign-in is allowed to take over). Sign-in
// uploads the tab's answers to an account that has none, so when the account
// changes without a sign-out (a sign-in link for someone else opened on the
// same device, in this tab or another) the first student's answers were
// copied into the second student's account.
const LOCAL_OWNER_KEY = 'ck_local_owner'
let localOwner = null
try { localOwner = sessionStorage.getItem(LOCAL_OWNER_KEY) } catch {}
if (!localOwner) localOwner = signedInAtLoad

/**
 * Call before anything acts on a newly signed-in user. Clears the tab's
 * per-person data when it belonged to a different account; returns true then.
 */
function claimLocalStateFor(userId) {
  if (!userId) return false
  const switched = Boolean(localOwner && localOwner !== userId)
  if (switched) {
    clearLocalUserState()
    resetPushState()
  }
  localOwner = userId
  try { sessionStorage.setItem(LOCAL_OWNER_KEY, userId) } catch {}
  return switched
}

const AuthContext = createContext({
  user: null,
  loading: true,
  signInWithGoogle: () => {},
  signInWithApple: () => {},
  signInWithEmail: () => {},
  signUpWithEmail: () => {},
  resetPassword: () => {},
  updatePassword: () => {},
  signOut: () => {},
  getToken: async () => null,
})

export function useAuth() {
  return useContext(AuthContext)
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)
  // The "Choose a new password" dialog: null until a reset link opens it, then
  // true, then false (still mounted, so it can play its exit).
  const [recoveryOpen, setRecoveryOpen] = useState(null)
  // Goes up when the tab changes from one account to another, which remounts
  // the pages so nothing the first account loaded stays on screen.
  const [accountSwitches, setAccountSwitches] = useState(0)
  const adoptUser = useCallback((nextUser) => {
    if (claimLocalStateFor(nextUser?.id)) setAccountSwitches((n) => n + 1)
  }, [])
  // Open after a sign-in or reset link failed; null until that happens.
  const [linkFailedOpen, setLinkFailedOpen] = useState(null)
  const [linkFailed, setLinkFailed] = useState(null) // 'reset' | 'other'
  // Tracks whether onAuthStateChange has already delivered a session so the
  // mount-time getSession race doesn't clobber a valid user with null when
  // its 3s timeout arm fires.
  const authResolvedRef = useRef(false)
  // Cached access token, so every page doesn't independently pay
  // getSessionSafe()'s lock race (up to 2s when Supabase's navigator.locks
  // wedges). onAuthStateChange hands us a fresh session on sign-in and on
  // every token refresh, so this stays current for free.
  const tokenRef = useRef({ token: null, expiresAt: 0 })
  // De-dupes concurrent refreshes: two components mounting at once share one
  // getSessionSafe() call instead of racing two.
  const tokenInflightRef = useRef(null)
  // The user whose sign-in work (profile merge, class joins) has run or is
  // running, so the SIGNED_IN on every tab refocus doesn't repeat it.
  const syncedUserRef = useRef(null)

  function cacheSession(session) {
    if (session?.access_token) {
      tokenRef.current = {
        token: session.access_token,
        expiresAt: session.expires_at || Math.floor(Date.now() / 1000) + 3600,
      }
    } else {
      tokenRef.current = { token: null, expiresAt: 0 }
    }
  }

  // The single place the app reads an access token. Returns the cached one
  // while it's still good, otherwise falls back to getSessionSafe() once and
  // caches the result. Callers that used to do their own getSessionSafe() on
  // every page mount now hit memory instead of the auth lock.
  const getToken = useCallback(async () => {
    const { token, expiresAt } = tokenRef.current
    // 60s margin so a token doesn't expire in flight.
    if (token && expiresAt > Math.floor(Date.now() / 1000) + 60) return token

    if (!tokenInflightRef.current) {
      tokenInflightRef.current = getSessionSafe()
        .then((session) => {
          cacheSession(session)
          return session?.access_token || null
        })
        .catch(() => null)
        .finally(() => { tokenInflightRef.current = null })
    }
    return tokenInflightRef.current
  }, [])

  useEffect(() => {
    if (!supabase) {
      setLoading(false)
      return
    }

    // Let Supabase process OAuth params FIRST (code= for PKCE, access_token for implicit)
    // Do NOT strip URL params before getSession — Supabase needs them to exchange the code.
    //
    // If OAuth params are present, we *must* let supabase.auth.getSession() run so it can
    // exchange the code. Otherwise, use getSessionSafe which bypasses the lock on timeout —
    // this stops Tab B from hanging forever in loading=true when Tab A holds the lock.
    const hasOAuthParams = window.location.hash.includes('access_token')
      || window.location.search.includes('code=')
    const sessionLoader = hasOAuthParams
      ? supabase.auth.getSession().then(({ data }) => data?.session ?? null).catch(() => null)
      : getSessionSafe()
    Promise.race([
      sessionLoader,
      new Promise((r) => setTimeout(() => r(null), 3000)),
    ]).then((session) => {
      // If onAuthStateChange already resolved the session, don't overwrite it.
      // Otherwise the 3s-timeout arm can null a valid user mid-hydration.
      if (!authResolvedRef.current) {
        adoptUser(session?.user)
        setUser(session?.user ?? null)
      }
      if (session?.access_token) cacheSession(session)
      setLoading(false)
      cleanOAuthParams()
    })

    function cleanOAuthParams() {
      const hasParams = window.location.hash.includes('access_token')
        || window.location.search.includes('access_token')
        || window.location.search.includes('code=')
      if (hasParams) {
        window.history.replaceState(null, '', window.location.pathname)
      }
    }

    passwordRecoveryReady.then((ready) => { if (ready) setRecoveryOpen(true) })
    // A link that expired, was already used, or was opened in another browser
    // used to land on the home page signed out, with nothing said.
    authLinkFailed.then((failed) => {
      if (!failed) return
      setLinkFailed(failed)
      setLinkFailedOpen(true)
      window.history.replaceState(null, '', window.location.pathname)
    })

    // Auto-create profile row for new OAuth sign-ups so they don't appear "profileless"
    async function syncSignedInUser(session) {
      let synced = true
      const existing = await readProfileRow(session.user.id)
      // Signed out (or switched accounts) while we waited: this tab's local
      // profile is no longer this user's to upload.
      if (syncedUserRef.current !== session.user.id) return
      // Merge local sessionStorage profile into cloud on first sign-in
      // so students who filled out their profile before creating an
      // account don't lose their work.
      const localRaw = sessionStorage.getItem('civicProfile')
      let localProfile = null
      if (localRaw) {
        try { localProfile = JSON.parse(localRaw) } catch {}
      }
      if (existing === PROFILE_READ_FAILED) {
        // We don't know what's up there, so we write nothing. This branch
        // used to be indistinguishable from "no row yet" — loadProfile
        // returned null for a 4s timeout exactly as it did for a new
        // account — and the seed below would then overwrite a complete
        // profile with just a name and an email. A student signing in on a
        // fresh tab while Supabase was slow lost their profile for real,
        // and the app then asked them to build it again.
        console.warn('[auth] profile read inconclusive — skipping seed/merge')
        synced = false
      } else if (!existing && localProfile && localProfile.interests?.length) {
        // Local profile is richer than a bare seed — upload it
        const meta = session.user.user_metadata || {}
        synced = await saveProfile(session.user.id, {
          ...localProfile,
          name: meta.full_name || meta.name || localProfile.name || '',
          email: meta.email || session.user.email || localProfile.email || '',
        })
      } else if (!existing) {
        // No local profile — seed an empty one so they don't appear
        // "profileless". Insert-only, so even if the read above was wrong
        // this cannot clobber an existing profile.
        const meta = session.user.user_metadata || {}
        synced = await seedProfileIfAbsent(session.user.id, {
          name: meta.full_name || meta.name || '',
          email: meta.email || session.user.email || '',
        })
      } else if (existing && localProfile && localProfile.interests?.length && !existing.interests?.length) {
        // Cloud profile exists but is bare; local is richer — merge up
        const meta = session.user.user_metadata || {}
        synced = await saveProfile(session.user.id, {
          ...localProfile,
          name: existing.name || meta.full_name || localProfile.name || '',
          email: existing.email || meta.email || localProfile.email || '',
        })
      }

      // Migrate any classrooms the student joined anonymously so signing up
      // doesn't silently drop their class membership. Each peek-joined room
      // is re-joined via the authenticated endpoint; already-member responses
      // (409) are harmless.
      //
      // Reads through classroom.js, which owns the storage location. This
      // used to read sessionStorage directly after classroom.js had moved the
      // list to localStorage, so the migration found nothing and signed-up
      // students were never added to their class on the server. Entries that
      // fail for a transient reason stay stored and retry on the next sign-in.
      try {
        if (session.access_token) {
          const { joinClassroom, getJoinedClassrooms, setJoinedClassrooms } = await import('../lib/classroom')
          const joined = getJoinedClassrooms()
          if (Array.isArray(joined) && joined.length) {
            const remaining = []
            for (const entry of joined) {
              if (!entry?.code) continue
              try {
                await joinClassroom(session.access_token, entry.code)
              } catch (err) {
                // Already a member, or a dead/invalid code: nothing to retry.
                // Offline joins are queued by joinClassroom itself.
                const msg = String(err?.message || '')
                const permanent = /already|invalid|no longer|not found|6 characters|appear offline/i.test(msg)
                if (!permanent) remaining.push(entry)
              }
            }
            setJoinedClassrooms(remaining)
            if (remaining.length) synced = false
          }
        }
      } catch {}

      // Something didn't go through: let the next SIGNED_IN (a tab refocus
      // sends one) try again.
      if (!synced && syncedUserRef.current === session.user.id) syncedUserRef.current = null
    }

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      authResolvedRef.current = true
      adoptUser(session?.user)
      setUser(session?.user ?? null)
      cacheSession(session)
      // Once supabase has fired any event we trust its view — flip loading off
      // even if the mount-time race is still in flight.
      setLoading(false)
      cleanOAuthParams()

      // PostHog: link events to the signed-in user (pseudonymous Supabase UUID)
      // and clear that link on sign-out. identify is idempotent, so re-firing
      // on token refresh is harmless; signed_in is gated to the actual event.
      if (session?.user) {
        phIdentify(session.user.id)
        if (event === 'SIGNED_IN') {
          phCapture('signed_in', { method: session.user.app_metadata?.provider || 'email' })
        }
      } else if (event === 'SIGNED_OUT') {
        phReset()
      }

      // Tell other tabs so they reload and pick up the new session (or the
      // absence of one). SIGNED_IN and SIGNED_OUT are the auth changes other
      // tabs care about; TOKEN_REFRESHED happens on every tick and shouldn't
      // reload peer tabs.
      if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') {
        broadcastAuthChange(event)
      }

      if (event === 'PASSWORD_RECOVERY') setRecoveryOpen(true)
      if (event === 'SIGNED_OUT') {
        syncedUserRef.current = null
        // A sign-out this tab didn't start (the session ran out or was ended
        // elsewhere): the answers here still belong to that account, and the
        // next person to use the tab must not inherit them. handleSignOut has
        // already cleared everything for a sign-out from this tab.
        if (localOwner) clearLocalUserState()
        setRecoveryOpen((open) => (open === null ? null : false))
      }

      // supabase-js holds its auth lock until this callback returns, and every
      // database call needs that lock. Awaiting the sign-in work in here froze
      // the app for 4s on each refocus and could time out a good sign-in, so
      // it runs after the callback instead.
      if (event === 'SIGNED_IN' && session?.user && syncedUserRef.current !== session.user.id) {
        syncedUserRef.current = session.user.id
        setTimeout(() => syncSignedInUser(session), 0)
      }
    })

    return () => subscription.unsubscribe()
  }, [])

  // Cross-tab auth coordination. If another tab signs in or out, re-read
  // the session in-place so we pick up the fresh one (or clear a stale one)
  // without a full page reload — reloads interrupted navigation and caused
  // protected pages like /settings to briefly render their signed-out
  // fallback while the AuthProvider rehydrated.
  useEffect(() => {
    return onAuthBroadcast(async (msg) => {
      if (!msg?.event) return
      if (msg.event === 'SIGNED_OUT') {
        setUser(null)
        syncedUserRef.current = null
        clearLocalUserState()
        resetPushState()
        phReset()
        return
      }
      if (msg.event === 'SIGNED_IN') {
        // Small delay so the tab that fired the broadcast can finish
        // writing localStorage before we read it.
        await new Promise((r) => setTimeout(r, 150))
        const session = await getSessionSafe()
        adoptUser(session?.user)
        setUser(session?.user ?? null)
      }
    })
  }, [])

  // On native: listen for deep-link callback after Google OAuth
  useEffect(() => {
    if (!isNative || !supabase) return
    let handle
    App.addListener('appUrlOpen', async (event) => {
      const url = event?.url || ''
      if (!url.includes('auth-callback')) return
      try { await Browser.close() } catch (_) {}
      const fragment = url.split('#')[1] || url.split('?')[1] || ''
      const params = new URLSearchParams(fragment)
      const accessToken = params.get('access_token')
      const refreshToken = params.get('refresh_token')
      if (accessToken && refreshToken) {
        await withAuthTimeout(
          supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken }),
          { label: 'setSession' },
        )
        return
      }
      // Our sign-in setup (PKCE) sends back a one-time code, not tokens.
      const code = params.get('code')
      if (code) {
        const { data, error } = await withAuthTimeout(
          supabase.auth.exchangeCodeForSession(code),
          { label: 'Sign in' },
        )
        if (error) console.error('[auth] Could not finish sign-in from link:', error.message)
        else if (data?.redirectType === 'PASSWORD_RECOVERY') setRecoveryOpen(true)
      }
    }).then(h => { handle = h })
    return () => { handle?.remove() }
  }, [])

  async function signInWithGoogle() {
    if (!supabase) return { error: { message: 'Auth not configured' } }

    try {
      if (isNative) {
        const { data, error } = await withAuthTimeout(
          supabase.auth.signInWithOAuth({
            provider: 'google',
            options: {
              redirectTo: 'com.danieljacius.capitolkey://auth-callback',
              skipBrowserRedirect: true,
            },
          }),
          { label: 'Google sign-in' },
        )
        if (error) return { error }
        if (data?.url) await Browser.open({ url: data.url })
        return { error: null }
      }

      return await withAuthTimeout(
        supabase.auth.signInWithOAuth({
          provider: 'google',
          options: { redirectTo: window.location.origin },
        }),
        { label: 'Google sign-in' },
      )
    } catch (err) {
      console.error('[Google OAuth] Failed:', err)
      return { error: { message: err?.message || 'Google sign-in failed. Please try again.' } }
    }
  }

  async function signInWithApple() {
    if (!supabase) return { error: { message: 'Auth not configured' } }

    // On iOS, use native Sign in with Apple
    if (isIOS) {
      try {
        // Generate a nonce — Supabase requires it to verify Apple's identity token
        const nonce = generateNonce()
        const hashedNonce = await sha256(nonce)

        const result = await SignInWithApple.authorize({
          clientId: 'com.danieljacius.capitolkey',
          redirectURI: 'https://auth.capitolkey.org/auth/v1/callback',
          scopes: 'email name',
          nonce: hashedNonce,
        })
        const idToken = result?.response?.identityToken
        if (!idToken) {
          console.error('[Apple Sign In] No identity token in response:', JSON.stringify(result))
          return { error: { message: 'No identity token from Apple. Please try again.' } }
        }

        const { data, error } = await withAuthTimeout(
          supabase.auth.signInWithIdToken({
            provider: 'apple',
            token: idToken,
            nonce: nonce,
          }),
          { label: 'Apple sign-in' },
        )
        if (error) {
          console.error('[Apple Sign In] Supabase token exchange failed:', error.message, error)
        }
        return { error: error || null }
      } catch (err) {
        if (err?.message?.includes('1001') || err?.code === '1001') {
          return { error: null } // User cancelled
        }
        console.error('[Apple Sign In] Plugin error:', err?.message, err)
        return { error: { message: err?.message || 'Apple sign-in failed. Please try again.' } }
      }
    }

    // On Android native, use OAuth browser flow
    if (isNative) {
      const { data, error } = await withAuthTimeout(
        supabase.auth.signInWithOAuth({
          provider: 'apple',
          options: {
            redirectTo: 'com.danieljacius.capitolkey://auth-callback',
            skipBrowserRedirect: true,
          },
        }),
        { label: 'Apple sign-in' },
      )
      if (error) return { error }
      if (data?.url) await Browser.open({ url: data.url })
      return { error: null }
    }

    // Web
    return withAuthTimeout(
      supabase.auth.signInWithOAuth({
        provider: 'apple',
        options: { redirectTo: window.location.origin },
      }),
      { label: 'Apple sign-in' },
    )
  }

  async function signInWithEmail(email, password) {
    if (!supabase) return { error: { message: 'Auth not configured' } }
    const result = await withAuthTimeout(
      supabase.auth.signInWithPassword({ email, password }),
      { label: 'Sign in' },
    )
    if (result.error?.message === 'Email not confirmed') {
      // Resend confirmation and give user a better message
      await withAuthTimeout(
        supabase.auth.resend({ type: 'signup', email }),
        { label: 'Resend confirmation' },
      )
      return { error: { message: 'Please check your email for a confirmation link. We just resent it.' } }
    }
    return result
  }

  async function signUpWithEmail(email, password) {
    if (!supabase) return { error: { message: 'Auth not configured' } }
    const redirectTo = isNative
      ? 'com.danieljacius.capitolkey://auth-callback'
      : window.location.origin
    const result = await withAuthTimeout(
      supabase.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: redirectTo },
      }),
      { label: 'Sign up' },
    )
    // If identities array is empty, email is already registered
    if (result.data?.user?.identities?.length === 0) {
      return { error: { message: 'An account with this email already exists. Try signing in instead.' } }
    }
    return result
  }

  async function resetPassword(email) {
    if (!supabase) return { error: { message: 'Auth not configured' } }
    const redirectTo = isNative
      ? 'com.danieljacius.capitolkey://auth-callback'
      : window.location.origin
    return withAuthTimeout(
      supabase.auth.resetPasswordForEmail(email, { redirectTo }),
      { label: 'Password reset' },
    )
  }

  // For someone who arrived from a reset link, which signs them in.
  async function updatePassword(password) {
    if (!supabase) return { error: { message: 'Auth not configured' } }
    return withAuthTimeout(
      supabase.auth.updateUser({ password }),
      // Reset links work once: wiping the session would mean a new email.
      { label: 'Password change', wipeOnTimeout: false },
    )
  }

  async function handleSignOut() {
    if (!supabase) return

    // Update the UI FIRST so sign-out feels instant. Everything below — push
    // teardown, supabase signOut, storage wipe — runs in the background with
    // its own timeouts. Previously we awaited all of that before flipping
    // setUser(null), which left the UI in a signed-in state for up to 4s
    // while the Supabase auth lock drained.
    setUser(null)
    // Drop the cached access token immediately — a stale one here would let a
    // page fire an authenticated request after the user signed out.
    cacheSession(null)
    syncedUserRef.current = null
    clearLocalUserState()
    const deviceToken = resetPushState()
    // Tell peer tabs immediately so they also drop state without waiting on
    // the local teardown to finish.
    broadcastAuthChange('SIGNED_OUT')

    // Revoke the FCM/APNs subscription on the backend BEFORE the JWT is
    // invalidated. The in-memory reset above is not enough — the server row
    // survives and the old device keeps receiving pushes for the logged-out
    // user.
    //
    // Both getSession() and signOut() can hang on an orphaned Supabase
    // LocalLock (see getSessionSafe in src/lib/supabase.js). Every await is
    // bounded by a timeout, and we fall through to manually purging
    // sb-*-auth-token storage so persisted state matches the in-memory
    // setUser(null) above even if supabase-js never resolves.
    ;(async () => {
      try {
        const session = await getSessionSafe()
        const accessToken = session?.access_token
        if (accessToken) {
          await Promise.race([
            teardownPushNotifications(accessToken, deviceToken),
            new Promise((r) => setTimeout(r, 2000)),
          ])
        }
      } catch {
        // non-fatal
      }

      try {
        // signOut() reports a network or server error by returning it, and
        // keeps the stored session when it does.
        const { error } = await Promise.race([
          supabase.auth.signOut({ scope: 'local' }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('signOut timeout')), 2000)),
        ])
        if (error) throw error
      } catch {
        // Supabase sends no SIGNED_OUT event here, so finish the job by hand.
        wipeAuthStorage()
        cacheSession(null)
        setUser(null)
        phReset()
      }
    })()
  }

  return (
    <AuthContext.Provider value={{
      user,
      loading,
      signInWithGoogle,
      signInWithApple,
      signInWithEmail,
      signUpWithEmail,
      resetPassword,
      updatePassword,
      signOut: handleSignOut,
      getToken,
    }}>
      <Fragment key={accountSwitches}>{children}</Fragment>
      {linkFailedOpen !== null && !user && (
        <AuthModal
          isOpen={linkFailedOpen}
          onClose={() => setLinkFailedOpen(false)}
          initialMode={linkFailed === 'reset' ? 'forgot' : 'signin'}
          notice={linkFailed === 'reset'
            ? 'That reset link has expired or was already used. Enter your email and we\'ll send a new one.'
            : 'That link didn\'t work. If it was a password reset link, it may have expired or been opened in a different browser: use "Forgot password?" for a new one.'}
        />
      )}
      {recoveryOpen !== null && (
        <AuthModal isOpen={recoveryOpen} onClose={() => setRecoveryOpen(false)} initialMode="newpassword" />
      )}
    </AuthContext.Provider>
  )
}
