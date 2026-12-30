// Pages whose HTML is written at build time (scripts/prerender.mjs) mark
// their root element. React then replaces that HTML instead of an empty root.
let prerendered = false

export function markPrerendered(root) { prerendered = root.hasAttribute('data-prerendered') }
export function arrivedPrerendered() { return prerendered }

const FIELDS = 'input:not([type=checkbox]):not([type=radio]), textarea'

/**
 * Remembers what the reader typed or focused in the HTML before React was
 * ready. The returned function puts it into React's copy of the same fields.
 */
export function keepTypedInput(root) {
  const before = [...root.querySelectorAll(FIELDS)]
  const typed = before.map((el) => (el.value !== el.defaultValue ? el.value : null))
  const focused = before.indexOf(document.activeElement)
  return () => {
    if (focused < 0 && typed.every((v) => v === null)) return
    const after = [...root.querySelectorAll(FIELDS)]
    if (after.length !== before.length) return
    typed.forEach((value, i) => {
      const el = after[i]
      if (value === null) return
      // React ignores a plain `el.value =`; go through the native setter.
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
    after[focused]?.focus({ preventScroll: true })
  }
}
