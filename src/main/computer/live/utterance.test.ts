import { expect, it } from 'vitest'
import { RequestSteps } from './request-steps'
import { asksNothing, brokeOff, choosing, unfinished } from './utterance'

it('keeps a confirmed step when the caller adds another clause to the same sentence', () => {
  const context = (name: string) => name === 'Finder' ? name : undefined
  const first = RequestSteps.from('In Finder here, open “Research and Development”, then open Reports.', context)!
  expect(first.next).toBe('open “Research and Development”')
  expect(first.record(first.named('Research and Development'))).toBe(true)
  const continued = RequestSteps.from('In Finder here, open “Research and Development”, then open Reports, and preview July.', context, first)!
  expect(continued.progress).toEqual({
    completed: ['open “Research and Development”'], next: 'open Reports', later: ['preview July.']
  })
})

it.each(['show me on screen the calculation for, uh,', 'Open the', 'Open Notes and', 'Put it next to my', 'So', 'and, um.',
  'The total is', 'So can you, can you basically...', 'What I need is…', 'Find a flight from', 'I need a, uh', 'Remind me to'])('hears that %s is not finished', text => {
  expect(unfinished(text)).toBe(true)
})

it.each(['Open Notes.', 'Open Notes', 'What is it for?', 'That is the one I was looking for.', 'Turn it on', 'Look it up',
  'Yes', 'I think so.', 'Hello there', 'Zoom in', 'Mm-hmm.', 'Uh-huh', 'Stop', 'What\'s it like?', 'Log out',
  'What are you waiting for', 'Who is it from', ''])('hears that %j is finished', text => {
  expect(unfinished(text)).toBe(false)
})

it.each(['So', 'So.', 'Um', 'uhh', 'Okay so', 'And', 'Okay, so, um', 'Well', 'Okay so can you', 'and then I', 'Hmm.', 'The', 'So I want to', 'I mean'])(
  'asks for nothing: %s', text => { expect(asksNothing(text)).toBe(true) })

it.each(['Okay', 'Yes', 'No', 'Stop', 'Please', 'Hey', 'Hi there', 'So?', 'And?', 'Can you?', 'I would', 'Yes I can', 'Right', 'Mm-hmm',
  'Uh-huh', 'You', 'Thank you', 'and Notes', 'So open Notes', 'Why', 'Now', 'That one', 'Undo', ''])('is worth an answer: %j', text => {
  expect(asksNothing(text)).toBe(false)
})

it.each(['Get me a paint program or', 'Get me a paint program or like,', 'Book the early one, or maybe the', 'Tea or, uh', 'Play some jazz or...'])(
  'hears that a choice is still open: %s', text => { expect(choosing(text)).toBe(true) })

it.each(['Get me a paint program', 'Get me a paint program or a paint site', 'Set a timer for ten minutes or so.', 'Is it open or not', 'Tea or?', 'Is it plan B or A', 'Order it', 'For', ''])(
  'hears no open choice: %j', text => { expect(choosing(text)).toBe(false) })

it.each(['Okay. Would you, would you basically...', 'Compare the two tents with the', 'Find me a flight from, uh', 'What I need is...', 'So can you'])(
  'leaves a sentence that broke off with nobody: %s', text => { expect(brokeOff(text)).toBe(true) })

it.each(['Plan the trip as well', 'Find out what this one is about', 'Compare plan B and plan A', 'Compare plan B and plan A.', 'Tell me what it is for',
  'Look up who he is', 'See which one it sounds like', 'Compare these three tents for me...', 'Work out where we are', 'Sort it out then', ''])(
  'never loses a whole request: %j', text => { expect(brokeOff(text)).toBe(false) })
