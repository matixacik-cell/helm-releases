import { expect, it } from 'vitest'
import { ANSWERED_BY_MESSAGE, DENIED_MESSAGE } from '@shared/engine'
import { FAST_DOWN } from '@shared/typed-handover'
import { computerStepSummaries, userFacingComputerText } from './chat-output'
import { PICTURE_CHANGED } from './click-check'
import { ASK } from './looks'
import { REFUSE_CARD, REFUSE_SECURE } from './safety'
import * as service from './service'
import * as shots from './shot-map'

const instructions = [
  ...[service, shots].flatMap(module => Object.entries(module).filter(([name]) => name.startsWith('MSG_'))),
  ...Object.entries({
    ANSWERED_BY_MESSAGE, DENIED_MESSAGE, FAST_DOWN, PICTURE_CHANGED, ASK, REFUSE_CARD, REFUSE_SECURE,
    ANSWER_NOW: service.ANSWER_NOW, CLICK_HOVERED: service.CLICK_HOVERED, CLICK_IGNORED: service.CLICK_IGNORED,
    CLICK_STILL_IGNORED: service.CLICK_STILL_IGNORED, SHOT_AIM: service.SHOT_AIM,
    'model failure': 'Check what changed before continuing with tree or act.',
    'tool use': 'Use update with the corrected set.',
    'retry': 'Read the window and copy them exactly.',
    'send': 'Tell the user where it is.',
    'delegation': 'Do not delegate it again.'
  })
] as [string, string][]

it.each(instructions)('keeps %s internal', (_name, text) => {
  const speech = userFacingComputerText(text)
  expect(speech).not.toContain(text)
  const forward = computerStepSummaries()
  forward({ type: 'tool-start', chatId: 'c', id: 'tool', kind: 'computer', title: 'Used the computer' })
  const step = { type: 'tool-end' as const, chatId: 'c', id: 'tool', ok: false, summary: text }
  expect(userFacingComputerText('Opened Mail.\n' + text)).toBe(['Opened Mail.', speech].filter(Boolean).join('\n'))
  expect(forward(step)).toMatchObject({ summary: speech || undefined })
})

it('preserves useful text and the real approval question', () => {
  expect(userFacingComputerText('Ask the user: Which window should I open?')).toBe('Which window should I open?')
  const text = 'First line.  Second line.\n\n  Indented text.'
  expect(userFacingComputerText(text)).toBe(text)
})

it.each([
  'Use find to search your files.',
  'Tell the user where the new config lives.',
  'Check the current view before changing the layout.',
  'Use the text view.',
  'Read the window again.',
  'Open it with act.',
  'Use find to search your files. Then open the test.',
  '- Tell the user what changed.\n- Read the app with tree.',
  '1. Check the current view.\n2. Save your changes.',
  '\x60\x60\x60text\nTell the user where it is.\n\x60\x60\x60',
  '  Use find.  \n\n  Keep spacing.\n',
  'Do not delegate it again.'
])('passes ordinary chat text through exactly (%j)', text => {
  const forward = computerStepSummaries()
  const message = { type: 'message-done' as const, chatId: 'coding', messageId: 'm', text }
  const split = Math.floor(text.length / 2)
  const stream = (part: string) => ({ ...message, type: 'text-delta' as const, text: part })
  for (const event of [stream(text.slice(0, split)), stream(text.slice(split)), message]) {
    expect(forward(event)).toBe(event)
  }
})

it.each(['bash', 'search'] as const)('leaves %s tool output intact even beside a computer step', kind => {
  const forward = computerStepSummaries()
  forward({ type: 'tool-start', chatId: 'computer', id: 'tool', kind: 'computer', title: 'Used the computer' })
  forward({ type: 'tool-start', chatId: 'coding', id: 'tool', kind, title: 'Searched the project' })
  const step = { type: 'tool-end' as const, chatId: 'coding', id: 'tool', ok: false, summary: 'Use find to search your files.' }
  expect(forward(step)).toBe(step)
  expect(forward({ ...step, chatId: 'computer' })).toMatchObject({ summary: undefined })
})
