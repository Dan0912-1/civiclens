import styles from './Icon.module.css'

// One icon set for the whole app: inline SVG on a 24px grid, drawn with a
// single 1.5 stroke (set once in Icon.module.css, never per icon), round caps
// and joins, no fills. Icons label an action or a topic; they are not
// decoration. No dependency: each glyph is a few hand-drawn paths.
//
// Usage:
//   <Icon name="search" />                       decorative (aria-hidden)
//   <Icon name="alert" label="Warning" />        meaningful (role="img")
//   <Icon name="check" size={16} />
//
// Topic icons are keyed by the topic ids the app already uses
// (education, environment, economy, ...), so TOPIC lists can say
// <Icon name={topic.id} />.

// Scales of justice: the civil-rights topic, and the legal-notice icon on
// Terms (named `scales` there).
const SCALES = (
  <>
    <path d="M12 4v16M8 20h8M5 7h14M12 4.5 12 7" />
    <path d="M5 7l-2.5 6a2.5 2.5 0 0 0 5 0zM19 7l-2.5 6a2.5 2.5 0 0 0 5 0z" />
  </>
)

const PATHS = {
  // ── Topics ────────────────────────────────────────────────────────────
  education: (
    <>
      <path d="M3 5.5c3-1 6-1 9 1v13c-3-2-6-2-9-1z" />
      <path d="M21 5.5c-3-1-6-1-9 1v13c3-2 6-2 9-1z" />
    </>
  ),
  environment: (
    <>
      <path d="M5 19c0-8 5-14 15-14 0 10-6 15-14 15" />
      <path d="M5 19c3-4 6-7 10-9" />
    </>
  ),
  economy: (
    <>
      <rect x="3" y="7" width="18" height="13" />
      <path d="M8.5 7V4h7v3M3 12.5h18" />
    </>
  ),
  healthcare: (
    <>
      <path d="M9.5 3.5h5v6h6v5h-6v6h-5v-6h-6v-5h6z" />
    </>
  ),
  technology: (
    <>
      <rect x="4" y="5" width="16" height="11" />
      <path d="M2 19.5h20" />
    </>
  ),
  housing: (
    <>
      <path d="M3.5 11 12 4l8.5 7" />
      <path d="M5.5 9.5V20h13V9.5M10 20v-6h4v6" />
    </>
  ),
  immigration: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9c-2.5-2.6-3.7-5.6-3.7-9S9.5 5.6 12 3z" />
    </>
  ),
  civil_rights: SCALES,
  community: (
    <>
      <circle cx="9" cy="8" r="3.25" />
      <path d="M3 20c0-3.5 2.7-6 6-6s6 2.5 6 6" />
      <path d="M15.5 4.9a3.25 3.25 0 0 1 0 6.2M17.5 14.3c2.1.7 3.5 2.8 3.5 5.7" />
    </>
  ),

  // ── Actions and status ────────────────────────────────────────────────
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </>
  ),
  check: <path d="m4.5 12.5 5 5 10-11" />,
  pause: <path d="M9 5.5v13M15 5.5v13" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
  scales: SCALES,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  alert: (
    <>
      <path d="M12 3.5 2.5 20h19z" />
      <path d="M12 10v4.5M12 17.25v.25" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.75V8" />
    </>
  ),
  pin: (
    <>
      <path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" />
      <circle cx="12" cy="9.5" r="2.5" />
    </>
  ),
  bookmark: <path d="M6 3.5h12V21l-6-4.5L6 21z" />,
  // Same outline as bookmark, filled: the saved state.
  bookmarkFilled: <path className={styles.filled} d="M6 3.5h12V21l-6-4.5L6 21z" />,
  share: (
    <>
      <path d="M12 15V3.5M7.5 8 12 3.5 16.5 8" />
      <path d="M5 12v8.5h14V12" />
    </>
  ),
  external: (
    <>
      <path d="M13.5 4h6.5v6.5M20 4l-9 9" />
      <path d="M18 14v6H4V6h6" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" />
      <path d="M16 8V4H4v12h4" />
    </>
  ),
  arrowRight: <path d="M4 12h16M14 6l6 6-6 6" />,
  arrowLeft: <path d="M20 12H4M10 6l-6 6 6 6" />,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  chevronUp: <path d="m6 15 6-6 6 6" />,
  question: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17.25v.25" />
    </>
  ),
  document: (
    <>
      <path d="M6 3.5h8l4 4v13H6z" />
      <path d="M13.5 3.5v4.5H18M9 12h6M9 15.5h6" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
      <path d="M20 4v7h-7" />
    </>
  ),
  // Filters: three rules with sliders, for the phone filter panel.
  filter: (
    <>
      <path d="M4 7h3.25M10.75 7H20M4 12h9.25M16.75 12H20M4 17h2.25M9.75 17H20" />
      <circle cx="9" cy="7" r="1.75" />
      <circle cx="15" cy="12" r="1.75" />
      <circle cx="8" cy="17" r="1.75" />
    </>
  ),
}

export const ICON_NAMES = Object.keys(PATHS)

export default function Icon({ name, size = 20, label, className = '', ...rest }) {
  const glyph = PATHS[name]
  if (!glyph) {
    if (import.meta.env?.DEV) console.warn(`[Icon] unknown icon "${name}"`)
    return null
  }
  const a11y = label
    ? { role: 'img', 'aria-label': label }
    : { 'aria-hidden': true, focusable: 'false' }
  return (
    <svg
      className={`${styles.icon} ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      {...a11y}
      {...rest}
    >
      {glyph}
    </svg>
  )
}
