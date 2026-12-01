// Centralized haptics.
//
// Haptics should mean something, so there are only a few kinds, each tied to
// a user action:
//   haptic.light()     impact Light: a short (~150ms) gesture threshold,
//                      e.g. the pull-down at the top of the page
//   haptic.medium()    impact Medium: a ~300ms commit, e.g. swipe-to-save
//   haptic.selection() a value changed in a segmented control, chip or tab
//   haptic.success()   an outcome landed: bookmark saved, link copied,
//                      profile saved
//   haptic.error()     an outcome failed: Ask failed, network error
//   haptic.warning()   genuine warnings only (no call sites today)
// Expand/collapse and taps that only open a panel get no haptic.
//
// Every call checks the Settings toggle (hapticsEnabled) first, so turning it
// off silences all of them.
//
// Capacitor's web Haptics shim calls navigator.vibrate, which Safari (both iOS
// and macOS) does not implement, so it throws "Browser does not support the
// vibrate API". The web has no haptics to give, so we gate every call on the
// native platform and the web shim is never invoked: on web every call is a
// no-op. We never call navigator.vibrate ourselves either.
//
// isNativePlatform() is resolved once and memoized: it never changes within a
// session, and the dynamic import keeps @capacitor/core out of the entry chunk.
let nativePromise

function isNative() {
  if (!nativePromise) {
    nativePromise = import('@capacitor/core')
      .then(({ Capacitor }) => Capacitor.isNativePlatform())
      .catch(() => false)
  }
  return nativePromise
}

// The Settings toggle. Stored per device in localStorage; on unless the user
// has turned it off. Storage can throw (private mode, blocked site data), in
// which case we fall back to the default.
const STORAGE_KEY = 'ck_haptics'

export function hapticsEnabled() {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off'
  } catch {
    return true
  }
}

export function setHapticsEnabled(on) {
  try {
    if (on) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, 'off')
  } catch {
    // storage unavailable: the choice lasts only for this page load's reads
  }
}

// Runs fn with the Haptics plugin, only on native and only when enabled.
// Fire-and-forget: never throws, never blocks the caller.
async function play(fn) {
  if (!hapticsEnabled()) return
  try {
    if (!(await isNative())) return
    const mod = await import('@capacitor/haptics')
    await fn(mod)
  } catch {
    // haptics unavailable (missing plugin, old native shell): non-fatal
  }
}

// The selection generator is a single native object, so overlapping
// start/changed/end sequences (two quick taps) would cancel each other.
// Chain them instead.
let selectionChain = Promise.resolve()

export const haptic = {
  light: () => play(({ Haptics, ImpactStyle }) => Haptics.impact({ style: ImpactStyle.Light })),
  medium: () => play(({ Haptics, ImpactStyle }) => Haptics.impact({ style: ImpactStyle.Medium })),
  selection() {
    selectionChain = selectionChain.then(() => play(async ({ Haptics }) => {
      await Haptics.selectionStart()
      await Haptics.selectionChanged()
      await Haptics.selectionEnd()
    }))
    return selectionChain
  },
  success: () => play(({ Haptics, NotificationType }) => Haptics.notification({ type: NotificationType.Success })),
  warning: () => play(({ Haptics, NotificationType }) => Haptics.notification({ type: NotificationType.Warning })),
  error: () => play(({ Haptics, NotificationType }) => Haptics.notification({ type: NotificationType.Error })),
}

export { isNative as isNativePlatform }
