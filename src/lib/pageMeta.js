// Per-page <title> and meta description for client-rendered pages.
//
// App.jsx sets a title per route on every navigation. Pages whose title
// depends on data (a bill's number and name) set their own here, and App.jsx
// skips those routes so it doesn't overwrite them: a parent's effects run
// after its children's, so App would otherwise win and every bill page would
// read "CapitolKey".

/** "HR 2347", "SB 89", "S 12". Bill types arrive lowercase from most APIs. */
export function formatBillNumber(type, number) {
  const t = String(type ?? '').replace(/\./g, '').trim().toUpperCase()
  const n = String(number ?? '').trim()
  return [t, n].filter(Boolean).join(' ')
}

export function clampText(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (s.length <= max) return s
  const cut = s.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}…`
}

/**
 * "HR 2347: Bipartisan American Affordability and Jobs Act of 2026 | CapitolKey"
 * State bills carry the state: "CT SB 89: An Act Concerning ... | CapitolKey".
 */
export function billPageTitle({ type, number, title, state } = {}) {
  const label = [state && String(state).toUpperCase() !== 'US' ? String(state).toUpperCase() : '', formatBillNumber(type, number)]
    .filter(Boolean).join(' ')
  const name = clampText(title, 80)
  return `${name ? `${label}: ${name}` : label} | CapitolKey`
}

/** A plain description that is the same for every reader (no profile data). */
export function billPageDescription({ type, number, title, state, congress, latestAction } = {}) {
  const label = formatBillNumber(type, number)
  const where = state && String(state).toUpperCase() !== 'US'
    ? `${String(state).toUpperCase()} ${label}`
    : `${label}${congress && String(congress) !== '0' ? ` (${congress}th Congress)` : ''}`
  const lead = title ? `${where}, ${clampText(title, 90)}` : where
  const status = latestAction ? ` Latest action: ${clampText(latestAction, 60)}.` : ''
  return clampText(`${lead}, explained in plain language: what it does and how it could affect you.${status}`, 160)
}

/**
 * Sets the meta description and returns a function that restores the
 * previous one (for an effect cleanup).
 */
export function setMetaDescription(content) {
  return setHeadMeta(globalThis.document, 'name', 'description', content)
}

// The share-preview tags index.html ships with the homepage's text. A page
// that sets its own <title> sets these too, or a bill page shared from the
// browser previews as "CapitolKey: Legislation That Affects You" (QA). The
// bot prerender (api/billRenderer.js) writes the same tags server-side.
const SOCIAL_TITLE_TAGS = [['property', 'og:title'], ['name', 'twitter:title']]
const DESCRIPTION_TAGS = [['name', 'description'], ['property', 'og:description'], ['name', 'twitter:description']]

function setHeadMeta(doc, attr, key, content) {
  let el = doc.head.querySelector(`meta[${attr}="${key}"]`)
  let created = false
  if (!el) {
    el = doc.createElement('meta')
    el.setAttribute(attr, key)
    doc.head.appendChild(el)
    created = true
  }
  const prev = el.getAttribute('content')
  el.setAttribute('content', content)
  return () => {
    if (created) el.remove()
    else el.setAttribute('content', prev ?? '')
  }
}

/** og:title / twitter:title drop the " | CapitolKey" suffix, as the prerender does. */
export function socialTitle(pageTitle) {
  return String(pageTitle ?? '').replace(/\s*\|\s*CapitolKey\s*$/, '').trim() || 'CapitolKey'
}

/**
 * Sets <title>, the meta description, and the matching Open Graph and
 * Twitter tags together. Returns a function that puts every one back (for
 * an effect cleanup). Leave `description` out to change only the titles.
 */
export function setPageMeta({ title, description } = {}, doc = globalThis.document) {
  if (!doc?.head) return () => {}
  const restores = []
  if (title) {
    const prevTitle = doc.title
    doc.title = title
    restores.push(() => { doc.title = prevTitle })
    for (const [attr, key] of SOCIAL_TITLE_TAGS) restores.push(setHeadMeta(doc, attr, key, socialTitle(title)))
  }
  if (description) {
    for (const [attr, key] of DESCRIPTION_TAGS) restores.push(setHeadMeta(doc, attr, key, description))
  }
  return () => { for (const restore of restores.reverse()) restore() }
}
