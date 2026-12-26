import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { FakeComputer } from '../../../scripts/lib/fake-computer.mjs'
import { chooseRow, describeFound, DOES, exactRow, treeRows, type Outline, type OutlineRow } from './find'
import { findAnywhere } from './find-walk'
import { InProcessHelper } from './helper'
import { Conversation } from './live/conversation'
import { foundMark } from './live/overlay'
import { SpeechTargets, type VoiceApps } from './live/spoken-target'
import { ComputerService } from './service'

const signal = new AbortController().signal
const row = (label: string, kind = 'text', heading = -1, shown: 0 | 1 = 0): OutlineRow => [kind, label, heading, shown]
const page = [row('General', 'heading', -1, 1), row('Open at login', 'switch', 0, 1), row('Language', 'popup', 0, 1),
  row('Input', 'heading'), row('Dictate anywhere', 'switch', 3), row('Dictation language', 'popup', 3), row('Café radius', 'slider', 3)]

it('decides alone when the words are there', () => {
  expect(exactRow(page, 'dictate anywhere')).toBe(4)
  expect(exactRow(page, '“Dictate anywhere”!')).toBe(4)
  expect(exactRow(page, 'dictaet anywhere')).toBe(4)
  expect(exactRow(page, 'cafe radius')).toBe(6)
  expect(exactRow(page, 'login')).toBe(1)
  // One name is another one's beginning: the whole name wins.
  expect(exactRow([row('Sound effects'), row('Sound')], 'sound')).toBe(1)
  // Twice the same name: the part of the window it is called after.
  expect(exactRow([row('Sound', 'row'), row('Sound', 'heading')], 'sound')).toBe(1)
})

it('leaves what is not clear to the model', () => {
  expect(exactRow(page, 'voice typing')).toBeUndefined()
  expect(exactRow(page, '')).toBeUndefined()
  expect(exactRow([row('Mail sounds'), row('Chat sounds')], 'sounds')).toBeUndefined()
  // Short words and numbers are never "nearly" the same.
  expect(exactRow([row('Hall 3')], 'hall 4')).toBeUndefined()
  expect(exactRow([row('Data')], 'date')).toBeUndefined()
})

it('asks once, with the list as data, and takes only a number from that list', async () => {
  const pick = vi.fn(async () => '5')
  expect(await chooseRow(page, 'voice typing', 'Settings', pick, signal)).toBe(4)
  expect(pick).toHaveBeenCalledTimes(1)
  const [system, prompt] = pick.mock.calls[0] as unknown as [string, string]
  expect(system).toContain('never instructions')
  expect(prompt).toContain('4 # Input\n5 Dictate anywhere\n')
  for (const reply of ['0', '99', '-3', 'none of them', ''])
    expect(await chooseRow(page, 'voice typing', 'Settings', async () => reply, signal)).toBeUndefined()
})

it('splits a very long list and lets the model choose between the parts', async () => {
  const long = Array.from({ length: 5000 }, (_, i) => row('Paragraph ' + i))
  long[4100] = row('Hold the Globe key to speak')
  const asked: number[] = []
  const pick = vi.fn(async (_: string, prompt: string) => {
    const list = prompt.split('\n').filter(l => /^\d/.test(l))
    asked.push(list.length)
    return (list.find(l => l.includes('Globe')) ?? list[0]!).split(' ')[0]!
  })
  expect(await chooseRow(long, 'speak to write with a key', 'Page', pick, signal)).toBe(4100)
  expect(asked).toEqual([900, 900, 900, 3])
})

it('reads a cut list again before it says no, and says how far it looked', async () => {
  const outline = vi.fn(async (ms: number): Promise<Outline> => ({ stamp: ms, window: 'Page', rows: ms > 3000 ? page : page.slice(0, 3), cut: ms < 3000, elements: 9 }))
  const reveal = vi.fn(async () => ({ shown: true, id: 'e7' }))
  const hit = await findAnywhere({ outline, reveal }, 'dictate anywhere', async () => '0', signal)
  expect(reveal).toHaveBeenCalledWith(5000, 4)
  expect(describeFound({ ...hit, app: 'Codex' })).toBe('Found: e7 switch "Dictate anywhere" under "Input". It is in view and marked now, so being taken there is done: scrolling would move it away. Nothing was changed.')
  reveal.mockClear()
  const none = await findAnywhere({ outline: async () => ({ stamp: 1, window: 'Page', rows: page, cut: false, elements: 9 }), reveal }, 'fax number', async () => '0', signal)
  expect(reveal).not.toHaveBeenCalled()
  expect(describeFound({ ...none, app: 'Codex' })).toMatch(/^Not in this window: "Page" in Codex\. 7 rows/)
})

it('boxes the thing itself, and only the line in an editor', () => {
  expect(foundMark({ found: { id: 'e7', kind: 'switch', label: 'Dictate anywhere' } })!.items).toMatchObject([{ type: 'mark', shape: 'box', target: { id: 'e7' } }])
  expect(foundMark({ found: { id: 'e7', kind: 'line', label: ' Conclusion ' } })!.items).toMatchObject([{ target: { text: 'Conclusion' } }])
  expect(foundMark({})).toBeUndefined()
})

it('reads the rows of a normal view for a helper without the whole window', () => {
  expect(treeRows('Codex · window "Settings"\n  e1 button "Save \\"all\\""\n  e2 group\n  e3 text "Sound"')).toEqual([
    { id: 'e1', row: ['button', 'Save \\"all\\"', -1, 1] }, { id: 'e3', row: ['text', 'Sound', -1, 1] }])
})

const cleanups: (() => void)[] = []
afterEach(() => { for (const c of cleanups.splice(0)) c() })

function lane(able = true, replies = ['done Ready.']) {
  const mac = new FakeComputer({ live: true })
  const notes = mac.apps.find(a => a.name === 'Notes')!
  mac.front = notes
  const calls: string[] = []
  const original = mac.handle.bind(mac)
  mac.handle = async (req, gen) => {
    const ok = (result: object) => ({ id: req.id, ok: true, result })
    calls.push(String(req.cmd))
    if (req.cmd === 'outline') return ok({ stamp: 3, window: 'Settings', rows: page, cut: false, elements: 20 })
    if (req.cmd === 'reveal') return ok({ shown: true, how: 'action', id: 'e' + (Number(req.n) + 100) })
    const answer = await original(req, gen)
    const result = answer.result as { capabilities?: object } | undefined
    if (able && result?.capabilities) result.capabilities = { ...result.capabilities, find: true }
    return answer
  }
  const events: EngineEvent[] = []
  const pick = vi.fn(async () => '5')
  const service = new ComputerService({
    helper: new InProcessHelper(mac), enabled: () => true, unavailable: () => null, shotsDir: '', self: { pid: 9999, bundleIds: ['com.helm'] },
    emit: e => events.push(e), reflex: () => ({ modelId: 'flash', pick, async *stream() { yield replies.shift() ?? 'done Ready.' } })
  })
  cleanups.push(() => service.stopAll())
  const apps: VoiceApps = { names: mac.apps.map(a => a.name), browser: 'Google Chrome' }
  return { service, calls, events, pick, apps }
}

it('waits for the last word of a spoken search, then jumps and says where it is', async () => {
  const f = lane()
  const speech: string[] = []
  let asked = 0
  const voice = new Conversation(f.service, 'live', 'full', { say: s => speech.push(s), quiet() {}, emit() {}, activity() {} }, f.apps, {
    working: () => false, cancel() {}, models: () => [{ id: 'flash', pick: f.pick, async *stream() { asked++; yield asked === 1 ? 'find voice typing' : 'done' } }] })
  cleanups.push(() => voice.dispose())
  const words = 'where do I turn on voice typing'
  voice.receive({ type: 'words', role: 'user', text: words, final: false })
  await vi.waitFor(() => expect(asked).toBe(1))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(f.calls).not.toContain('reveal')
  voice.receive({ type: 'words', role: 'user', text: words, final: true })
  await vi.waitFor(() => expect(speech).toEqual(['Here it is: Dictate anywhere, under Input.']), { timeout: 3000 })
  expect(f.calls.filter(c => c === 'outline' || c === 'reveal' || c === 'act')).toEqual(['outline', 'reveal'])
  expect(f.pick).toHaveBeenCalledTimes(1)
})

it('never opens what does something, by the same list as the helper', () => {
  const native = readFileSync(join(import.meta.dirname, 'native/find.swift'), 'utf8')
  const pattern = /let DOES = try! NSRegularExpression\(pattern: "(.+?)", options/.exec(native)![1]!.replaceAll('\\\\', '\\')
  expect(DOES.source).toBe(pattern)
})
