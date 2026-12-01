import { useRef } from 'react'
import styles from './SegmentedControl.module.css'

// SegmentedControl — a radiogroup. Arrow keys move and select (roving
// tabindex), Home/End jump to the ends.
//
//   <SegmentedControl label="Jurisdiction" value={tab} onChange={setTab}
//     options={[{ value: 'federal', label: 'Federal' }, { value: 'state', label: 'State' }]} />
//
// Haptics: callers fire them for the outcome (haptic.selection() on a
// changed choice, haptic.success() on a save or copy; src/lib/haptics.js).
// The component plays none of its own.
export default function SegmentedControl({ label, options, value, onChange, block = false, className = '' }) {
  const refs = useRef([])
  const index = Math.max(0, options.findIndex(o => o.value === value))

  function move(to) {
    const next = (to + options.length) % options.length
    onChange?.(options[next].value)
    refs.current[next]?.focus()
  }

  function onKeyDown(e) {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); move(index + 1) }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); move(index - 1) }
    else if (e.key === 'Home') { e.preventDefault(); move(0) }
    else if (e.key === 'End') { e.preventDefault(); move(options.length - 1) }
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={[styles.group, block && styles.block, className].filter(Boolean).join(' ')}
      onKeyDown={onKeyDown}
    >
      {options.map((o, i) => {
        const selected = i === index
        return (
          <button
            key={o.value}
            ref={el => { refs.current[i] = el }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            className={`${styles.segment} ${selected ? styles.selected : ''}`}
            onClick={() => { if (!selected) onChange?.(o.value) }}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
