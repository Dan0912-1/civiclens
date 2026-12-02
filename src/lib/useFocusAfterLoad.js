import { useCallback, useEffect, useRef } from 'react'

// After a button that starts a load disappears (Try again, the last Load
// more), focus would drop to <body>. Call `arm()` when the button is pressed;
// once `settled` has gone false (loading) and back to true, focus moves to
// what `find()` returns, but only if focus was actually lost.
//
//   const arm = useFocusAfterLoad(status !== 'loading', () => headingRef.current)
//   <ErrorState onRetry={() => { arm(); retry() }} />
export default function useFocusAfterLoad(settled, find) {
  const phase = useRef('idle') // idle | armed | loading
  useEffect(() => {
    if (phase.current === 'armed' && !settled) phase.current = 'loading'
    else if (phase.current === 'loading' && settled) {
      phase.current = 'idle'
      const lost = !document.activeElement || document.activeElement === document.body
      const el = lost ? find() : null
      if (!el) return
      if (!el.matches('a[href], button, input, select, textarea, [tabindex]')) el.setAttribute('tabindex', '-1')
      el.focus()
    }
  })
  return useCallback(() => { phase.current = 'armed' }, [])
}
