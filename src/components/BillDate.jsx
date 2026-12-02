// Dates arrive as ISO days ("2026-11-27"). Shown as "Nov 27, 2026", read in
// UTC so the day never shifts; the value itself is never changed (it stays in
// dateTime). Anything that isn't an ISO day is shown exactly as given.
// Shared by the bill page and the bill cards (Home, topic pages, Search).
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const DAY_FORMAT = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
})

export default function BillDate({ value, className }) {
  const raw = String(value ?? '')
  const day = raw.slice(0, 10)
  if (!ISO_DAY.test(day)) return raw || null
  const [y, m, d] = day.split('-').map(Number)
  return <time className={className} dateTime={day}>{DAY_FORMAT.format(new Date(Date.UTC(y, m - 1, d)))}</time>
}
