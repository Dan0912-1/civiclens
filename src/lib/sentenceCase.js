// Topic names arrive in Title Case from /api/topics ("Civil Rights", "Student
// Loans Bills"); the app writes labels in sentence case. Keeps the first
// word as written and acronyms (two or more capitals: "AI", "US") as they
// are; lowercases the rest.
export function sentenceCase(text = '') {
  return String(text)
    .split(' ')
    .map((word, i) => (i === 0 || /^[A-Z]{2,}/.test(word) ? word : word.toLowerCase()))
    .join(' ')
}
