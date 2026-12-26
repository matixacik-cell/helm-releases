import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { expect, it, onTestFinished, vi } from 'vitest'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import type { EngineEvent } from '@shared/engine'
import { InProcessHelper } from '../helper'
import { ComputerService } from '../service'
import { Conversation } from './conversation'
import { gateModels } from './model'
import { GATE_MODEL_ID } from '@shared/providers'

async function call(access: 'ask' | 'full' = 'full', front = 'Notes') {
  const scratch = mkdtempSync(join(tmpdir(), 'helm-front-'))
  const mac = new FakeComputer({ live: true })
  mac.front = mac.apps.find(a => a.name === front)!
  const trees: string[] = []
  const original = mac.handle.bind(mac)
  mac.handle = (req, gen) => {
    if (req.cmd === 'tree') trees.push(String(req.app))
    return original(req, gen)
  }
  const events: EngineEvent[] = []
  const service = new ComputerService({
    helper: new InProcessHelper(mac), enabled: () => true, unavailable: () => null,
    shotsDir: scratch, self: { pid: 9999, bundleIds: [] }, emit: e => events.push(e)
  })
  const inputs: any[] = []
  const scripts: string[] = []
  const voice = new Conversation(service, 'live', access, { emit: e => events.push(e), say: () => 1, quiet() {}, activity() {} },
    { names: ['Notes', 'TextEdit', 'Google Chrome'], browser: 'Google Chrome' }, {
      working: () => false, cancel() {}, models: () => [{ id: 'flash', async *stream(input) { inputs.push(JSON.parse(input)); yield scripts.shift() ?? 'say Yes.' } }]
    })
  onTestFinished(() => { voice.dispose(); service.stopAll(); rmSync(scratch, { recursive: true, force: true }) })
  const say = async (text: string) => {
    const before = inputs.length
    voice.receive({ type: 'hearing', speechStart: Date.now() } as never)
    await sleep(30)
    voice.receive({ type: 'words', role: 'user', text, final: true } as never)
    await vi.waitFor(() => expect(inputs.length).toBeGreaterThan(before))
    await vi.waitFor(() => expect(voice.busy).toBe(false), 4000)
    return inputs.slice(before)
  }
  return { mac, trees, events, service, say, scripts, voice }
}

it('gives a spoken request the text of the window in front, and nothing to the chat', async () => {
  const f = await call()
  const [input] = await f.say('What does this say?')
  expect(input.onScreen).toMatchObject({ app: 'Notes', text: expect.any(String) })
  expect(input.onScreen.text).toMatch(/^e\d+ button: /m)
  const text = input.onScreen.text.split('\n').find((line: string) => line.length > 12)
  if (text) expect(JSON.stringify(f.events)).not.toContain(text)
})

it('lets the request look for itself once it has started to act', async () => {
  const f = await call()
  f.scripts.push('open TextEdit\nmore', 'say It is open.')
  const inputs = await f.say('Open TextEdit and tell me what is there.')
  expect(inputs[0].onScreen.app).toBe('Notes')
  expect(inputs.length).toBeGreaterThan(1)
  for (const later of inputs.slice(1)) expect(later).not.toHaveProperty('onScreen')
})

it('continues a spoken sequence in the next named app after a click', async () => {
  const f = await call('full', 'Google Chrome')
  const notes = f.mac.apps.find(app => app.name === 'Notes')!
  const textEdit = f.mac.apps.find(app => app.name === 'TextEdit')!
  notes.root.children = [{ id: 'e9100', role: 'AXButton', label: 'Packing list' }]
  textEdit.root.children = [{ id: 'e9101', role: 'AXButton', label: 'Travel plan' }]
  f.scripts.push('open Notes\nmore', 'remaining Switch to TextEdit and open Travel plan.\nc e9100\nmore', 'c e9101\nmore')

  const inputs = await f.say('Open Notes, open Packing list, then switch to TextEdit and open Travel plan.')
  expect(inputs).toHaveLength(3)
  expect(inputs[2].requestSteps).toEqual({
    completed: ['Open Notes', 'open Packing list', 'switch to TextEdit'], next: 'open Travel plan.', later: []
  })
  expect(f.mac.log.filter(action => action.cmd === 'act').map(({ do: op, app, id }) => [op, app, id])).toEqual([
    ['open_app', 'Notes', undefined], ['click', 'Notes', 'e9100'], ['open_app', 'TextEdit', undefined], ['click', 'TextEdit', 'e9101']
  ])
})

it('finishes after the template press even when the generic create control is still visible', async () => {
  const f = await call()
  const editor = f.mac.apps.find(app => app.name === 'TextEdit')!
  editor.root.children = [
    { id: 'e9100', role: 'AXButton', label: 'New document' },
    { id: 'e9101', role: 'AXButton', label: 'Sketch template' }
  ]
  f.scripts.push('open TextEdit\nmore', 'c e9101\nmore', 'c e9100\nmore')

  await f.say('Open TextEdit and start a new document from the sketch template.')
  expect(f.mac.log.filter(action => action.cmd === 'act' && action.do === 'click').map(action => action.id)).toEqual(['e9101'])
  expect(f.scripts).toEqual(['c e9100\nmore'])
})

it('stops looking when the call ends', async () => {
  const f = await call()
  await f.say('Hello.')
  f.voice.dispose()
  const looks = f.trees.length
  await sleep(300)
  expect(f.trees).toHaveLength(looks)
})

it('adds the view at the end of a request and leaves the fixed part alone', async () => {
  const bodies: { messages: { content: string }[] }[] = []
  const [model] = gateModels({ baseUrl: 'https://gate.invalid', model: GATE_MODEL_ID, key: 'test' }, async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    return new Response('data: [DONE]\n\n')
  }, ['Notes'])
  const ask = async (state: object) => {
    try { for await (const _ of model!.stream(JSON.stringify({ final: true, words: 'What does this say?', ...state }), new AbortController().signal)) { /* only the request matters */ } } catch { /* an empty reply */ }
    return bodies.at(-1)!.messages.map(m => m.content)
  }
  const [fixed, plain] = await ask({})
  const [same, seen] = await ask({ onScreen: { app: 'Notes', text: 'Call Petra' } })
  expect(same).toBe(fixed)
  expect(plain).not.toContain('onScreen')
  const tail = plain!.indexOf('"allowed"')
  expect(seen!.slice(0, tail)).toBe(plain!.slice(0, tail))
  expect(seen).toContain('"onScreen":{"app":"Notes","text":"Call Petra"}')
})
