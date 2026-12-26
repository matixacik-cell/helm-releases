import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOTS_IPC, dotChatId, type DotTurn } from '@shared/dots'
import { IMPORT_DOT_MEMORY } from '@shared/dot-memory'
import type { Automation } from '@shared/automations'
import { DotConnectorSignedOut } from './mcp-call'
import { pickSearchTool } from './index'
import { reportWatch } from './initiative'
import { DotService, type DotServiceDeps } from './service'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'helm-dot-initiative-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const look = { color: 'blue', shape: 'circle' }
const rig = (options?: Partial<DotServiceDeps>) => {
  const turns: DotTurn[] = []
  let now = 100_000
  const service = new DotService({
    dataDir: dir,
    root: () => join(dir, 'dots'),
    now: () => ++now,
    push: (channel, payload) => {
      if (channel !== DOTS_IPC.turn) return
      const turn = payload as DotTurn
      turns.push(turn)
      service.onTurnStart(turn.chatId, turn.text)
      service.record({ type: 'turn-done', chatId: turn.chatId, reason: 'complete' })
    },
    connectorNames: async () => ['gmail'],
    watch: { get: async () => 200, gh: async () => '[]', searchMail: async () => '[]' },
    automations: () => null,
    ...options
  })
  return { service, turns }
}

describe('the primary Dot', () => {
  it('only uses a known read-only mail tool for a converted report', () => {
    expect(pickSearchTool([{ name: 'search_messages_and_delete' }], true)).toBeNull()
    expect(pickSearchTool([{ name: 'search_messages_and_delete' }, { name: 'search_threads' }], true)).toBe('search_threads')
  })

  it('migrates to the first pinned Dot and persists a single replacement', () => {
    const first = rig().service
    const a = first.create({ name: 'A', look })
    const b = first.create({ name: 'B', look })
    const file = join(dir, 'dots.json')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    raw.dots = raw.dots.map(({ primary: _primary, ...d }: typeof a) => ({ ...d, pinned: d.id === b.id }))
    writeFileSync(file, JSON.stringify(raw))
    const { service } = rig()
    expect(service.primary()?.id).toBe(b.id)
    const group = service.createGroup([a.id, b.id])
    expect(() => service.update({ id: group.id, primary: true })).toThrow()
    service.update({ id: a.id, primary: true })
    const restarted = rig().service
    expect(restarted.state().dots.filter((d) => d.primary).map((d) => d.id)).toEqual([a.id])
    expect(restarted.get(a.id)?.pinned).toBe(true)
  })

  it('imports allowed facts into only the primary Dot', () => {
    const { service } = rig()
    const primary = service.create({ name: 'Scout', look })
    const other = service.create({ name: 'Penny', look })
    expect(() => service.saveNote(other.id, IMPORT_DOT_MEMORY, 'Use British spelling.')).toThrow()
    const notes = service.saveNote(primary.id, IMPORT_DOT_MEMORY, 'Use British spelling.\nPassword: a-test-secret')
    expect(notes.some((note) => note.text.includes('British spelling'))).toBe(true)
    expect(notes.some((note) => note.text.includes('test-secret'))).toBe(false)
  })

  it('waits for Add and deduplicates rejected apps and approval alerts', async () => {
    const save = vi.fn(() => ({ id: 'timer' }) as Automation)
    const reconnect = vi.fn(() => new Promise<void>(() => {}))
    const { service, turns } = rig({ reconnect, automations: () => ({ save, state: () => ({ automations: [], runs: [] }), remove: async () => {} }) })
    const primary = service.create({ name: 'Scout', look })
    const other = service.create({ name: 'Penny', look })
    service.update({ id: primary.id, setupDone: true, connectors: ['gmail'] })
    service.onTurnStart(dotChatId(primary.id), 'I need an inbox report.')
    expect(service.offer(primary.id, { kind: 'schedule', task: 'Report new mail from team@example.com', why: '', schedule: { kind: 'daily', time: '9:00' } })).toBe(true)
    const card = service.primary()!.initiative![0]!
    expect(save).not.toHaveBeenCalled()
    expect(turns).toHaveLength(0)
    await service.apply({ dotId: primary.id, initiative: card.id, action: 'accept' })
    await expect(service.apply({ dotId: primary.id, initiative: card.id, action: 'accept' })).rejects.toThrow()
    expect(save).toHaveBeenCalledTimes(1)
    service.appNeedsSignIn('gmail')
    service.appNeedsSignIn('gmail')
    const apps = service.primary()!.initiative!.filter((item) => item.kind === 'app')
    expect(apps).toHaveLength(1)
    expect(reconnect).not.toHaveBeenCalled()
    await service.apply({ dotId: primary.id, initiative: apps[0]!.id, action: 'reconnect' })
    await service.apply({ dotId: primary.id, initiative: apps[0]!.id, action: 'reconnect' })
    expect(reconnect).toHaveBeenCalledWith('gmail', primary.id)
    expect(reconnect).toHaveBeenCalledTimes(1)
    service.record({ type: 'approval-request', chatId: dotChatId(other.id), requestId: 'ask', kind: 'write', title: 'Send report', detail: 'Send it?' })
    expect(service.primary()?.initiative?.find((item) => item.kind === 'attention')).toMatchObject({ dot: other.id })
  })

  it('moves a verified report after a timed run and never moves it back after owner restoration', async () => {
    let number = 1
    let timer: Automation
    const setEnabled = vi.fn((id: string, enabled: boolean) => (timer = { ...timer, id, enabled }))
    const options: Partial<DotServiceDeps> = {
      automations: () => ({
        state: () => ({ automations: timer ? [timer] : [], runs: [] }),
        save: () => timer, setEnabled, remove: async () => {}
      }),
      watch: { get: async () => 200, gh: async () => JSON.stringify([{ number, title: 'Review', pull_request: {} }]), searchMail: async () => '[]' }
    }
    const { service, turns } = rig(options)
    const dot = service.create({ name: 'Scout', look })
    timer = { id: 'timer', dot: dot.id, name: 'PR report', prompt: 'Report new PRs in acme/help', workspace: dot.dir,
      brain: 'claude', model: 'sonnet', effort: '', access: 'ask', schedule: { kind: 'daily', time: '9:00' }, enabled: true,
      notify: { finished: false, needsYou: true }, createdAt: 0, updatedAt: 1 }
    expect(reportWatch('Report new PRs in acme/help and merge them')).toBeUndefined()
    await service.runDot(timer, 'schedule')
    expect(timer.enabled).toBe(false)
    expect(service.primary()?.initiative?.some((item) => item.kind === 'moved')).toBe(true)
    const watch = service.primary()!.watches[0]!
    number++
    await service.checkOne(dot.id, watch.id)
    expect(turns).toHaveLength(1)
    expect(service.primary()?.initiative?.map((item) => item.kind)).toEqual(['moved', 'report', 'offer'])
    await service.apply({ dotId: dot.id, restoreWatch: watch.id })
    const restarted = rig(options).service
    await restarted.runDot(timer, 'schedule')
    expect(restarted.primary()?.watches).toEqual([])
    expect(setEnabled.mock.calls).toEqual([['timer', false], ['timer', true]])
  })

  it('flags a signed-out mail watcher while its first check remains model-free', async () => {
    const { service, turns } = rig({
      watch: { get: async () => 200, gh: async () => '[]', searchMail: async () => { throw new DotConnectorSignedOut('gmail') } }
    })
    const primary = service.create({ name: 'Scout', look })
    const watcher = service.create({ name: 'Penny', look })
    service.update({ id: watcher.id, connectors: ['gmail'] })
    const result = await service.apply({ dotId: watcher.id, card: { kind: 'watch', watch: 'email', target: 'team@example.com', task: 'Report new mail', why: '' } })
    await service.checkOne(watcher.id, result.dot.watches[0]!.id)
    expect(service.get(primary.id)?.initiative).toMatchObject([{ kind: 'app', app: 'gmail' }])
    expect(turns).toHaveLength(0)
    service.stop()
  })
})
