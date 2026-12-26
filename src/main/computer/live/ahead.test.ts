import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { expect, it, onTestFinished, vi } from 'vitest'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from '../helper'
import { ComputerService } from '../service'
import { Conversation } from './conversation'

// A model that answers when the test says so. `sent` is every request in order.
function call() {
  const mac = new FakeComputer({ live: true })
  mac.apps.push({ ...mac.apps[0]!, name: 'Maps', pid: 8123, window: 'Maps' })
  const service = new ComputerService({ helper: new InProcessHelper(mac), enabled: () => true, unavailable: () => null,
    shotsDir: '', self: { pid: 9999, bundleIds: [] }, emit() {} })
  const sent: { input: any; signal: AbortSignal; answer(text: string): void }[] = []
  const said: string[] = []
  const voice = new Conversation(service, randomUUID(), 'full', { emit() {}, say: (text: string) => said.push(text), quiet() {}, activity() {} } as never,
    { names: ['Maps', 'TextEdit'], browser: 'Google Chrome' }, { working: () => false, cancel() {}, connected: () => true, models: () => [{
      id: 'flash',
      async *stream(input: string, signal: AbortSignal) {
        let answer!: (text: string) => void
        const text = new Promise<string>((resolve, reject) => {
          answer = resolve
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
        sent.push({ input: JSON.parse(input), signal, answer })
        yield await text
      }
    }] })
  onTestFinished(() => { voice.dispose(); service.stopAll() })
  const words = (text: string, final = false) => voice.receive({ type: 'words', role: 'user', text, final })
  const opened = () => mac.log.filter(e => e.do === 'open_app').map(e => e.app)
  const whole = () => sent.filter(r => r.input.final)
  return { mac, voice, sent, whole, said, words, opened, still: () => voice.receive({ type: 'still' }) }
}

it('asks when the user goes quiet, and says and does nothing before the user\'s words are final', async () => {
  const f = call()
  f.voice.receive({ type: 'hearing' })
  await sleep(50)
  f.words('Open TextEdit please')
  f.still()
  await vi.waitFor(() => expect(f.whole()).toHaveLength(1))
  f.whole()[0]!.answer('open TextEdit\nsay Opening TextEdit.')
  await sleep(120)
  expect(f.opened()).toEqual([])
  expect(f.said).toEqual([])
  f.words('Open TextEdit, please.', true)
  await vi.waitFor(() => expect(f.opened()).toEqual(['TextEdit']))
  expect(f.said).toEqual([])
  // The answer was used: nobody asked the same thing twice.
  expect(f.whole().filter(r => !r.input.toolsUsed?.length)).toHaveLength(1)
})

it('rechecks a prepared answer when its clock context has changed', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => { vi.useRealTimers() })
  vi.setSystemTime(new Date(2026, 11, 19, 23, 59, 59))
  const f = call()
  f.words('What day is it today')
  f.still()
  await vi.waitFor(() => expect(f.whole()).toHaveLength(1))
  f.whole()[0]!.answer('say Saturday.')
  vi.setSystemTime(new Date(2026, 11, 20, 0, 0, 0))
  f.words('What day is it today?', true)
  await vi.waitFor(() => expect(f.whole()).toHaveLength(2))
  f.whole()[1]!.answer('say Sunday.')
  await vi.waitFor(() => expect(f.said).toEqual(['Sunday.']))
})

it('throws the answer away when the user goes on', async () => {
  const f = call()
  f.voice.receive({ type: 'hearing' })
  await sleep(50)
  f.words('Open TextEdit')
  f.still()
  await vi.waitFor(() => expect(f.whole()).toHaveLength(1))
  f.whole()[0]!.answer('open TextEdit\nsay Opening TextEdit.')
  await sleep(50)
  f.sent.find(r => !r.input.final)?.answer('wait')
  await sleep(20)
  f.words('Open TextEdit no wait Maps', true)
  await vi.waitFor(() => expect(f.whole()).toHaveLength(2))
  expect(f.whole()[1]!.input.words).toBe('Open TextEdit no wait Maps')
  expect(f.opened()).toEqual([])
  f.whole()[1]!.answer('open Maps\nsay Opening Maps.')
  await vi.waitFor(() => expect(f.opened()).toEqual(['Maps']))
  expect(f.said).toEqual([])
})

it('stops the early request the moment other words come', async () => {
  const f = call()
  f.words('Open TextEdit')
  f.still()
  await vi.waitFor(() => expect(f.whole()).toHaveLength(1))
  f.words('Open TextEdit and Maps')
  expect(f.whole()[0]!.signal.aborted).toBe(true)
})

it('does not let a request about the words so far hold up the whole ones', async () => {
  const f = call()
  f.voice.receive({ type: 'hearing' })
  await sleep(50)
  f.words('Could you please open TextEdit')
  await vi.waitFor(() => expect(f.sent.filter(r => !r.input.final)).toHaveLength(1))
  f.still()
  await vi.waitFor(() => expect(f.whole()).toHaveLength(1))
  f.whole()[0]!.answer('open TextEdit\nsay Opening TextEdit.')
  f.words('Could you please open TextEdit.', true)
  // The first one never answers.
  await vi.waitFor(() => expect(f.opened()).toEqual(['TextEdit']), 500)
  expect(f.sent.find(r => !r.input.final)!.signal.aborted).toBe(true)
})

it('discards an oversized early stream and asks at the commit', async () => {
  const f = call()
  f.words('What is five plus seven')
  f.still()
  await vi.waitFor(() => expect(f.whole()).toHaveLength(1))
  f.whole()[0]!.answer('say ' + 'x'.repeat(16_384))
  await sleep(20)
  expect(f.said).toEqual([])
  f.words('What is five plus seven?', true)
  await vi.waitFor(() => expect(f.whole()).toHaveLength(2))
  f.whole()[1]!.answer('say Twelve.')
  await vi.waitFor(() => expect(f.said).toEqual(['Twelve.']))
})

it.each(['Write a note about', 'so um', 'my password is marigold', 'Open a drawing app, or like, a'])('asks nothing early for "%s"', async text => {
  const f = call()
  f.words(text)
  f.still()
  await sleep(60)
  expect(f.whole()).toEqual([])
})

it('asks again when the early request broke', async () => {
  const f = call()
  f.words('Open TextEdit')
  f.still()
  await vi.waitFor(() => expect(f.whole()).toHaveLength(1))
  f.whole()[0]!.answer('')
  await sleep(30)
  f.words('Open TextEdit.', true)
  await vi.waitFor(() => expect(f.whole().length).toBeGreaterThan(1), 1000)
  f.whole().at(-1)!.answer('open TextEdit\nsay Opening TextEdit.')
  await vi.waitFor(() => expect(f.opened()).toEqual(['TextEdit']))
})

it('plays the early answer while an older request and itself fill both places', async () => {
  const f = call()
  f.words('What is the tallest tree?', true)
  await vi.waitFor(() => expect(f.whole()).toHaveLength(1))
  f.words('Open TextEdit')
  f.still()
  await vi.waitFor(() => expect(f.whole()).toHaveLength(2))
  f.whole()[1]!.answer('open TextEdit\nsay Opening TextEdit.')
  f.words('Open TextEdit.', true)
  // The older one never answers.
  await vi.waitFor(() => expect(f.opened()).toEqual(['TextEdit']), 500)
})

it.each([[false, 1], [true, 0]])('uses a row of the window the user saw while speaking (changed since: %s)', async (changes, clicks) => {
  const f = call()
  f.voice.receive({ type: 'hearing' })
  await sleep(60)
  f.words('Go back')
  f.still()
  await vi.waitFor(() => expect(f.whole()).toHaveLength(1))
  const id = /(e\d+) button: Back/.exec(f.whole()[0]!.input.onScreen.text)![1]!
  f.whole()[0]!.answer(`c ${id}\nsay Going back.`)
  if (changes) (f.mac as any).find(id).e.label = 'Delete'
  // Another look in between already shows the new label.
  await (f.voice as any).front.look()
  f.words('Go back.', true)
  await sleep(250)
  expect(f.mac.log.filter(e => e.do === 'click')).toHaveLength(clicks)
})

it('asks for a fresh answer when the page changed after the early look', async () => {
  const f = call()
  f.voice.receive({ type: 'hearing' })
  await sleep(60)
  f.words('What does the back button say?')
  f.still()
  await vi.waitFor(() => expect(f.whole()).toHaveLength(1))
  const id = /(e\d+) button: Back/.exec(f.whole()[0]!.input.onScreen.text)![1]!
  f.whole()[0]!.answer('say Back.')
  ;(f.mac as any).find(id).e.label = 'Return'
  await (f.voice as any).front.look()
  f.words('What does the back button say?', true)
  await vi.waitFor(() => expect(f.whole()).toHaveLength(2))
  expect(f.said).toEqual([])
  f.whole()[1]!.answer('say Return.')
  await vi.waitFor(() => expect(f.said).toEqual(['Return.']))
})
