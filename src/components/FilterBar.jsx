import { useEffect, useState } from 'react'
import { Button, Chip, Dialog, Icon, SegmentedControl } from './ui'
import useMediaQuery from '../lib/useMediaQuery'
import { formatCount } from '../lib/formatCount'
import styles from './FilterBar.module.css'

// The one filter bar for bill lists: Search and the topic pages. The pages
// own the values (they live in the URL); this only draws the controls.
//
//   level   { label, value, options, onChange }: Congress or a state
//   state   { label, value, options: [{ code, name }], placeholder,
//             placeholderDisabled, onChange } | null: shown in state mode
//   note    optional node under the level row (Search's New Hampshire note)
//   topic   { value, options: [{ value, label }], onChange } | undefined
//   sort    { value, options: [{ value, label }], onChange }
//   chamber { value, onChange } | undefined: All / House / Senate
//   stage   { value, options: [{ value, label }], onChange }
//   showFilters  false hides topic, sort, chamber and stage (a state still
//                has to be picked)
//
// Phones (600px and under, where ui/Dialog docks a sheet to the bottom): the level switch stays in the page; topic, sort,
// chamber and stage move into a "Filters" button (with a count of the
// active ones) that opens a sheet. The sheet edits a draft: Apply hands the
// whole draft to `onApply` in one go, Clear resets the draft to `defaults`.
//
//   defaults  { topic, sort, chamber, stage }: the "no filter" values
//   onApply   (draft) => void
//   countFor  optional (draft, signal) => Promise<{ value, noun } | null>:
//             how many bills (or results) the draft would show, for the line
//             above Apply
export default function FilterBar({
  level, state, note, topic, sort, chamber, stage, showFilters = true,
  defaults, onApply, countFor, className = '',
}) {
  const phone = useMediaQuery('(max-width: 600px)')
  const collapse = phone && Boolean(onApply && defaults)
  const current = {
    topic: topic?.value ?? '',
    sort: sort.value,
    chamber: chamber?.value ?? 'All',
    stage: stage.value,
  }
  const active = defaults ? countActive(current, defaults, { topic, chamber }) : 0

  return (
    <div className={`${styles.bar} ${className}`}>
      <div className={styles.levelRow}>
        <SegmentedControl
          label={level.label}
          value={level.value}
          onChange={level.onChange}
          options={level.options}
          className={`${styles.level} ${collapse ? styles.levelBeside : ''}`}
        />
        {collapse && showFilters && (
          <FiltersButtonAndSheet
            current={current}
            active={active}
            defaults={defaults}
            topic={topic}
            sort={sort}
            chamber={chamber}
            stage={stage}
            onApply={onApply}
            countFor={countFor}
          />
        )}
        {state && (
          <select
            className={`${styles.select} ${styles.stateSelect}`}
            aria-label={state.label}
            value={state.value}
            onChange={(e) => state.onChange(e.target.value)}
          >
            <option value="" disabled={state.placeholderDisabled}>{state.placeholder}</option>
            {state.options.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
          </select>
        )}
      </div>
      {note}

      {!collapse && showFilters && (
        <>
          <div className={styles.controlRow}>
            {topic && (
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Topic</span>
                <TopicSelect topic={topic} value={topic.value} onChange={topic.onChange} />
              </label>
            )}
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Sort by</span>
              <SortSelect sort={sort} value={sort.value} onChange={sort.onChange} />
            </label>
            {chamber && (
              <div className={styles.chips} role="group" aria-label="Chamber">
                <ChamberChips value={chamber.value} onChange={chamber.onChange} />
              </div>
            )}
          </div>

          <div className={styles.chips} role="group" aria-label="Stage">
            <StageChips stage={stage} value={stage.value} onChange={stage.onChange} />
          </div>
        </>
      )}
    </div>
  )
}

function countActive(values, defaults, { topic, chamber }) {
  let n = 0
  if (topic && values.topic !== defaults.topic) n++
  if (values.sort !== defaults.sort) n++
  if (chamber && values.chamber !== defaults.chamber) n++
  if (values.stage !== defaults.stage) n++
  return n
}

function TopicSelect({ topic, value, onChange, className = '' }) {
  return (
    <select className={`${styles.select} ${className}`} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">All topics</option>
      {topic.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )
}

function SortSelect({ sort, value, onChange, className = '' }) {
  return (
    <select className={`${styles.select} ${className}`} value={value} onChange={(e) => onChange(e.target.value)}>
      {sort.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )
}

function ChamberChips({ value, onChange, chipClassName }) {
  return ['All', 'House', 'Senate'].map((c) => (
    <Chip key={c} className={chipClassName} selected={value === c} onClick={() => onChange(c)}>
      {c === 'All' ? 'Both chambers' : c}
    </Chip>
  ))
}

function StageChips({ stage, value, onChange, chipClassName }) {
  return stage.options.map((o) => (
    <Chip key={o.value} className={chipClassName} selected={value === o.value} onClick={() => onChange(o.value)}>
      {o.label}
    </Chip>
  ))
}

// The phone panel: a "Filters" button with the active count, and a sheet
// (ui/Dialog variant="sheet": native <dialog>, so the focus trap, Escape and
// focus back to the button on close come with it) holding a draft of the
// filters.
function FiltersButtonAndSheet({ current, active, defaults, topic, sort, chamber, stage, onApply, countFor }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(current)
  const [count, setCount] = useState({ status: 'idle', value: null, noun: 'bill' })

  function openSheet() {
    setDraft(current)
    setOpen(true)
  }

  function close() {
    setOpen(false)
  }

  // The count line follows the draft, a beat after the last change.
  const draftKey = JSON.stringify(draft)
  useEffect(() => {
    if (!open || !countFor) return undefined
    const controller = new AbortController()
    setCount((c) => ({ ...c, status: 'loading' }))
    const timer = setTimeout(() => {
      Promise.resolve(countFor(draft, controller.signal))
        .then((r) => {
          if (controller.signal.aborted) return
          setCount(r == null ? { status: 'idle', value: null, noun: 'bill' } : { status: 'ready', value: r.value, noun: r.noun || 'bill' })
        })
        .catch(() => { if (!controller.signal.aborted) setCount({ status: 'idle', value: null, noun: 'bill' }) })
    }, 250)
    return () => { clearTimeout(timer); controller.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draftKey])

  const set = (patch) => setDraft((d) => ({ ...d, ...patch }))
  // Only the settled count goes in the live region; "Counting…" is shown
  // but not announced, so a run of taps reads out once.
  const countText = count.status === 'ready'
    ? `${formatCount(count.value)} ${count.value === 1 ? count.noun : `${count.noun}s`} match these filters`
    : ''

  return (
    <>
      <Button
        variant="secondary"
        iconStart="filter"
        className={styles.filtersButton}
        onClick={openSheet}
        aria-haspopup="dialog"
        aria-label={active ? `Filters, ${active} active` : 'Filters'}
      >
        Filters
        {active > 0 && <span className={styles.badge} aria-hidden="true">{active}</span>}
      </Button>

      <Dialog
        open={open}
        onClose={close}
        variant="sheet"
        title="Filters"
        footer={(
          <div className={styles.sheetFooter}>
            <p className={styles.count}>
              <span role="status" aria-live="polite">{countText}</span>
              {count.status === 'loading' && <span aria-hidden="true">Counting…</span>}
            </p>
            <div className={styles.sheetActions}>
              <Button variant="secondary" onClick={() => setDraft(defaults)}>Clear</Button>
              <Button variant="primary" onClick={() => { onApply(draft); close() }}>Apply</Button>
            </div>
          </div>
        )}
      >
        <div className={styles.sheetBody}>
          {topic && (
            <label className={styles.sheetField}>
              <span className={styles.fieldLabel}>Topic</span>
              <TopicSelect topic={topic} value={draft.topic} onChange={(v) => set({ topic: v })} className={styles.sheetSelect} />
            </label>
          )}
          <label className={styles.sheetField}>
            <span className={styles.fieldLabel}>Sort by</span>
            <SortSelect sort={sort} value={draft.sort} onChange={(v) => set({ sort: v })} className={styles.sheetSelect} />
          </label>
          {chamber && (
            <fieldset className={styles.sheetGroup}>
              <legend className={styles.fieldLabel}>Chamber</legend>
              <div className={styles.chips}>
                <ChamberChips value={draft.chamber} onChange={(v) => set({ chamber: v })} chipClassName={styles.sheetChip} />
              </div>
            </fieldset>
          )}
          <fieldset className={styles.sheetGroup}>
            <legend className={styles.fieldLabel}>Stage</legend>
            <div className={styles.chips}>
              <StageChips stage={stage} value={draft.stage} onChange={(v) => set({ stage: v })} chipClassName={styles.sheetChip} />
            </div>
          </fieldset>
        </div>
      </Dialog>
    </>
  )
}
