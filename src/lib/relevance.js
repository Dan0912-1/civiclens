// Relevance meter tones, shared by BillCard and BillDetail. Values are CSS
// tokens from src/index.css (--relevance-*), so the palette lives in one place.
export function relevanceTone(score) {
  if (score >= 7) return { fill: 'var(--relevance-high)', text: 'var(--relevance-high-text)', label: 'Highly relevant' }
  if (score >= 4) return { fill: 'var(--relevance-mid)', text: 'var(--relevance-mid-text)', label: 'Somewhat relevant' }
  return { fill: 'var(--relevance-low)', text: 'var(--relevance-low-text)', label: 'Low relevance' }
}
