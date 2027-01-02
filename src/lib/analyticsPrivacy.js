// What Google Analytics (src/lib/analytics.js) and PostHog (src/lib/posthog.js)
// must check before they start or send anything.

// Set by the age gate on the profile page (COPPA_LOCK_KEY in
// src/pages/Profile.jsx) when someone says they are under 13.
const AGE_LOCK_KEY = 'ck_coppa_restricted'

export function isAgeLocked() {
  try {
    return Date.now() < JSON.parse(localStorage.getItem(AGE_LOCK_KEY)).until
  } catch {
    return false
  }
}

export function analyticsOptedOut() {
  return navigator.globalPrivacyControl === true
    || navigator.doNotTrack === '1'
    || isAgeLocked()
}

// A class join code lets anyone holding it into the class, so it stays out of
// analytics. Covers plain and percent-encoded paths.
const JOIN_CODE = /(classroom(?:\/|%2F)(?:join|view)(?:\/|%2F))(?!CODE\b)[a-z0-9]+/gi

export function hasJoinCode(text) {
  return String(text).search(JOIN_CODE) !== -1
}

// Replaces join codes in every string and key of a value, however deeply an
// analytics library nests its addresses.
export function redactJoinCodes(value) {
  if (typeof value === 'string') return value.replace(JOIN_CODE, '$1CODE')
  if (Array.isArray(value)) return value.map(redactJoinCodes)
  if (Object.prototype.toString.call(value) !== '[object Object]') return value
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [redactJoinCodes(k), redactJoinCodes(v)]),
  )
}
