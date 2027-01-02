#!/usr/bin/env node
// Which topics a bill is filed under.
import assert from 'node:assert/strict'
import { classifyTopics } from '../api/billSync.js'

const topics = (title, text = null, subjects = []) => classifyTopics(subjects, title, text).sort()

// ─── Letters inside another word are not a keyword ──────────────────────────
for (const [title, expected] of [
  ['To require the Secretary of Agriculture to convey a parcel of property of the Forest Service to Perry County, Arkansas, and for other purposes.', ['community', 'environment']],
  ['Abortion Justice Act of 2026', ['healthcare']],
  ['Health Care Price Certainty for All Americans Act', ['healthcare']],
  ['Oil and gas: notice of intention.', ['environment']],
  ['Good Government Service Act', []],
  ['Tax Credit for Student Parents Act', ['economy', 'education']],
  ['Transparent Leadership Act of 2026', []],
  ['To make revisions in title 51, United States Code, as necessary to keep the title current', []],
  ['To reauthorize the National Volcano Early Warning and Monitoring System.', []],
  ['To amend the National Trails System Act to direct a study of a scenic trail', []],
  ['Providing for the appointment of Rachel Brand as a citizen regent of the Board of Regents of the Smithsonian Institution.', []],
  ['Department of Environmental Quality; permits', ['environment']],
  ['Crossett Experimental Forest Act of 2026', ['environment']],
  ['Supplemental appropriations; developmental services; governmental entities', []],
  ['Revise the law governing household sewage treatment; wagering', []],
  ['Suspension of a license; syntax; taxi fares', []],
  ['Lieutenant Governor; duties', []],
  ['Female athletes; selections; coalitions; intoxication; hospitality', []],
]) assert.deepEqual(topics(title), expected, title)

// The same in the bill text, where two keywords are needed.
assert.deepEqual(topics('Zzz Act', 'The parent agency shall give current notice of each service, in the citizen advisory and experimental system. The lieutenant shall suspend the advisable practice.'), [])
assert.deepEqual(topics('Zzz Act', 'Each tax, and each taxpayer, is listed.'), [], 'spellings of one keyword count once')

// ─── What the topics are for ────────────────────────────────────────────────
for (const [title, topic] of [
  ['Immigration Enforcement and Asylum Reform Act', 'immigration'],
  ['Refugees and migrants: visas', 'immigration'],
  ['Relating to noncitizens and proof of citizenship', 'immigration'],
  ['Halting deportations at hospitals', 'immigration'],
  ['ICE Accountability Act', 'immigration'],
  ['Limits on ICE, in schools', 'immigration'],
  ['U.S. Immigration and Customs Enforcement; cooperation', 'immigration'],
  ['IMMIGRATION AND CUSTOMS ENFORCEMENT DETAINERS', 'immigration'],
  ['Rent control', 'housing'],
  ['Protecting Renters Act', 'housing'],
  ['Rental assistance; homelessness', 'housing'],
  ['STEM Opportunities Act', 'education'],
  ['Educational services; homeschooling', 'education'],
  ['Mental Health Justice Act of 2026', 'healthcare'],
  ['Healthcare staffing; mentally ill persons', 'healthcare'],
  ['Stem Cell Therapeutic and Research Reauthorization Act', 'healthcare'],
  ['AI LEAD Act', 'technology'],
  ['Cybersecurity and telecommunications', 'technology'],
  ['Taxes on wages; taxpayers', 'economy'],
  ['Handguns; prisoners', 'civil_rights'],
  ['FEMA; WIC; farmers', 'community'],
  ['EPA rules; forestry', 'environment'],
]) assert.ok(topics(title).includes(topic), `${topic}: ${title}`)

assert.ok(!topics('Stem Cell Therapeutic and Research Reauthorization Act').includes('education'))
for (const t of ['Ice fishing licenses', 'ICE CREAM SALES', 'JUSTICE AND POLICE SERVICE ACT']) assert.ok(!topics(t).includes('immigration'), t)
assert.ok(topics('Zzz Act', 'An officer of ICE may not enter without a warrant at the border.').includes('immigration'))

// Subject tags
assert.deepEqual(topics('', null, ['Parents', 'Laboratories', ' ']), [])
assert.deepEqual(topics('', null, ['Rental property']), ['housing'])
assert.deepEqual(topics('', null, ['Labor and industry']), ['economy'])
assert.deepEqual(topics('', null, ['Environmental quality']), ['environment'])
assert.deepEqual(topics('', null, ['Immigration']), ['immigration'])

console.log('✓ topic tests passed')
