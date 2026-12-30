// Loaded on its own by the bill pages' HTML (scripts/prerender.mjs), ahead of
// the app. Keep it tiny.
import { startBillRequest } from './lib/billRequest'

startBillRequest(window.location)
