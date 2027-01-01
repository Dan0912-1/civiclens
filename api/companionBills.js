// Companion bills: the House and Senate versions of one bill, or a refiled
// copy, carry near-identical titles. The feed shows one of them.

function normalizeTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/\b(act of \d{4})\b/g, 'act')     // "Act of 2025" → "act"
    .replace(/\b(a bill|an act|a resolution)\b/g, '')
    .replace(/,?\s*and for other purposes\b/g, '')
    .replace(/[^a-z0-9\s]/g, '')                 // strip punctuation
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Share of the LONGER title's words found in the other. Measured against the
 * shorter one, "Education Act" matched every longer title that contained those
 * two words and hid bills that had nothing else in common with it.
 */
export function titleSimilarity(a, b) {
  const wordsA = new Set(normalizeTitle(a).split(' ').filter(w => w.length > 2))
  const wordsB = new Set(normalizeTitle(b).split(' ').filter(w => w.length > 2))
  if (wordsA.size === 0 || wordsB.size === 0) return 0
  let overlap = 0
  for (const w of wordsA) if (wordsB.has(w)) overlap++
  return overlap / Math.max(wordsA.size, wordsB.size)
}

/** Drops later bills whose title nearly repeats an earlier one's in the same state. */
export function deduplicateCompanionBills(bills) {
  const result = []
  const dropped = new Set()
  for (let i = 0; i < bills.length; i++) {
    if (dropped.has(i)) continue
    for (let j = i + 1; j < bills.length; j++) {
      if (dropped.has(j)) continue
      // Only compare bills in the same scope (both federal, or the same state).
      if (bills[i].state !== bills[j].state) continue
      if (titleSimilarity(bills[i].title, bills[j].title) >= 0.85) dropped.add(j)
    }
    result.push(bills[i])
  }
  return result
}
