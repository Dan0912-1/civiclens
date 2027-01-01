// Output checks for POST /api/share-post. Pure, so they can be unit-tested.

// Anything a reader could tap: a scheme URL, a www. address, or a bare domain
// (with an optional mailbox in front and path behind). The ending list is
// closed so "U.S." and "e.g." are left alone.
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()"]*[^\s<>()".,;:!?'”’]|(?:\b[\w.+-]+@)?\b(?:[a-z0-9-]+\.)+(?:com|org|net|gov|edu|us|io|co|info|ly|app|gg|link|vote|xyz)\b(?:\/(?:[^\s<>()"]*[^\s<>()".,;:!?'”’])?)?/gi

export function stripUrls(text) {
  return String(text || '')
    .replace(URL_RE, '')
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/[^\S\n]{2,}/g, ' ')
    .replace(/[^\S\n]+(?=[.,;:!?](?:\s|$))/g, '')
    .replace(/[^\S\n]+$/gm, '')
    .trim()
}

// Model drafts → what the student is shown. A draft with no words or figures
// left once its links are gone is dropped.
export function cleanShareDrafts(drafts) {
  return (Array.isArray(drafts) ? drafts : [])
    .filter(d => d && typeof d.text === 'string')
    .map(d => ({ angle: d.angle || 'draft', text: stripUrls(d.text) }))
    .filter(d => /[\p{L}\p{N}]/u.test(d.text))
}
