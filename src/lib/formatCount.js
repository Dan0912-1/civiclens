// Counts in running text ("Showing 24 of 557 bills", "1,204 results"),
// grouped the same way everywhere. Pair with `composes: tabular` so the
// digits don't jitter as the count changes.
const counter = new Intl.NumberFormat('en-US')

export function formatCount(n) {
  return counter.format(Number(n) || 0)
}

// "1 bill" / "24 bills"
export function countNoun(n, one, many = `${one}s`) {
  return `${formatCount(n)} ${n === 1 ? one : many}`
}
