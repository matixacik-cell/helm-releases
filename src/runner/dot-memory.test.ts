/** Moving Dots to the dots computer carries the shared owner profile; the VM Dot gets the same memory block (+VM). */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dotChatId } from '@shared/dots'
import { DotService } from '../main/dots/service'
import { DotTools } from '../main/dots/tools'
import { OwnerMemory } from '../main/dots/memory'
import { dotFiles } from '../main/dots/remote'
import { importBundle } from './import'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'helm-vm-memory-')) })
afterEach(() => rmSync(root, { force: true, recursive: true }))

const look = { color: 'blue', shape: 'circle' } as const

function world(dataDir: string, dots: string) {
  const service = new DotService({
    dataDir, root: () => dots, owner: () => 'Morgan',
    push: () => undefined, automations: () => null, connectorNames: async () => [],
    watch: { get: async () => 200, gh: async () => '[]', searchMail: async () => '[]' }
  })
  const tools = new DotTools({ service: () => service, computers: () => null, resolve: async () => [], env: () => ({}), ask: async () => false, emit: () => undefined })
  const turn = async (chat: string, said: string, args: Record<string, unknown>) => {
    service.onTurnStart(chat, said)
    tools.start(chat)
    await tools.extra(chat, 'dot_memory', args)
    service.record({ type: 'turn-done', chatId: chat, reason: 'complete' })
    tools.end(chat)
  }
  return { service, turn }
}

function shown(service: DotService, chat: string, message: string): string {
  const ctx = service.launch(chat, 'pi')!.memory!(message)
  return `${ctx.core}\n${ctx.lines.map((l) => l.text).join('\n')}`
}

describe('dot memory on the dots computer', () => {
  it('moving Dots to the dots computer carries the owner profile; the VM Dot gets the same memory block', async () => {
    const mac = world(join(root, 'mac-state'), join(root, 'mac-dots'))
    const dot = mac.service.create({ name: 'Scout', look })
    await mac.turn(dotChatId(dot.id), "I'm Morgan.", { action: 'write', section: 'about', key: 'Name', text: 'Morgan' })
    await mac.turn(dotChatId(dot.id), 'Note the status page.', { action: 'write', section: 'facts', key: 'Status site', text: 'Example Domain is the status page.' })
    const vmState = join(root, 'vm-state')
    const vmDots = join(root, 'vm-dots')
    const vm = world(vmState, vmDots)
    const added: string[] = []
    importBundle({
      v: 1, dots: mac.service.exportAll().dots, files: { [dot.id]: dotFiles(dot.dir) }, owner: mac.service.ownerMemory().export()
    }, {
      dataDir: vmState, dotsRoot: vmDots, saveAutomation: () => null,
      helm: { dotChats: () => [], dispatch: () => undefined, saveNow: () => undefined } as never,
      adopt: (dots) => { const ids = vm.service.adopt(dots); added.push(...ids); return ids }
    })
    expect(added).toEqual([dot.id])
    const onVm = shown(vm.service, dotChatId(dot.id), 'Is the status page up?')
    expect(onVm).toBe(shown(mac.service, dotChatId(dot.id), 'Is the status page up?'))
    expect(onVm).toContain('Name: Morgan')
    expect(onVm).toContain('Example Domain is the status page.')
    expect(new OwnerMemory(vmState).list()).toHaveLength(1)
  })
})
