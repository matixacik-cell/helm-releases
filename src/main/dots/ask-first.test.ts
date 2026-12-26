import { describe, expect, it } from 'vitest'
import { ASK_WINDOW_MS, askedForGroup, createRefusal, isPlaceholderJob, recentAsk } from './ask-first'

describe('ask first', () => {
  it('the user\'s bare "make me a bot" gives no job: every invented one waits', () => {
    expect(createRefusal('hi can u make me a bot', 'Find leads every morning.')).toMatch(/Create nothing yet/)
    expect(createRefusal('hey could you create a new helper for me pls', 'Write posts.')).toMatch(/has not said/)
  })
  it('placeholder jobs never pass, even when the user\'s words overlap', () => {
    for (const job of ['A general helper that will ask you for its job.', 'General-purpose assistant', 'Will figure out its role later', 'TBD', 'Helps with anything']) {
      expect(isPlaceholderJob(job), job).toBe(true)
      expect(createRefusal('make me a general helper bot', job), job).toMatch(/placeholder/)
    }
    expect(isPlaceholderJob('Find 20 bakery owners a day')).toBe(false)
  })
  it('a job from the user\'s words passes ("finds leads" meets "find a lead", "writer" meets "write")', () => {
    expect(createRefusal('make me a bot that finds leads', 'Find a lead a day.')).toBeNull()
    expect(createRefusal('make a writer', 'Write two posts a week.')).toBeNull()
    expect(createRefusal('zrób mi bota do szukania klientów', 'Szukaj klientów dla piekarni.')).toBeNull()
  })
  it('old words from the chat are not this request', () => {
    const now = 10 * ASK_WINDOW_MS
    const lines = [{ text: 'yolo, find leads', at: now - ASK_WINDOW_MS - 1 }, { text: 'hi can u make me a bot', at: now }]
    expect(recentAsk(lines, now)).toBe('hi can u make me a bot')
    expect(createRefusal(recentAsk(lines, now), 'Find leads.')).toMatch(/has not said/)
  })
  it('a group only when the user asks for one', () => {
    expect(askedForGroup('hi can u make me a bot')).toBe(false)
    expect(askedForGroup('set me up a cold email team')).toBe(true)
    expect(askedForGroup('put them in a group chat')).toBe(true)
  })
})
