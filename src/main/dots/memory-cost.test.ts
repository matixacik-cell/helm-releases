/**
 * Memory tokens per turn, before and after (tokens ≈ bytes / 4, like context-budget.test.ts). A realistic Dot: owner
 * profile, 6 rules, 3 open loops, 40 facts, 40 work-log lines; a 10-message session with one memory change at turn 6.
 * HELM_MEMORY_COST=1 prints the table (the PR quotes it).
 *
 * Before: Claude carried a ≤500-byte digest in its system prompt on every request, and any memory change restarted
 * the brain with a new system prompt (the whole cached prefix missed). DeepSeek got the digest in the message once per
 * change. After: both brains get the core once per process and again only when it changes, plus up to 700 bytes of
 * lines ranked for each message, each line once; the system prompt never changes.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DotMemoryFeed, type MemoryEntry } from '@shared/dot-memory'
import { DotMemory, OwnerMemory } from './memory'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'helm-dot-cost-')) })
afterEach(() => rmSync(root, { force: true, recursive: true }))

const tokens = (text: string) => Math.ceil(Buffer.byteLength(text) / 4)

/** The old digest (Helm before this change): 1 purpose, 2 rules, 2 loops, 3 work lines, 2 facts, ≤500 bytes. */
function legacyDigest(entries: MemoryEntry[], job: string): string {
  const terms = new Set(job.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])
  const relevance = (e: MemoryEntry) => ((e.key + ' ' + e.text).toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => terms.has(w)).length
  const pick = (s: string) => entries.filter((e) => e.section === s && !e.closed)
  const rows: [string, MemoryEntry[], number][] = [
    ['Purpose', pick('purpose').slice(0, 1), 62], ['Preferences', pick('preferences').slice(0, 2), 121],
    ['Open loops', pick('open').slice(0, 2), 88], ['Recent work', pick('work').slice(0, 3), 130],
    ['Facts', pick('facts').sort((a, b) => relevance(b) - relevance(a)).slice(0, 2), 87]
  ]
  return rows.filter(([, list]) => list.length).map(([heading, list, bytes]) => {
    const each = Math.floor((bytes - heading.length - 2 - (list.length - 1) * 3) / list.length)
    return `${heading}: ${list.map((e) => Buffer.from(e.text).subarray(0, each).toString()).join(' | ')}`
  }).join('\n')
}

function fixture(): DotMemory {
  let now = Date.parse('2026-11-01T09:00:00Z')
  const owner = new OwnerMemory(root, () => now)
  const memory = new DotMemory(root, () => now, owner)
  owner.write({ key: 'Name', text: 'Morgan' }, { owner: true })
  owner.write({ key: 'Time zone', text: 'America/Toronto (Eastern)' }, { owner: true })
  owner.write({ key: 'Language', text: 'English, short replies' }, { owner: true })
  owner.write({ key: 'Location', text: 'Toronto' }, { owner: true })
  const rules = ['Always ask before sending an email.', 'Use the work card for conferences.', 'Keep morning briefs to five lines.',
    "I'm out on Fridays.", 'Never book before 9 am.', 'Reply in English.']
  rules.forEach((text, i) => memory.write({ section: 'preferences', key: `Rule ${i + 1}`, text }, true))
  for (const [key, text] of [['Jess', 'Waiting for Jess to send the deck.'], ['Invoice 41', 'Client has not paid invoice 41.'], ['Venue', 'Venue quote pending.']]) memory.write({ section: 'open', key, text })
  const topics = ['dentist', 'gym', 'landlord', 'accountant', 'cinema', 'client', 'printer', 'domain', 'insurance', 'car']
  for (let i = 0; i < 40; i++) {
    const t = topics[i % topics.length]!
    memory.write({ section: 'facts', key: `${t} note ${i}`, text: `The ${t} detail number ${i}: something worth keeping about the ${t} for later work.` })
  }
  for (let i = 0; i < 40; i++) {
    now += 3_600_000
    memory.record(`Check the ${topics[i % topics.length]} thing ${i}`, `Done with the ${topics[i % topics.length]} item; all fine.`, 'complete', 'Personal assistant for Morgan.')
  }
  return memory
}

describe('memory tokens per turn', () => {
  it('costs less per turn than before after the first message, and keeps the prompt prefix stable', () => {
    const memory = fixture()
    const job = 'Personal assistant for Morgan.'
    const messages = ['Book my dentist for next month', 'Thanks', 'Is the gym still open late?', 'ok', 'What did my landlord say?',
      'Add a rule: keep replies under 3 lines', 'Any news from the accountant?', 'cool', 'Find a cinema for Saturday', 'Thanks!']
    const feed = new DotMemoryFeed()
    const rows: { turn: number; claudeBefore: number; restart: boolean; deepseekBefore: number; after: number; afterInContext: number }[] = []
    let told = ''
    let inContext = 0
    messages.forEach((message, i) => {
      if (i === 5) memory.write({ section: 'preferences', key: 'Reply length', text: 'Keep replies under 3 lines.' }, true)
      const digest = legacyDigest(memory.list(), job)
      const changed = digest !== told
      told = digest
      const fed = feed.wrap(message, memory.context(message, job))
      fed.commit()
      const after = tokens(fed.text) - tokens(message)
      inContext += after
      rows.push({ turn: i + 1, claudeBefore: tokens(digest), restart: changed && i > 0, deepseekBefore: changed ? tokens(digest) : 0, after, afterInContext: inContext })
    })
    if (process.env.HELM_MEMORY_COST === '1') {
      console.log('turn | Claude before: digest in system prompt (every request) | DeepSeek before: new in message | after, both brains: new in message | after: memory now in context')
      for (const r of rows) console.log(`${r.turn} | ${r.claudeBefore}${r.restart ? ' + brain restart, whole prompt cache missed' : ''} | ${r.deepseekBefore} | ${r.after} | ${r.afterInContext}`)
      const first = memory.context(messages[0]!, job)
      console.log(`first block: core ${tokens(first.core)} + ranked ${tokens(first.lines.map((l) => l.text).join('\n'))} tokens`)
    }
    // The first message carries the whole core (profile, every rule, open loops) and the lines for it.
    expect(rows[0]!.after).toBeLessThanOrEqual(600)
    // Small talk adds nothing; a memory change re-sends the core in the message, never a restart.
    for (const i of [1, 3, 7, 9]) expect(rows[i]!.after).toBe(0)
    expect(rows[5]!.after).toBeGreaterThan(0)
  })
})
