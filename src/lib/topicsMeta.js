// The topic pages' names and copy. The API (api/topics.js), the topic pages
// (src/pages/TopicPage.jsx, TopicsIndex.jsx) and the build-time HTML
// (scripts/prerender.mjs) all read this file, so a topic's title and intro are
// in the page's first HTML instead of waiting for a request.
//
// Topic taxonomy. Core slugs map 1:1 to the interest taxonomy used everywhere
// else (VALID_INTERESTS in server.js / APP_TOPICS in billRanker.js / the
// bills.topics array). High-intent aliases (student-loans, gun-policy, climate,
// mental-health, taxes) target searches students actually type; they map to the
// nearest canonical tag(s) and use `keywords` to surface the most on-topic bills
// first. `tags` values MUST be lowercase snake_case to match bills.topics.
//
// Copy rule: nonpartisan, plain-language, impact-focused, no em dashes, and we
// never name an upstream data provider — our own database is the source.
export const TOPICS = {
  education: {
    title: 'Education Bills',
    navLabel: 'Education',
    tags: ['education'],
    keywords: [],
    intro: 'Education law shapes what schools can offer, how they are funded, and what college costs. These bills cover public schools, tuition, student aid, and the rules that decide who gets into a classroom. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current education bills in Congress, explained in plain language: school funding, college costs, and student aid.',
  },
  environment: {
    title: 'Environment Bills',
    navLabel: 'Environment',
    tags: ['environment'],
    keywords: [],
    intro: 'Environmental law decides how clean your air and water are, how public land is used, and how the country prepares for a changing climate. These bills affect the neighborhoods you live in and the world you will inherit. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current environment bills in Congress, explained in plain language: clean air and water, public land, and climate.',
  },
  economy: {
    title: 'Economy Bills',
    navLabel: 'Economy',
    tags: ['economy'],
    keywords: [],
    intro: 'Economic policy reaches your paycheck, the prices you pay, and which jobs are open. These bills cover wages, taxes, prices, and how the government spends money. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current economy bills in Congress, explained in plain language: wages, taxes, prices, and jobs.',
  },
  healthcare: {
    title: 'Healthcare Bills',
    navLabel: 'Healthcare',
    tags: ['healthcare'],
    keywords: [],
    intro: 'Health policy decides what care you can get, what it costs, and who is covered. These bills touch doctor visits, mental health, prescriptions, and insurance. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current healthcare bills in Congress, explained in plain language: coverage, costs, mental health, and prescriptions.',
  },
  technology: {
    title: 'Technology Bills',
    navLabel: 'Technology',
    tags: ['technology'],
    keywords: [],
    intro: 'Technology law sets the rules for the apps you use, the data companies collect about you, and how online tools are kept safe. These bills cover privacy, social media, artificial intelligence, and online safety. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current technology bills in Congress, explained in plain language: privacy, social media, AI, and online safety.',
  },
  housing: {
    title: 'Housing Bills',
    navLabel: 'Housing',
    tags: ['housing'],
    keywords: [],
    intro: 'Housing policy affects rent, home prices, and whether families can afford a place to live. These bills cover affordability, renters, construction, and homelessness. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current housing bills in Congress, explained in plain language: rent, affordability, renters, and homelessness.',
  },
  immigration: {
    title: 'Immigration Bills',
    navLabel: 'Immigration',
    tags: ['immigration'],
    keywords: [],
    intro: 'Immigration law decides who can live, work, and study in the United States, and under what rules. These bills affect students, families, and workers across the country. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current immigration bills in Congress, explained in plain language: who can live, work, and study in the US.',
  },
  'civil-rights': {
    title: 'Civil Rights Bills',
    navLabel: 'Civil Rights',
    tags: ['civil_rights'],
    keywords: [],
    intro: 'Civil rights law protects how people are treated under the law, including voting, free speech, and equal access. These bills shape rights you rely on every day. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current civil rights bills in Congress, explained in plain language: voting, free speech, and equal access.',
  },
  community: {
    title: 'Community Bills',
    navLabel: 'Community',
    tags: ['community'],
    keywords: [],
    intro: 'Community policy covers public safety, local services, and the programs that keep neighborhoods running. These bills affect daily life where you live. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current community bills in Congress, explained in plain language: public safety, local services, and neighborhood programs.',
  },

  // ── High-intent aliases ──
  'student-loans': {
    title: 'Student Loan Bills',
    navLabel: 'Student Loans',
    tags: ['education', 'economy'],
    keywords: ['student loan', 'tuition', 'financial aid', 'pell', 'college cost', 'loan forgiveness', 'fafsa', 'borrower'],
    intro: 'Student loan policy decides how much college costs up front, how much you repay later, and what help is available. These bills cover loans, grants, interest rates, and forgiveness. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current student loan bills in Congress, explained in plain language: loans, grants, interest rates, and forgiveness.',
  },
  'gun-policy': {
    title: 'Gun Policy Bills',
    navLabel: 'Gun Policy',
    tags: ['civil_rights', 'community'],
    keywords: ['firearm', 'gun', 'second amendment', 'background check', 'assault weapon', 'ammunition'],
    intro: 'Gun policy covers who can buy firearms, how they are sold, and what safety rules apply. These bills affect schools, public spaces, and communities. We explain what each one would do, without taking a side.',
    metaDescription: 'Current gun policy bills in Congress, explained in plain language and without taking a side: sales, safety rules, and background checks.',
  },
  climate: {
    title: 'Climate Bills',
    navLabel: 'Climate',
    tags: ['environment'],
    keywords: ['climate', 'emission', 'clean energy', 'greenhouse', 'carbon', 'renewable', 'wildfire'],
    intro: 'Climate policy shapes energy costs, how the country responds to extreme weather, and the air you breathe. These bills cover clean energy, emissions, and disaster preparation. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current climate bills in Congress, explained in plain language: clean energy, emissions, and disaster preparation.',
  },
  'mental-health': {
    title: 'Mental Health Bills',
    navLabel: 'Mental Health',
    tags: ['healthcare', 'community'],
    keywords: ['mental health', 'suicide', 'counsel', 'behavioral health', 'crisis', 'depression', 'anxiety'],
    intro: 'Mental health policy decides what support is available at school, at work, online, and in your community, and what it costs. These bills cover counseling, crisis help, and access to care. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current mental health bills in Congress, explained in plain language: counseling, crisis help, and access to care.',
  },
  taxes: {
    title: 'Tax Bills',
    navLabel: 'Taxes',
    tags: ['economy'],
    keywords: ['tax', 'irs', 'deduction', 'credit', 'income tax', 'refund'],
    intro: 'Tax policy affects how much you keep from each paycheck and what public services get funded. These bills cover income taxes, credits, and how the government raises money. Here is what is moving in Congress right now, explained in plain language.',
    metaDescription: 'Current tax bills in Congress, explained in plain language: income taxes, credits, and how the government raises money.',
  },
}

export const TOPIC_SLUGS = Object.keys(TOPICS)

export function topicBySlug(slug) {
  const key = String(slug || '').toLowerCase().trim()
  return TOPIC_SLUGS.includes(key) ? { slug: key, ...TOPICS[key] } : null
}

// Every intro ends with the same Congress-specific closing line. The SPA swaps
// that line for one matching the Congress/state switch, so it gets the intro
// without it; the bot page (always Congress) keeps the full text.
const INTRO_SCOPE_SENTENCE = /\s*Here is what is moving in Congress right now, explained in plain language\.\s*$/
export function introBody(intro) {
  return String(intro || '').replace(INTRO_SCOPE_SENTENCE, '')
}
