import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { FakeEngine } from '@shared/fake-engine'
import { toolGuideNote } from '@shared/tool-guide'
import { FakeComputer } from '../../../scripts/lib/fake-computer.mjs'
import { ChatManager } from '../chat-manager'
import { InProcessHelper } from './helper'
import { ComputerService } from './service'

it('keeps a photo, its clarification, and a pasted form reply in the selected Claude session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'helm-selected-chat-'))
  const mac = new FakeComputer({ live: true, closed: ['Safari'] })
  const photo = join(dir, 'reference.png')
  const browser = mac.apps.find(app => app.name === 'Google Chrome')!
  const email = { id: 'e801', role: 'AXTextField', label: 'Email', value: '' }
  const details = { id: 'e802', role: 'AXTextArea', label: 'Project details', value: '' }
  const size = { id: 'e803', role: 'AXTextField', label: 'Size', value: '' }
  const submit = { id: 'e804', role: 'AXButton', label: 'Submit' }
  browser.root.children = [email, details, size, submit]
  mac.front = browser
  const reflex = vi.fn()
  const classify = vi.fn()
  const service = new ComputerService({
    helper: new InProcessHelper(mac), shotsDir: dir, enabled: () => true, unavailable: () => null,
    self: { pid: 9999, bundleIds: [] }, emit() {}, reflex, classify
  })
  const paint = vi.spyOn(service, 'screenMark')
  const run = vi.spyOn(service, 'run')
  const claude = new FakeEngine({ brain: 'claude', stepMs: 0 })
  const open = claude.startChat.bind(claude)
  const first = 'Use computer use to fill this form from the photo. Do not submit.'
  const body = 'Prototype update: Mara tested the wooden housing and checked both hinges.'
  const second = 'mara@example.test. ' + body + ' Add it all together and make the size 100 to 150.'
  const questions: string[] = []
  const start = vi.spyOn(claude, 'startChat').mockImplementation(async (options, emit) => {
    const chat = await open(options, emit)
    chat.send = async message => {
      if (message.text === 'open Safari') {
        expect((await service.run(options.chatId, 'claude', { action: 'act', actions: [{ do: 'open_app', app: 'Safari' }] })).isError).toBe(false)
      } else if (message.text === first) {
        expect(message.attachments).toEqual([photo])
        questions.push('What email and project text should I enter?')
        emit({ type: 'message-done', chatId: options.chatId, messageId: 'question', text: questions[0]! })
      } else {
        expect(questions).toHaveLength(1)
        expect(message.text).toBe(second)
        const result = await service.run(options.chatId, 'claude', { action: 'act', app: browser.name, actions: [
          { do: 'type', id: email.id, text: 'mara@example.test' },
          { do: 'type', id: details.id, text: body },
          { do: 'type', id: size.id, text: '100 to 150' }
        ] })
        expect(result.isError, result.text).toBe(false)
      }
      emit({ type: 'turn-done', chatId: options.chatId, reason: 'complete' })
    }
    return chat
  })
  const engine = vi.fn((_brain: Parameters<ConstructorParameters<typeof ChatManager>[0]>[0]) => claude)
  const chats = new ChatManager(engine, () => {}, {
    hooks: { onTurnStart: id => service.onTurnStart(id), onTurnEnd: id => service.onChatTurnEnd(id) }
  })
  const id = 'form'
  try {
    await chats.start({ chatId: id, projectDir: dir, access: 'full', brain: 'claude', model: 'opus' })
    await chats.send(id, { text: 'open Safari' })
    await chats.send(id, { text: first, attachments: [photo] })
    await chats.send(id, { text: second })
    expect(engine.mock.calls).toEqual([['claude']])
    expect(start).toHaveBeenCalledOnce()
    expect(start.mock.calls[0]![0]).toMatchObject({ model: 'opus' })
    expect([email.value, details.value, size.value]).toEqual(['mara@example.test', body, '100 to 150'])
    expect(mac.log.filter(step => step.do).map(step => step.do)).toEqual(['open_app', 'type', 'type', 'type'])
    expect(run.mock.calls.some(([, , input]) => (input as { action?: string }).action === 'overlay')).toBe(false)
    expect(paint).not.toHaveBeenCalled()
    // Stale tools in a resumed session cannot send a goal to the fast provider.
    expect((await service.run(id, 'claude', { action: 'do', goal: second })).isError).toBe(true)
    expect(reflex).not.toHaveBeenCalled()
    expect(classify).not.toHaveBeenCalled()
  } finally {
    await chats.disposeAll()
    service.stopAll()
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each(['claude', 'pi', 'codex'] as const)('gives %s the form and screen guidance', brain => {
  const guide = toolGuideNote({ brain, shell: true, edit: true, web: true, browser: true, computer: true, overlays: true })
  expect(guide).toContain('Fill photo/file forms in one pass using the best reading')
  expect(guide).toContain('Leave unsubmitted and list only uncertain fields')
  expect(guide).toContain('For requested screen annotations')
})
