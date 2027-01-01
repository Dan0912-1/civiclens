// 119 → "119th", 121 → "121st", 112 → "112th". Takes a number or a numeric
// string. Used by the app and by api/.
export function ordinal(n) {
  const tens = n % 100
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'
  return `${n}${suffix}`
}
