import { expect, it } from 'vitest'
import { slowWords } from './time'

it('the words after "Worked for 18s"', () => {
  expect(slowWords({ on: 'thinking', ms: 14_000 })).toBe(' · Thought for 14s')
  expect(slowWords({ on: 'model', ms: 12_000 })).toBe(' · Waited 12s for the model to start')
  expect(slowWords(undefined)).toBe('')
})
