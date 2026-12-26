import { expect, it, vi } from 'vitest'
import { aheadPrompt, locate, SecondHead, type Thinker } from './second-head'

const tree = [
  'App Chat', ' e1 button "Back"', ' e2 row "Mira"', '  e3 text "Mira"', ' e4 image "Photo"', ' e5 text "see this"',
  ' e6 image "Photo"', ' e7 textfield "Message…"', ' e8 button "Send photo"'
].join('\n')
const never = new AbortController().signal
function head(...rounds: (string[] | Error)[]) {
  const asked: string[] = []
  const signals: AbortSignal[] = []
  const thinker: Thinker = {
    async *say(text, signal) {
      asked.push(text)
      signals.push(signal)
      const parts = rounds.shift() ?? []
      if (parts instanceof Error) throw parts
      for (const part of parts) { await Promise.resolve(); yield part }
    }, close() {}
  }
  const second = new SecondHead(thinker)
  second.ask('one')
  return { second, asked, signals }
}

it('finds the one thing with a label and never guesses between several', () => {
  expect(locate('c "back"', tree)).toBe('c e1')
  // The row, not the words inside it.
  expect(locate('c "Mira"', tree)).toBe('c e2')
  expect(locate('c "Photo"', tree)).toBeUndefined()
  expect(locate('c "Photo" #2', tree)).toBe('c e6')
  expect(locate('d "Photo" #-1', tree)).toBe('d e6')
  expect(locate('c "Photo" #3', tree)).toBeUndefined()
  expect(locate('c "Archive"', tree)).toBeUndefined()
  expect(locate('t@"Message" hello "you"', tree)).toBe('t@e7 hello "you"')
  // Only a field can be typed into.
  expect(locate('t@"Back" hello', tree)).toBeUndefined()
  // It sees no IDs, so one it writes is made up.
  expect(locate('c e1', tree)).toBeUndefined()
  expect(locate('k cmd+n', tree)).toBe('k cmd+n')
})

it('hands over each step while the rest is still being written', async () => {
  let more!: () => void
  const second = new SecondHead({ async *say() {
    yield 'open Cha'
    yield 't\nc "Mi'
    await new Promise<void>(resolve => { more = resolve })
    yield 'ra"\nsay The last photo is from Monday.'
  }, close() {} })
  second.ask('x')
  expect(await second.next(never, tree)).toEqual({ kind: 'step', line: 'open Chat' })
  const next = second.next(never, tree)
  await vi.waitFor(() => expect(more).toBeTypeOf('function'))
  more()
  expect(await next).toEqual({ kind: 'step', line: 'c e2' })
  expect(await second.next(never, tree)).toEqual({ kind: 'say', text: 'The last photo is from Monday.' })
})

it('asks for a fresh look when its steps run out, do not fit or make no sense', async () => {
  for (const lines of [['more'], ['c "Archive"\nc "Back"\ndone'], ['Sure, here are the steps:\nc "Back"'], ['stop'], ['handoff'], ['cancel 1'], []]) {
    const { second } = head(lines)
    expect((await second.next(never, tree))?.kind, lines.join()).toBe('look')
    // Nothing of a plan that no longer fits runs later.
    expect((await second.next(never, tree))?.kind).toBe('look')
  }
})

it('gives up after eight rounds or a failure, so the chat can take over', async () => {
  expect(await head(Error('gone')).second.next(never, tree)).toBeUndefined()
  const { second } = head(...Array.from({ length: 8 }, () => ['more']))
  for (let i = 1; i < 8; i++) {
    expect(await second.next(never, tree)).toMatchObject({ kind: 'look' })
    second.ask('again')
  }
  expect(await second.next(never, tree)).toBeUndefined()
})

it('drops the old round when a new one starts, and everything when cancelled', async () => {
  const { second, signals } = head(['c "Back"\n'], ['k cmd+n\ndone'])
  second.ask('two')
  expect(signals[0]!.aborted).toBe(true)
  expect(await second.next(never, tree)).toEqual({ kind: 'step', line: 'k cmd+n' })
  second.close()
  expect(signals[1]!.aborted).toBe(true)
})

it('gets the same state as the fast model, without IDs or hints made for that one', () => {
  const text = aheadPrompt(JSON.stringify({
    words: 'Open the last photo from Mira', window: 'App Chat\ne2 row "Mira"\n[already activated] button "Back"', app: 'Chat',
    next: 'Use visible IDs.', dispatched: ['Opened Chat'], phrasing: 2, recent: [{ words: 'Hello' }]
  }), ['Chat'])
  const state = JSON.parse(text.slice(text.lastIndexOf('\n') + 1))
  expect(state).toEqual({ apps: ['Chat'], recent: [{ words: 'Hello' }], app: 'Chat',
    window: 'App Chat\nrow "Mira"\nbutton "Back"', completed: ['Opened Chat'], request: 'Open the last photo from Mira' })
})

it('keeps password-page text and click details from the picked model', () => {
  const state = {
    words: 'Can you help me sign in?', app: 'Safari', window: 'private heading',
    lastTabs: { title: 'private tab' }, completed: ['private choice'],
    stillToDo: 'private next field', result: 'private click result'
  }
  const fromRead = aheadPrompt(JSON.stringify(state), ['Safari'], 'Safari has a password field')
  const fromFront = aheadPrompt(JSON.stringify({ ...state, onScreen: { private: true } }), ['Safari'])
  for (const prompt of [fromRead, fromFront]) {
    expect(prompt).not.toContain('private ')
    expect(prompt).toContain(state.words)
  }
})
