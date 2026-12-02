// Words Ask CapitolKey shows in more than one place: the bill page's
// question box (src/components/BillQA.jsx) and the /ask page
// (src/pages/Ask.jsx). One copy, so the two never drift apart. Nothing here
// is new: the lede and rules are BillQA's, and the privacy line is the
// Privacy page's own paragraph (src/pages/Privacy.jsx renders it from here).

export const ASK_LEDE = 'Answers are drawn from the bill’s own text, in plain language. CapitolKey doesn’t take sides.'

export const ASK_RULES_HEADING = 'How CapitolKey keeps answers neutral'

export const ASK_RULES = [
  'Answers about this bill come only from its text and official summary. General civics questions get a short textbook answer and a link to an official source.',
  'No opinions on whether the bill is good or bad, and no advice on what to support.',
  'Pros and cons come in equal numbers, all from what the bill requires.',
  'No predictions about whether it will pass.',
  'Nothing about which party or politician is right. Questions about elections and candidates get the same fixed reply every time.',
  'Every answer is checked for one-sided wording before you see it, and quotes are only shown if they match the bill word for word.',
]

// BillQA's hint under the question box.
export const ASK_CAUTION = 'AI can make mistakes. Check the full text for anything important, and leave out personal details like your name or school.'

// The Privacy page's paragraph on questions, word for word.
export const ASK_PRIVACY = 'If you ask a question about a bill, we send your question, the bill’s text, and your anonymized profile to our AI providers so they can answer it. We don’t store your questions, with one exception: if you flag an answer as one-sided or wrong, we save the question, the answer, the bill, and the reason you picked so the CapitolKey team can review it. A flagged answer isn’t linked to your name, email, account, or IP address, and we delete it one year after you flag it.'
