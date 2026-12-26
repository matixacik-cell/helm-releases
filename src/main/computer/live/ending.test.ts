import { expect, it } from 'vitest'
import { asksForWork, cannotAnswer, fallsShort, namesParts } from './ending'

// Lines the fast model really said, in exams with made-up names.
it.each([
  'The search results page is open, but it only shows a YouTube video and a “More results” link, no actual shoe listings or prices yet.',
  'The search is submitted, but the results I can see are only YouTube and “More results” links.',
  'The search on Modrany.cz came back with no matching results for muted ceramics, so I can’t point to a fitting item there.',
  'I couldn’t retrieve the museum’s opening hours from this call.',
  'The address bar still shows www.example.com, so knihovka.sk did not open in this tab.',
  'The search for hiking boots is submitted, but the results page hasn’t loaded any listings yet.',
  'I searched for gifts for your mom, but the results page is blank.',
  'The search didn’t go through.',
  'The results only show YouTube and more-results links, not the villa’s own page. I can open the results if you want.',
  'I can see the listings page, but the flat details aren’t visible yet. I’ll scroll through the listings.',
  'The search for Oslo weather is submitted. The current view doesn’t show the forecast details.',
  'Chrome is open, but no hours came up. You can check the museum’s own website.',
  'Next, I can open Dumko.sk directly and search for a gift.'
])('hears that work is missing in %j', line => expect(fallsShort(line)).toBe(true))

it.each([
  'The museum is open from ten to six, closed on Mondays.',
  'The Oslo weather search is open in Chrome.',
  'The search on receptar.example is submitted, and the page now shows “pancake recipes results.”',
  'It’s eleven degrees in Oslo with light rain.',
  'Your next meeting is at three with Dana.',
  'Notes is open with a new note.',
  'You have four unread mails, the newest from Jana about the invoice.',
  'The subject is empty.',
  'No unread mails.',
  'No, the sound isn’t muted.',
  'The blue one isn’t available in your size.'
])('takes %j as finished', line => expect(fallsShort(line)).toBe(false))

it.each([
  'I can’t read those reviews yet, no Norvik Air page is open. Which site should I check?',
  'I can’t read the page from here. Please paste the article text, and I’ll tell you what changes.',
  'I don’t have your flight details in this call.',
  'I don’t have the departure time in this call, only that the night bus was the cheapest option.',
  'Tell me the exact dates and I’ll check the forecast for Split.',
  'The flat details aren’t visible yet. I’ll scroll through the listings and compare them.',
  'I can compare ferries to Hvar, but I need the exact day in July and which Split departure you prefer.',
  'I can book that table, but what time do you want?'
])('hears no answer in %j', line => expect(cannotAnswer(line)).toBe(true))

it.each([
  'No, she never posts jewellery, so it doesn’t seem to be her thing.',
  'It had no air conditioning.',
  'No, you can’t take it in hold luggage. It has to stay in the cabin.',
  'I left jewellery out, because her page never mentions it.',
  'Twelve times fourteen is one hundred sixty-eight.',
  'The Norvik Air isn’t available with a bigger screen.',
  'You’re welcome! Glad it helped.',
  'Yes, I can hear you.',
  'Great idea! You can share her page if you’d like, or tell me a bit about her.'
])('takes %j as an answer', line => expect(cannotAnswer(line)).toBe(false))

it('tells a question from a chore', () => {
  for (const line of ['Who should I send it to?', 'Which app do you mean?', 'What should the note say?', 'Who would you like me to call?', 'Which address should I send it to?'])
    expect(asksForWork(line), line).toBe(false)
  for (const line of ['Could you paste the article text?', 'Can you share both flight times?', 'Please upload the file.'])
    expect(asksForWork(line), line).toBe(true)
})

it('knows when a line talks about the machinery', () => {
  for (const line of ['I’ll have the chat model compare them.', 'Handing it over to the main model.', 'The chat model is already working on that.'])
    expect(namesParts(line), line).toBe(true)
  for (const line of ['I’ll compare a few and tell you which I’d buy.', 'The Tesla Model 3 is cheaper.', 'The kalimba model I picked costs 42 €.'])
    expect(namesParts(line), line).toBe(false)
})

it('takes how far work has got as an answer, and nothing more', () => {
  for (const line of ['Still running — the gift search is in progress, and I don’t have results yet.',
    'It’s still looking. I don’t have an answer yet.', 'The research is under way. Nine times seven is sixty-three.'])
    expect(cannotAnswer(line, true), line).toBe(false)
  for (const line of ['The research is still running. I can’t see whether the shop ships there.',
    'It’s still running. I can check the price, but which shop do you mean?'])
    expect(cannotAnswer(line, true), line).toBe(true)
  expect(cannotAnswer('It’s still loading, and I don’t have results yet.')).toBe(true)
})
