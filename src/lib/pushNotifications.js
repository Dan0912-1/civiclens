import { getApiBase } from './api'

let registered = false
let _navigate = null
// Captured when the device registers with FCM/APNs so signOut can revoke the
// subscription server-side without the caller having to shuttle the token
// around. Cleared in teardownPushNotifications / resetPushState.
let currentDeviceToken = null
// How the last registration attempt on this device ended (null: none yet), so
// Saved Bills can say when the one made at app start did not work.
let lastOutcome = null

export function lastRegistrationOutcome() {
  return lastOutcome
}

// Allow the app to inject a React Router navigate function
export function setPushNavigate(navigateFn) {
  _navigate = navigateFn
}

// Check if we're on a native platform with push support
export async function canRequestPush() {
  try {
    const { Capacitor } = await import('@capacitor/core')
    if (!Capacitor.isNativePlatform()) return false
    const { PushNotifications } = await import('@capacitor/push-notifications')
    const perm = await PushNotifications.checkPermissions()
    // Show soft prompt only if permission hasn't been decided yet
    return perm.receive === 'prompt'
  } catch {
    return false
  }
}

// This device's notification permission for the app: 'granted', 'denied',
// 'prompt' (never asked), or 'unavailable' outside the native app.
export async function pushPermissionState() {
  try {
    const { Capacitor } = await import('@capacitor/core')
    if (!Capacitor.isNativePlatform()) return 'unavailable'
    const { PushNotifications } = await import('@capacitor/push-notifications')
    return (await PushNotifications.checkPermissions()).receive
  } catch {
    return 'unavailable'
  }
}

// Launch-time init that NEVER triggers the iOS permission dialog: only
// (re-)registers the device when permission was already granted. First-time
// permission goes through the PushPrompt soft primer (components/PushPrompt),
// which calls initPushNotifications on accept — that's our one shot at the
// system dialog, and it shouldn't fire contextless at login.
export async function initPushIfGranted(userId, token) {
  try {
    const { Capacitor } = await import('@capacitor/core')
    if (!Capacitor.isNativePlatform()) return
    const { PushNotifications } = await import('@capacitor/push-notifications')
    const perm = await PushNotifications.checkPermissions()
    if (perm.receive !== 'granted') return
    await initPushNotifications(userId, token)
  } catch {
    // plugin missing or web context — nothing to do
  }
}

// How long to wait for the device and our server to confirm a registration.
const REGISTER_TIMEOUT_MS = 15000

// Asks for permission if needed and registers this device. Resolves to:
//   'registered'  - the device is registered with our server
//   'blocked'     - notifications are not allowed for the app on this device
//   'failed'      - allowed, but the device or our server didn't register it
//   'unavailable' - not the native app
export async function initPushNotifications(userId, token) {
  try {
    lastOutcome = await registerDevice(token)
  } catch (err) {
    lastOutcome = 'failed'
    throw err
  }
  return lastOutcome
}

async function registerDevice(token) {
  let Capacitor, PushNotifications
  try {
    ;({ Capacitor } = await import('@capacitor/core'))
    ;({ PushNotifications } = await import('@capacitor/push-notifications'))
  } catch {
    return 'unavailable' // plugin not installed or not in native context
  }

  if (!Capacitor.isNativePlatform()) return 'unavailable'

  // Check if already granted (user accepted soft prompt previously)
  const check = await PushNotifications.checkPermissions()
  if (check.receive === 'denied') return 'blocked'

  // Only after the check: permission can be revoked in Settings while the
  // app stays open.
  if (registered) return 'registered'

  const permResult = await PushNotifications.requestPermissions()
  if (permResult.receive !== 'granted') return 'blocked'

  let settle
  const outcome = new Promise(resolve => { settle = resolve })
  const timer = setTimeout(() => settle('failed'), REGISTER_TIMEOUT_MS)

  // Add listeners BEFORE register() to avoid race condition where
  // the native platform fires the registration event synchronously
  PushNotifications.addListener('registration', async ({ value: deviceToken }) => {
    currentDeviceToken = deviceToken
    const platform = Capacitor.getPlatform() // 'ios' or 'android'
    try {
      const resp = await fetch(`${getApiBase()}/api/push/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ token: deviceToken, platform }),
      })
      settle(resp.ok ? 'registered' : 'failed')
    } catch {
      settle('failed')
    }
  })

  PushNotifications.addListener('registrationError', () => settle('failed'))

  PushNotifications.addListener('pushNotificationActionPerformed', (notification) => {
    // Navigate using React Router to preserve SPA state
    const url = notification.notification?.data?.url
    const target = url || '/bookmarks'
    // Validate: only allow known internal paths to prevent open redirect.
    // `/classroom` covers both listing (/classroom) and detail (/classroom/:id)
    // and assignment-in-bill paths use /bill/… already.
    const SAFE_PREFIXES = ['/bill/', '/bookmarks', '/results', '/search', '/classroom']
    const [pathOnly] = target.split('?')
    const isSafe = SAFE_PREFIXES.some(p => pathOnly.startsWith(p)) || pathOnly === '/'
    if (!isSafe) return // reject suspicious deep links
    // Assignment pushes point at /bill/:congress/:type/:number?assignment=…&classroom=…
    // BillDetail reads those query params as a fallback when location.state
    // is absent (deep-link from a push, not an in-app navigation).
    if (_navigate) {
      _navigate(target)
    } else {
      window.location.href = target
    }
  })

  try {
    await PushNotifications.register()
  } catch {
    settle('failed')
  }

  const result = await outcome
  clearTimeout(timer)
  if (result === 'registered') {
    registered = true
  } else {
    // Leave nothing behind, so a later try starts clean.
    await PushNotifications.removeAllListeners().catch(() => {})
  }
  return result
}

export async function teardownPushNotifications(token, deviceToken) {
  // Fall back to the token captured at registration time so callers (sign-out)
  // don't need to plumb it through themselves.
  const effectiveDeviceToken = deviceToken || currentDeviceToken
  try {
    const { PushNotifications } = await import('@capacitor/push-notifications')
    await PushNotifications.removeAllListeners()
    if (effectiveDeviceToken && token) {
      await fetch(`${getApiBase()}/api/push/register`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ token: effectiveDeviceToken }),
      })
    }
  } catch {
    // non-fatal
  }
  registered = false
  currentDeviceToken = null
  lastOutcome = null
}

// Reset listener state on sign-out (even without device token). Returns the
// device token it forgets, which teardownPushNotifications needs to remove
// this device from the signed-out user's account.
export function resetPushState() {
  const deviceToken = currentDeviceToken
  registered = false
  currentDeviceToken = null
  lastOutcome = null
  return deviceToken
}
