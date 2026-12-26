import { afterEach, describe, expect, it, vi } from 'vitest'
import { describeSchedule, scheduleProblem } from '@shared/automations'
import {
  INTENT_LINE,
  emptySentence,
  intervalWords,
  needsTime,
  sentenceFromForm,
  sentenceProblem,
  sentenceSchedule,
  sentenceText,
  withIntent,
  type AutomationSentence
} from './intent'
import { onComposerPrefill, setComposerPrefill, takeComposerPrefill } from '../state/composer-prefill'

const s = (patch: Partial<AutomationSentence>): AutomationSentence => ({ ...emptySentence(), ...patch })
const TEMPLATE = { kind: 'template' as const, name: 'Morning site check', prompt: 'Open each page and report broken links.' }

describe('intent: the hidden line', () => {
  it('goes in front of the message, one short line per intent, nothing without one', () => {
    expect(withIntent('Make me a bakery site', null)).toBe('Make me a bakery site')
    expect(withIntent('Make me a bakery site', 'sites')).toBe(`${INTENT_LINE.sites}\n\nMake me a bakery site`)
    for (const [k, line] of Object.entries(INTENT_LINE)) {
      expect(line).not.toContain('\n')
      // A couple of lines at most (Instructions carries the 5 questions and the tool's Pi form).
      expect(line.length).toBeLessThan(k === 'instructions' ? 460 : 320)
    }
    expect(INTENT_LINE.instructions).toMatch(/at most 5 short questions, ONE per message/)
    expect(INTENT_LINE.instructions).toMatch(/propose_instructions/)
    expect(INTENT_LINE.sites).toMatch(/site_start/)
    expect(INTENT_LINE.sites).toMatch(/built-in browser/)
    expect(INTENT_LINE.automation).toMatch(/propose_automation/)
    expect(INTENT_LINE.automation).toMatch(/at most one short question/)
  })
})

describe('intent: the automation sentence', () => {
  it('is not ready until every blank is filled, with a quiet hint for what is missing', () => {
    expect(sentenceProblem(emptySentence())).toBe('Pick how often it runs and what it should do')
    expect(sentenceProblem(s({ interval: 'day' }))).toBe('Pick what it should do')
    expect(sentenceProblem(s({ work: TEMPLATE }))).toBe('Pick how often it runs')
    expect(sentenceProblem(s({ interval: 'day', work: { kind: 'text', text: '  ' } }))).toBe('Describe the work')
    expect(sentenceProblem(s({ interval: 'day', time: '25:99', work: TEMPLATE }))).toBe('Pick a time')
    expect(sentenceProblem(s({ interval: 'day', work: TEMPLATE }))).toBeNull()
    expect(sentenceProblem(s({ interval: 'hour', time: 'nonsense', work: { kind: 'text', text: 'tidy my inbox' } }))).toBeNull()
  })

  it('only hour skips the time', () => {
    expect(needsTime('hour')).toBe(false)
    for (const i of ['day', 'weekday', 'week', 'month'] as const) expect(needsTime(i)).toBe(true)
  })

  it('reads as plain words and maps to a valid Automations schedule', () => {
    const cases: [AutomationSentence, string, string][] = [
      [s({ interval: 'hour' }), 'every hour', 'Every hour'],
      [s({ interval: 'day', time: '7:30' }), 'every day at 7:30', 'Every day at 7:30'],
      [s({ interval: 'weekday' }), 'every weekday at 9:00', 'Every weekday at 9:00'],
      [s({ interval: 'week', weekday: 5, time: '16:00' }), 'every week on Friday at 16:00', 'Every Friday at 16:00'],
      [s({ interval: 'month', time: '8:00' }), 'every month on the 1st at 8:00', 'Cron: 0 8 1 * *']
    ]
    for (const [sentence, words, described] of cases) {
      expect(intervalWords(sentence)).toBe(words)
      const sch = sentenceSchedule(sentence)!
      expect(scheduleProblem(sch)).toBeNull()
      expect(describeSchedule(sch)).toBe(described)
    }
    expect(sentenceSchedule(emptySentence())).toBeNull()
  })

  it('the sent text: the sentence, plus a template prompt on its own lines', () => {
    expect(sentenceText(s({ interval: 'day', work: { kind: 'text', text: ' clean my lead list ' } }))).toBe('I want an automation that runs every day at 9:00 to: clean my lead list')
    expect(sentenceText(s({ interval: 'weekday', time: '8:00', work: TEMPLATE }))).toBe(
      'I want an automation that runs every weekday at 8:00 to: Morning site check\n\nWhat each run does:\n\nOpen each page and report broken links.'
    )
  })
})

describe('composer prefill', () => {
  afterEach(() => vi.useRealTimers())

  it('carries the intent and sentence, reaches an open composer at once, and is gone after a moment', () => {
    vi.useFakeTimers()
    const heard: unknown[] = []
    const off = onComposerPrefill((p) => heard.push(p.intent))
    setComposerPrefill({ text: '', attachments: [], intent: 'automation', sentence: emptySentence() })
    expect(heard).toEqual(['automation'])
    const p = takeComposerPrefill()!
    expect(p.intent).toBe('automation')
    expect(p.sentence).toEqual(emptySentence())
    // A composer that mounts twice while the view settles still gets it...
    expect(takeComposerPrefill()?.intent).toBe('automation')
    vi.advanceTimersByTime(1600)
    // ...then it is gone.
    expect(takeComposerPrefill()).toBeNull()
    off()
    setComposerPrefill({ text: 'x', attachments: [], intent: 'sites', gallery: true })
    expect(heard).toEqual(['automation'])
    takeComposerPrefill()
    vi.advanceTimersByTime(1600)
  })
})

describe('sentenceFromForm (Rather talk it through?)', () => {
  const T = [{ name: 'Morning site check', prompt: 'Open each page.' }]
  it('an empty form gives an empty sentence', () => {
    expect(sentenceFromForm({ name: '', prompt: '' }, T)).toEqual(emptySentence())
  })
  it('the schedule becomes the interval and time; typed words become the work', () => {
    expect(sentenceFromForm({ name: 'Inbox sweep', prompt: '', schedule: { kind: 'weekdays', time: '8:00' } }, T)).toEqual({
      ...emptySentence(),
      interval: 'weekday',
      time: '8:00',
      work: { kind: 'text', text: 'Inbox sweep' }
    })
    expect(sentenceFromForm({ name: 'Report', prompt: 'Email me a list', schedule: { kind: 'weekly', days: [5], time: '16:00' } }).work).toEqual({ kind: 'text', text: 'Report: Email me a list' })
    expect(sentenceFromForm({ schedule: { kind: 'weekly', days: [5], time: '16:00' } })).toMatchObject({ interval: 'week', weekday: 5, time: '16:00' })
    expect(sentenceFromForm({ schedule: { kind: 'hours', every: 1 } }).interval).toBe('hour')
    // A schedule the sentence cannot say (every 15 minutes, cron) leaves the blank for the user.
    expect(sentenceFromForm({ schedule: { kind: 'minutes', every: 15 } }).interval).toBeNull()
  })
  it('a template the user opened stays a template', () => {
    expect(sentenceFromForm({ name: 'Morning site check', prompt: 'Open each page.', schedule: { kind: 'daily', time: '7:00' } }, T).work).toEqual({ kind: 'template', name: 'Morning site check', prompt: 'Open each page.' })
  })
})
