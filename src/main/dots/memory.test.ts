import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dotChatId } from '@shared/dots'
import { FORGET_MEMORY, MEMORY_BACKUP_FILE, MEMORY_FILE } from '@shared/dot-memory'
import { DotTools } from './tools'
import { DotMemory, MEMORY_CORE_MAX_BYTES, MEMORY_LINES_MAX_BYTES } from './memory'
import { DotService } from './service'
import { dotFiles } from './remote'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'helm-dot-memory-')) })
afterEach(() => rmSync(root, { force: true, recursive: true }))

describe('Dot memory', () => {
  it('keeps the brain\'s note byte-stable while memory changes (no restart, prompt cache kept)', () => {
    let now = Date.parse('2026-12-06T09:00:00Z')
    const service = new DotService({
      dataDir: join(root, 'state'), root: () => join(root, 'dots'), now: () => now,
      push: () => undefined, automations: () => null, connectorNames: async () => [],
      watch: { get: async () => 200, gh: async () => '[]', searchMail: async () => '[]' }
    })
    const dot = service.create({ name: 'Beacon', look: { color: 'blue', shape: 'circle' } })
    service.saveNote(dot.id, 'instructions.md', 'Check the public status page.')
    const chat = dotChatId(dot.id)
    const before = service.launch(chat)!
    for (let i = 0; i < 5; i++) {
      service.onTurnStart(chat, `Check batch ${i}.`)
      service.record({ type: 'turn-done', chatId: chat, reason: 'complete' })
      now += 60_000
      expect(service.launch(chat)!.key).toBe(before.key)
    }
    expect(service.launch(chat)!.memory!('Check batch 9').lines.map((l) => l.text).join('\n')).toContain('Check batch')
    service.onTurnStart(chat, 'Always reply in Slovak.')
    expect(service.launch(chat)!.key).toBe(before.key)
    expect(service.launch(chat)!.note).toBe(before.note)
    expect(service.launch(chat)!.memory!('hi').core).toContain('Always reply in Slovak.')
    service.record({ type: 'turn-done', chatId: chat, reason: 'complete' })
  })

  it('records three runs, recalls an open loop and an owner correction, and keeps the backup private', async () => {
    let now = Date.parse('2026-12-06T09:00:00Z')
    const service = new DotService({
      dataDir: join(root, 'state'), root: () => join(root, 'dots'), owner: () => 'Morgan', now: () => now,
      push: () => undefined, automations: () => null, connectorNames: async () => [],
      watch: { get: async () => 200, gh: async () => '[]', searchMail: async () => '[]' }
    })
    const dot = service.create({ name: 'Beacon', look: { color: 'blue', shape: 'circle' } })
    const other = service.create({ name: 'Other', look: { color: 'blue', shape: 'circle' } })
    const chat = dotChatId(dot.id)
    const memory = new DotMemory(dot.dir)
    service.saveNote(dot.id, 'instructions.md', 'Check the public status page.')
    service.update({ id: dot.id, setupDone: true })
    const tools = new DotTools({
      service: () => service, computers: () => null, resolve: async () => [], env: () => ({}),
      ask: async () => false, emit: () => undefined
    })
    const start = (task: string) => { service.onTurnStart(chat, task); tools.start(chat) }
    const finish = (answer: string) => {
      service.record({ type: 'message-done', chatId: chat, messageId: String(now), text: answer })
      service.record({ type: 'turn-done', chatId: chat, reason: 'complete' })
      tools.end(chat)
      now += 60_000
    }

    start('Check Example Domain.')
    await tools.extra(chat, 'dot_memory', { action: 'write', section: 'open', key: 'Jess', text: 'Waiting for Jess to reply.' })
    await tools.extra(chat, 'dot_memory', { action: 'write', section: 'facts', key: 'Status site', text: 'Example Domain has the expected title.' })
    await expect(tools.extra(chat, 'dot_memory', { action: 'write', section: 'facts', key: 'Password', text: 'my-unshared-text' })).rejects.toThrow()
    finish('Example Domain is up. See https://example.com/.')
    expect(memory.list('', 'work')).toHaveLength(1)

    start('No, do it like this from now on: reply to me in Slovak.')
    finish('Budem odpovedať po slovensky.')
    expect(memory.list('', 'preferences')[0]).toMatchObject({ owner: true, text: expect.stringContaining('Slovak') })

    const given = service.launch(chat, 'claude')!.memory!('Is Example Domain still up?')
    const digest = `${given.core}\n${given.lines.map((l) => l.text).join('\n')}`
    expect(digest).toContain('Waiting for Jess')
    expect(digest).toContain('Slovak')
    expect(digest).toContain('Example Domain')
    const theirs = service.launch(dotChatId(other.id), 'claude')!.memory!('Jess Example Domain')
    expect(JSON.stringify(theirs)).not.toContain('Jess')
    start("What have you done, and what's still open?")
    expect(await tools.extra(chat, 'dot_memory', { action: 'search', query: 'Jess' })).toMatchObject([{ section: 'open' }])
    finish('Overil som stránku Example Domain. Čakám na Jess.')
    expect(memory.list('', 'work')).toHaveLength(3)
    const entry = service.notes(dot.id).find((note) => note.file.startsWith('memory/open/'))!
    service.saveNote(dot.id, entry.file, 'Waiting for Jess until Friday.')
    expect(memory.list('', 'open')[0]?.text).toBe('Waiting for Jess until Friday.')
    service.saveNote(dot.id, entry.file, '')
    expect(memory.list('', 'open')).toHaveLength(0)
    expect(dotFiles(dot.dir).find((f) => f.file === MEMORY_FILE)?.text).toContain('po slovensky')

    writeFileSync(join(dot.dir, MEMORY_FILE), '{invalid')
    expect(memory.list('', 'preferences')).toHaveLength(1)
    service.saveNote(dot.id, FORGET_MEMORY, '')
    expect(JSON.parse(readFileSync(join(dot.dir, MEMORY_BACKUP_FILE), 'utf8')).entries).toEqual([])
    expect(memory.list()).toEqual([])
    expect(service.notes(dot.id)[0]?.text).toBe('Check the public status page.')
  })

  it('bounds the memory block and rolls older runs into editable weekly summaries', () => {
    let now = Date.parse('2026-10-01T10:00:00Z')
    const memory = new DotMemory(root, () => now)
    for (let i = 0; i < 80; i++) {
      memory.record(`Check site ${i}.`, 'The site is up.', 'complete', 'Check sites.')
      now += 86_400_000
    }
    memory.write({ section: 'preferences', key: 'Language', text: '語'.repeat(240) }, true)
    for (let i = 0; i < 40; i++) memory.write({ section: 'preferences', key: `Rule ${i}`, text: `Always follow house rule number ${i} about the weekly report formatting.` }, true)
    memory.write({ section: 'open', key: 'Unread', text: 'Waiting for client.' })
    memory.write({ section: 'facts', key: 'Public page', text: 'Site is at https://example.com/' })
    const { core, lines } = memory.context('Check sites on the public page')
    expect(Buffer.byteLength(core)).toBeLessThanOrEqual(MEMORY_CORE_MAX_BYTES)
    expect(lines.reduce((n, l) => n + Buffer.byteLength(l.text) + 3, 0)).toBeLessThanOrEqual(MEMORY_LINES_MAX_BYTES)
    expect(core).toContain('Rules and preferences:')
    expect(core).toContain('Open loops:')
    expect(lines.map((l) => l.text).join('\n')).toContain('Site is at https://example.com/')
    expect(lines.map((l) => l.text).join('\n')).toContain('Check site')
    const work = memory.list('', 'work')
    expect(work.filter(e => !e.count)).toHaveLength(40)
    expect(work.filter(e => e.count).reduce((n, e) => n + e.count!, 0)).toBe(40)
    memory.write({ section: 'open', key: 'Unread', close: true })
    expect(memory.context('Check sites').core).not.toContain('Waiting for client')
  })

  it('refuses labeled passwords, payment cards and sign-in codes on both write and restore', () => {
    const memory = new DotMemory(root)
    expect(() => memory.write({ section: 'facts', key: 'Visa', text: '4111 1111 1111 1111' })).toThrow()
    expect(() => memory.write({ section: 'facts', key: 'Login', text: 'Verification code 654321' })).toThrow()
    memory.restore(JSON.stringify({ version: 1, entries: [{ id:'id', section:'facts', key:'Password', text:'something-private', at:1 }] }))
    expect(memory.list()).toEqual([])
    expect(readFileSync(join(root, MEMORY_BACKUP_FILE), 'utf8')).not.toContain('something-private')
  })
})
