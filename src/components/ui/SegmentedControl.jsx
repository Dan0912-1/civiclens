import { useRef } from 'react'
import { haptic } from '../../lib/haptics'
import styles from './SegmentedControl.module.css'

// SegmentedControl — a radiogroup. Arrow keys move and select (roving
// tabindex), Home/End jump to the ends.
//
//   <SegmentedControl label="Jurisdiction" value={tab} onChange={setTab}
//     options={[{ value: 'federal', label: 'Federal' }, { value: 'state', label: 'State' }]} />
//
// Haptics: the control plays haptic.selection() itself, once, when the
// value actually changes (a click on the chosen segment, or an arrow key at
// a one-option group, plays nothing). Callers don't add their own.
// src/lib/haptics.js; a no-op on the web.
export default function SegmentedControl({ label, options, value, onChange, block = false, className = '' }) {
  const refs = useRef([])
  const index = Math.max(0, options.findIndex(o => o.value === value))

  function select(i) {
    if (i === index) return
    haptic.selection()
    onChange?.(options[i].value)
  }

  function move(to) {
    const next = (to + options.length) % options.length
    select(next)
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
            onClick={() => select(i)}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
