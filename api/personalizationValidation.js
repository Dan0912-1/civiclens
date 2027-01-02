// Reject the common short-bill failure where permission to spend existing
// program funds is rewritten as a promise of new money.

const ALLOWABLE_USE_RE = /allowable use|permissible use|may be used for|use of funds/

// The bill itself awards grants or provides money, so a "Use of funds" section
// is about that money and calling it a grant program is accurate. "Funds
// authorized to be appropriated under section 5 may be used for..." is money
// some other law provides, so it doesn't count.
const CREATES_MONEY_RES = [
  /\bthere (?:is|are|shall be) (?:hereby )?(?:authorized to be )?appropriated\b/,
  /\bauthorized to be appropriated\b(?! (?:under|by|pursuant|in)\b)/,
  /\$[\d,.]+(?: (?:million|billion))? (?:is|are|shall be) (?:hereby )?appropriated\b/,
  /\b(?:shall|may|must|will) (?:[a-z]+ ){0,2}?(?:award|make|establish|create|provide)\b[^.;]{0,80}\bgrants?\b/,
  /\b(?:establishes|creates|awards)\b[^.;]{0,60}\bgrants?\b/,
]

const NEW_MONEY_RE = /\b(?:new funding|provides? (?:new )?funding|receive (?:new )?funding|apply for (?:new )?(?:funding|grants?)|creates? (?:a )?(?:new )?(?:grant|funding program)|guarantees? funding)\b/g
// "does not provide new funding" is the accurate statement, not the mistake.
const NEGATED_BEFORE_RE = /(?:\b(?:not|no|never|without|cannot|rather than|instead of)\b|n['’]t\b)[^.!?;]{0,40}$/

export function validateFundingClaims(parsed, billContent = '') {
  const source = String(billContent).toLowerCase().replace(/\s+/g, ' ')
  if (!ALLOWABLE_USE_RE.test(source)) return parsed
  if (CREATES_MONEY_RES.some(re => re.test(source))) return parsed

  const output = [parsed.headline, parsed.summary, parsed.if_it_passes, parsed.if_it_fails]
    .filter(Boolean)
    .join('. ')
    .toLowerCase()
  const claim = [...output.matchAll(NEW_MONEY_RE)].find(m => !NEGATED_BEFORE_RE.test(output.slice(0, m.index)))
  if (claim) {
    const err = new Error('validation: allowable use of existing funds described as new funding')
    // For the retry prompt, so the next draft is told what was wrong.
    err.correction = `Your previous draft said "${claim[0]}", but this bill's text only says what money from an existing program may be spent on. Describe it as an allowed use of existing funds. Don't say the bill creates a grant, provides or guarantees funding, or lets anyone apply for or receive new money.`
    throw err
  }
  return parsed
}
