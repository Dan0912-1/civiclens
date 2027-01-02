// Sentry initialization, preloaded via `node --import ./instrument.js` so that
// Sentry's OpenTelemetry hooks wrap Express *before* api/server.js imports it.
// Required for request-level auto-instrumentation per Sentry's ESM docs:
// https://docs.sentry.io/platforms/javascript/guides/express/install/esm/
//
// Safe no-op when SENTRY_DSN is unset, so local dev and CI don't need the var.
import * as Sentry from '@sentry/node'

const withoutQuery = (url) => (typeof url === 'string' ? url.replace(/[?#].*$/s, '') : url)

// Span and breadcrumb fields that repeat request data. Besides what visitors
// send us, http.query holds our own Congress.gov key on outgoing calls.
const PRIVATE_FIELD = /^http\.(request|response)\.header\.|^(http|url)\.(query|fragment)$|^http\.(client_ip|user_agent)$|^net\.peer\.ip$|^(client|network\.peer)\.address$/
const URL_FIELD = /^(url|url\.full|http\.url|http\.target)$/

function scrubFields(data) {
  if (!data) return
  for (const key of Object.keys(data)) {
    if (PRIVATE_FIELD.test(key)) delete data[key]
    else if (URL_FIELD.test(key)) data[key] = withoutQuery(data[key])
  }
}

// Keeps only the method and path of the request. sendDefaultPii: false does
// not do this: the SDK still attaches the body, headers, cookies and query
// string to every error and sampled request.
// Checked by scripts/test-sentry-scrub.mjs.
export function scrubEvent(event) {
  if (event.request) {
    event.request = { method: event.request.method, url: withoutQuery(event.request.url) }
  }
  if (event.user) delete event.user.ip_address
  scrubFields(event.contexts?.trace?.data)
  for (const span of event.spans || []) scrubFields(span.data)
  for (const crumb of event.breadcrumbs || []) scrubFields(crumb.data)
  return event
}

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || 'development',
    tracesSampleRate: 0.1,
    // No PII: student profiles and bill text should never land in Sentry.
    sendDefaultPii: false,
    // Never read request bodies in the first place.
    integrations: [Sentry.httpIntegration({ maxIncomingRequestBodySize: 'none' })],
    beforeSend: scrubEvent,
    beforeSendTransaction: scrubEvent,
  })
}
