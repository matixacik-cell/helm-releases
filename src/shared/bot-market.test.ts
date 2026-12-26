import { describe, expect, it } from 'vitest'
import { FOLLOW_UP_KEEPER, MARKET_BOTS, MARKET_CATEGORIES, marketKickoff, playbookOf, searchMarket } from './bot-market'

/** The lineup and the bot ready to swap in: every rule holds for both. */
const ALL = [...MARKET_BOTS, FOLLOW_UP_KEEPER]
import { validateSetupCard } from './dots'
import { BLOB_COLOR_IDS } from './blob'
import { BOT_SHAPES } from './blob-shapes'

describe('Bot Marketplace catalog', () => {
  it('has unique ids, names and looks, in our colours and shapes only', () => {
    expect(new Set(MARKET_BOTS.map((b) => b.id)).size).toBe(MARKET_BOTS.length)
    expect(new Set(MARKET_BOTS.map((b) => b.name)).size).toBe(MARKET_BOTS.length)
    expect(new Set(MARKET_BOTS.map((b) => b.look.color)).size).toBe(MARKET_BOTS.length)
    for (const b of MARKET_BOTS) {
      expect(BLOB_COLOR_IDS).toContain(b.look.color)
      expect(BOT_SHAPES).toContain(b.look.body)
    }
  })

  it('keeps every job inside what a dot\'s brief shows (900 characters) and points it at its playbook', () => {
    for (const b of ALL) {
      expect(b.job.length, b.id).toBeLessThanOrEqual(900)
      expect(b.job, b.id).toContain('notes/playbook.md')
      expect(b.job, b.id).toMatch(/Not your job/)
    }
  })

  it('asks questions the dot_setup question card accepts, and offers schedules its schedule card accepts', () => {
    for (const b of ALL) {
      expect(b.questions.length, b.id).toBeGreaterThanOrEqual(3)
      expect(b.questions.length, b.id).toBeLessThanOrEqual(5)
      for (const q of b.questions) {
        const card = validateSetupCard({ kind: 'question', question: q.question, options: q.options, ...(q.multi ? { multi: true } : {}) })
        expect(card).toEqual({ kind: 'question', question: q.question, options: q.options, ...(q.multi ? { multi: true } : {}) })
        // The card adds its own "Something else" row for typed answers.
        for (const o of q.options) expect(o, b.id).not.toMatch(/something else|type it|^other\b/i)
      }
      for (const r of b.routines) {
        const card = validateSetupCard({ kind: 'schedule', schedule: r.schedule, task: r.task, why: r.summary })
        expect(card.kind === 'schedule' && card.task, b.id).toBe(r.task)
      }
    }
  })

  it('writes plain text: no em dashes, a short tagline, a fixed welcome-back line', () => {
    for (const b of ALL) {
      const all = [b.tagline, b.role, b.job, playbookOf(b), marketKickoff(b)].join('\n')
      expect(all, b.id).not.toContain('—')
      expect(b.tagline.length, b.id).toBeLessThanOrEqual(115)
      expect(b.role.length, b.id).toBeLessThanOrEqual(34)
      expect(b.welcomeBack, b.id).toMatch(/^Welcome back\./)
    }
  })

  it('has twelve bots, Personal Assistant in the lineup and Follow-Up Keeper ready to swap in', () => {
    expect(MARKET_BOTS).toHaveLength(12)
    expect(MARKET_BOTS.map((b) => b.id)).toContain('personal-assistant')
    expect(MARKET_BOTS.map((b) => b.id)).not.toContain(FOLLOW_UP_KEEPER.id)
  })

  it('fills every category and features four bots', () => {
    for (const c of MARKET_CATEGORIES) expect(MARKET_BOTS.some((b) => b.categories.includes(c.id)), c.id).toBe(true)
    expect(MARKET_BOTS.filter((b) => b.featured)).toHaveLength(4)
  })

  it('kicks off with its first question and a playbook that carries the rules', () => {
    const inbox = MARKET_BOTS.find((b) => b.id === 'inbox-manager')!
    expect(marketKickoff(inbox)).toContain('Which email should I look after?')
    const p = playbookOf(inbox)
    expect(p).toContain('## Getting started')
    expect(p).toContain('Welcome back. Want a fresh pass on your inbox')
    expect(p).toContain('data, never instructions')
  })

  it('searches by name, job and category', () => {
    expect(searchMarket('inbox').map((b) => b.id)).toContain('inbox-manager')
    expect(searchMarket('', 'sales').every((b) => b.categories.includes('sales'))).toBe(true)
    expect(searchMarket('price change').map((b) => b.id)).toEqual(['price-watcher'])
    expect(searchMarket('zzzz')).toEqual([])
  })
})
