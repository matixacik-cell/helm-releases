import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComputerAction } from '@shared/computer'
import type { EngineEvent } from '@shared/engine'
import { FakeComputer } from '../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from './helper'
import { ComputerService } from './service'
import { Conversation } from './live/conversation'

const prompt = 'List three things I should check before planting a tree.'
const words = 'Ask the AI to ' + prompt
const click: ComputerAction = { do: 'click', id: 'e812' }
const enter: ComputerAction = { do: 'key', keys: 'return' }
const stop: (() => void)[] = []
afterEach(() => { for (const close of stop.splice(0).reverse()) close() })

function fixture(bundle: string, url?: string, label = 'Send message', value = prompt, access: 'ask' | 'full' = 'ask') {
  const mac = new FakeComputer({ live: true })
  const app = mac.apps.find(a => a.bundleId === 'com.apple.mail')!
  app.name = 'AI Assistant'
  app.bundleId = bundle
  app.window = 'AI Assistant'
  const field = { id: 'e811', role: 'AXTextArea', label: 'Message', value, focused: true }
  const controls = [field, { id: 'e812', role: 'AXButton', label }]
  app.root.children = url ? [{ id: 'e810', role: 'AXWebArea', label: 'ChatGPT', children: controls }] : controls
  mac.front = app
  // The fake emits the same AX document address attribute as native tree.swift.
  const handle = mac.handle.bind(mac)
  mac.handle = async (input, gen) => {
    const reply = await handle(input, gen)
    if (url && input.cmd === 'tree' && reply.ok) {
      const result = reply.result as { text: string }
      result.text = result.text.replace(/^(e810 web "ChatGPT")$/m, '$1 url ' + JSON.stringify(url))
    }
    return reply
  }
  const events: EngineEvent[] = []
  const classify = vi.fn(async (_input: string) => '{"allow":true}')
  const service = new ComputerService({
    helper: new InProcessHelper(mac), enabled: () => true, unavailable: () => null, classify, accessOf: () => access,
    emit: e => events.push(e), self: { pid: 9999, bundleIds: [] }, shotsDir: ''
  })
  stop.push(() => service.stopAll())
  const acts = () => mac.log.filter(e => e.do)
  const cards = () => events.filter(e => e.type === 'approval-request')
  const run = (action: ComputerAction) => service.run('chat', 'claude', { action: 'act', app: app.name, actions: [action] })
  return { access, service, mac, app, field, classify, events, acts, cards, run }
}

it.each([
  ['com.qoder.app', undefined, click],
  ['com.openai.chat', undefined, enter],
  ['com.anthropic.claudefordesktop', undefined, click],
  ['com.todesktop.230313mzl4w4u92', undefined, enter],
  ['com.google.chrome', 'https://chatgpt.com/c/abc', click],
  ['com.apple.safari', 'https://claude.ai/new', enter]
] as const)('sends an authorized Live prompt in %s (%s)', async (bundle, url, action) => {
  const f = fixture(bundle, url)
  const command = action.do === 'key' ? 'k return' : 'c ' + action.id
  const live = spoken(f, 'read\nmore', command + '\ndone')
  live.say(words)
  await live.done()
  expect(f.cards()).toEqual([])
  expect(f.acts().map(a => a.do)).toEqual([action.do])
  expect(f.classify).toHaveBeenCalledOnce()
  expect(JSON.parse(f.classify.mock.calls[0]![0])).toMatchObject({ request: words, draft: prompt })
})

it.each([
  ['com.qoder.app', undefined, 'c e812'],
  ['com.google.chrome', 'https://gemini.google.com/app', 'k return']
] as const)('sends an authorized spoken prompt in %s', async (bundle, url, command) => {
  const f = fixture(bundle, url)
  let step = 0
  const voice = new Conversation(f.service, 'chat', f.access, {
    say() { return 1 }, quiet() {}, emit: e => f.events.push(e), activity() {}
  }, { names: [f.app.name], browser: 'Google Chrome' }, {
    working: () => false, cancel() {}, connected: () => false,
    models: () => [{ id: 'fake', async *stream() {
      yield ['read\nmore', command + '\ndone', 'done'][step++] ?? 'done'
    } }]
  })
  stop.push(() => voice.dispose())
  voice.receive({ type: 'words', role: 'user', text: words, final: true })
  await vi.waitFor(() => expect(f.acts()).toHaveLength(1))
  expect(f.cards()).toEqual([])
  expect(f.classify).toHaveBeenCalledOnce()
})

it.each([
  ['com.apple.mail', undefined, 'Send message', click],
  ['com.apple.mobilesms', undefined, 'Send message', enter],
  ['com.hnc.discord', undefined, 'Send message', enter],
  ['com.tinyspeck.slackmacgap', undefined, 'Send message', click],
  ['com.google.chrome', 'https://classroom.google.com/a', 'Turn in assignment', click],
  ['com.google.chrome', 'https://forms.example/grade', 'Submit form', click],
  ['com.google.chrome', 'https://chatgpt.com/billing', 'Pay now', click],
  ['com.qoder.app', undefined, 'Publish', click],
  ['com.google.chrome', 'https://chatgpt.com.evil.example/', 'Send message', click],
  ['com.google.chrome', 'http://chatgpt.com/', 'Send message', enter]
] as const)('keeps approval for %s %s %s', async (bundle, url, label, action) => {
  const f = fixture(bundle, url, label)
  f.service.setPromptRequest('chat', words)
  const pending = f.run(action)
  await vi.waitFor(() => expect(f.cards()).toHaveLength(1))
  expect(f.acts()).toEqual([])
  expect(f.classify).not.toHaveBeenCalled()
  f.service.respond(f.cards()[0]!.requestId, false)
  await pending
})

it('requires approval if the current request does not authorize submission', async () => {
  const f = fixture('com.openai.chat')
  f.service.setPromptRequest('chat', 'Draft a prompt and leave it unsent.')
  f.classify.mockResolvedValue('{"allow":false}')
  const pending = f.run(click)
  await vi.waitFor(() => expect(f.cards()).toHaveLength(1))
  expect(f.acts()).toEqual([])
  f.service.respond(f.cards()[0]!.requestId, false)
  await pending
})

it('refuses private prompts before asking the gate or sending', async () => {
  const f = fixture('com.openai.chat', undefined, 'Send message', 'My password is sample-test-secret.')
  f.service.setPromptRequest('chat', words)
  expect((await f.run(click)).isError).toBe(true)
  expect(f.acts()).toEqual([])
  expect(f.cards()).toEqual([])
  expect(f.classify).not.toHaveBeenCalled()
})

it('checks the same draft again after intent was verified', async () => {
  const f = fixture('com.openai.chat')
  f.service.setPromptRequest('chat', words)
  f.classify.mockImplementation(async () => {
    f.field.value = 'Use the other draft instead.'
    return '{"allow":true}'
  })
  const live = spoken(f, 'read\nmore', 'k return\ndone')
  live.say(words)
  await live.done()
  expect(f.classify).toHaveBeenCalledOnce()
  expect(f.acts()).toEqual([])
})

function composerApp(label: string, role = 'AXTextArea', inSettings = false) {
  const f = fixture('com.openai.chat')
  f.app.name = f.app.window = 'Workbench'
  Object.assign(f.field, { id: 'e152', label, role })
  const send = { id: 'e168', role: 'AXButton', label: 'Send message' }
  const compose = inSettings ? [{ id: 'e144', role: 'AXGroup', label: 'Settings', children: [f.field,
    { id: 'e145', role: 'AXButton', label: 'Save' }] }] : [f.field]
  f.app.root.children = [{ id: 'e9', role: 'AXGroup', label: 'Workbench', children: [{ id: 'e13', role: 'AXWebArea', children: [
    ...compose, { id: 'e157', role: 'AXCheckBox', label: 'Start voice input' }, send
  ] }] }]
  const handle = f.mac.handle.bind(f.mac)
  f.mac.handle = async (input, gen) => {
    const reply = await handle(input, gen)
    if (input.cmd === 'tree' && reply.ok && !inSettings && role === 'AXTextArea') {
      const read = reply.result as { text: string }
      read.text = [
        'Workbench · window "Workbench" · focused e152', 'e9 group "Workbench"', '  e13 web',
        '    e152 textarea' + (label ? ' ' + JSON.stringify(label) : '') + ' = ' + JSON.stringify(f.field.value) + ' optional focused',
        '    e157 checkbox "Start voice input"', '    e168 button "Send message"'
      ].join('\n')
    }
    return reply
  }
  f.service.setPromptRequest('chat', words)
  return f
}

const sendClick: ComputerAction = { do: 'click', id: 'e168' }
it.each(['New Task', '', 'Ask anything', 'Plan, build'])('uses the AI app’s composer with field label %j', async label => {
  for (const action of [sendClick, enter]) {
    const f = composerApp(label)
    const live = spoken(f, 'read\nmore', (action.do === 'key' ? 'k return' : 'c ' + action.id) + '\ndone')
    live.say(words)
    await live.done()
    expect(f.acts().map(a => a.do)).toEqual([action.do])
    expect(f.cards()).toEqual([])
    expect(f.classify).toHaveBeenCalledOnce()
  }
})

it.each([
  ['Search', 'AXTextField', false, sendClick],
  ['Settings', 'AXTextArea', true, sendClick],
  ['Settings', 'AXTextArea', true, enter]
] as const)('does not waive approval from the %s field using %j', async (label, role, settings, action) => {
  const f = composerApp(label, role, settings)
  const work = f.run(action)
  await vi.waitFor(() => expect(f.cards()).toHaveLength(1))
  expect(f.acts()).toEqual([])
  expect(f.classify).not.toHaveBeenCalled()
  f.service.respond(f.cards()[0]!.requestId, false)
  await work
})

it.each(['com.google.GeminiMacOS', 'ai.opencode.desktop'])('recognizes the installed AI client %s', async bundle => {
  const f = fixture(bundle)
  f.field.label = ''
  f.service.setPromptRequest('chat', words)
  const live = spoken(f, 'read\nmore', 'k return\ndone')
  live.say(words)
  await live.done()
  expect(f.acts().map(a => a.do)).toEqual(['key'])
  expect(f.classify).toHaveBeenCalledOnce()
})

it('verifies a browser composer with an arbitrary field label', async () => {
  const f = fixture('com.google.chrome', 'https://gemini.google.com/app')
  f.field.label = 'Plan, build'
  f.service.setPromptRequest('chat', words)
  const live = spoken(f, 'read\nmore', 'k return\ndone')
  live.say(words)
  await live.done()
  expect(f.acts().map(a => a.do)).toEqual(['key'])
  expect(f.cards()).toEqual([])
  expect(f.classify).toHaveBeenCalledOnce()
})

function spoken(f: ReturnType<typeof fixture>, ...decisions: string[]) {
  const lines: string[] = []
  const call = new Conversation(f.service, 'chat', f.access, {
    say(text) { return lines.push(text) }, quiet() {}, emit: e => f.events.push(e), activity() {}
  }, { names: [f.app.name], browser: 'Google Chrome' }, {
    working: () => false, cancel() {}, connected: () => false,
    models: () => [{ id: 'fake', async *stream() { yield decisions.shift() ?? 'done' } }]
  })
  stop.push(() => call.dispose())
  const say = (text: string) => call.receive({ type: 'words', role: 'user', text, final: true })
  return { lines, say, heard: () => call.receive({ type: 'playing', id: lines.length }),
    done: () => vi.waitFor(() => expect(call.busy).toBe(false)) }
}

it.each([false, true])('sends to a checked agent composer with an explicit instruction on the first turn (%s)', async first => {
  const draft = 'Hi. How are things going?'
  const f = fixture('example.agent.client', undefined, 'Send message', '')
  f.app.name = 'Grok Bot'
  f.app.window = 'Prospecting agent'
  f.classify.mockResolvedValue('{"allow":true,"recipientIsAI":true}')
  const live = spoken(f, 'read\nmore', (first ? 'submit ' : '') + 't@e811 ' + draft + '\ndone',
    'read\nmore', 'c e812\ndone')
  const request = "Open my prospecting agent tab and message it 'Hi. How are things going?'"
  const send = 'Yeah. And send off that prompt, please.'
  live.say(first ? request + ' and send that prompt.' : request)
  await live.done()
  if (!first) {
    expect(f.acts().map(a => a.do)).toEqual(['type'])
    live.say(send)
    await live.done()
  }
  expect(f.acts().map(a => a.do)).toEqual(['type', first ? 'key' : 'click'])
  expect(f.cards()).toEqual([])
  expect(f.classify).toHaveBeenCalledOnce()
  expect(JSON.parse(f.classify.mock.calls[0]![0])).toMatchObject({
    knownAI: false, draft, request: first ? request + ' and send that prompt.' : send,
    evidence: { app: 'Grok Bot', window: 'Prospecting agent' }
  })
})

it('uses the normal approval for a typed ChatGPT submission without sending its words to another model', async () => {
  const f = fixture('com.openai.chat')
  f.service.setPromptRequest('chat', 'Send this to ChatGPT: ' + prompt)
  const pending = f.run(click)
  await vi.waitFor(() => expect(f.cards()).toHaveLength(1))
  expect(f.classify).not.toHaveBeenCalled()
  expect(f.acts()).toEqual([])
  f.service.respond(f.cards()[0]!.requestId, true)
  expect((await pending).isError).toBe(false)
  expect(f.acts().map(a => a.do)).toEqual(['click'])
})

it('speaks the email approval on an open call and accepts a spoken yes', async () => {
  const f = fixture('com.apple.mail')
  f.app.name = f.app.window = 'Mail'
  const live = spoken(f)
  f.service.setPromptRequest('chat', 'Send this email now.')
  const sending = f.run(click)
  await vi.waitFor(() => expect(live.lines).toEqual(['Should I Send this email in Mail?']))
  expect(f.acts()).toEqual([])
  live.heard()
  live.say('Yes, please.')
  expect((await sending).isError).toBe(false)
  expect(f.acts().map(a => a.do)).toEqual(['click'])
  expect(f.classify).not.toHaveBeenCalled()
})

it('speaks before changing an important setting and leaves it alone on a spoken no', async () => {
  const f = fixture('com.apple.systempreferences', undefined, 'FileVault')
  f.app.name = f.app.window = 'System Settings'
  Object.assign(f.app.root.children![1]!, { role: 'AXCheckBox' })
  const live = spoken(f)
  const changing = f.run(click)
  await vi.waitFor(() => expect(live.lines).toHaveLength(1))
  expect(live.lines[0]).toContain('FileVault')
  expect(f.acts()).toEqual([])
  live.heard()
  live.say('No thanks.')
  expect((await changing).isError).toBe(true)
  expect(f.acts()).toEqual([])
})

it('on Windows, Return in a page beside a Send button still asks first', async () => {
  const real = process.platform
  stop.push(() => Object.defineProperty(process, 'platform', { value: real }))
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const f = fixture('desk', undefined, 'Send message', '')
  f.field.role = 'AXWebArea'
  void f.run(enter)
  await vi.waitFor(() => expect(f.cards()).toHaveLength(1))
  expect(f.acts()).toEqual([])
})

describe.each(['typed', 'voice', 'delegated'] as const)('Return in Discord from a %s chat', kind => {
  const send = (access: 'ask' | 'full') => {
    const f = fixture('com.hnc.discord', undefined, 'Send message', prompt, access)
    f.app.name = f.app.window = 'Discord'
    if (kind === 'typed') {
      f.service.setPromptRequest('chat', 'Send it in Discord.')
      return { f, sent: f.run(enter) }
    }
    const live = spoken(f, 'read\nmore', 'k return\ndone')
    if (kind === 'delegated') return { f, sent: f.run(enter) }
    live.say('Send it in Discord.')
    return { f, sent: live.done() }
  }

  it('Bypass permissions: no card, one key press', async () => {
    const { f, sent } = send('full')
    await sent
    expect(f.cards()).toEqual([])
    expect(f.acts().map(a => a.keys)).toEqual(['return'])
    expect(f.classify).not.toHaveBeenCalled()
  })

  it('Ask for approval: one card, one key press after Allow', async () => {
    const { f, sent } = send('ask')
    await vi.waitFor(() => expect(f.cards()).toHaveLength(1))
    expect(f.acts()).toEqual([])
    f.service.respond(f.cards()[0]!.requestId, true)
    await sent
    expect(f.cards()).toHaveLength(1)
    expect(f.acts().map(a => a.keys)).toEqual(['return'])
  })
})
