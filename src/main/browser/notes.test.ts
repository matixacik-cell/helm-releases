import { describe, expect, it } from 'vitest'
import { BROWSER_NOTE_CLAUDE, BROWSER_NOTE_PI } from './engine-glue'

describe('browser notes: the phone screenshot', () => {
  it('both brains hear about the real phone view in a few words, and never to start their own Chrome', () => {
    expect(BROWSER_NOTE_CLAUDE).toContain('browser_screenshot phone: true (a real 390x844 phone; never start your own Chrome)')
    expect(BROWSER_NOTE_PI).toContain('`--phone` = a real 390x844 phone, never start your own Chrome')
  })
})
