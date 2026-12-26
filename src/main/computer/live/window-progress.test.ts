import { describe, expect, it } from 'vitest'
import { failing, outcomeLine, pictureLook, succeeding, treeLook, WindowProgress, type Look } from './window-progress'

// [seconds, lines, bar?]. Each look lasts until the next one, polled every 3 s.
type Scene = [number, string[], boolean?][]
function watch(scenes: Scene, until: number, title = 'Window') {
  const progress = new WindowProgress()
  for (let at = 0; at <= until; at += 3) {
    const [, lines, bar] = scenes.findLast(([from]) => from <= at)!
    const look: Look = { title, lines, ...bar && { bar } }
    const end = progress.see(look, at * 1000)
    if (end) return { ...end, at, line: outcomeLine(end.lines, end.state) }
  }
}

const shell = 'morgan@mac site %'
const build = [shell + ' npm run build', 'vite building for production']

describe('a window that ran something', () => {
  it('ends when the prompt returns, with the line that shows success', () => {
    expect(watch([[0, build], [9, [...build, '214 modules transformed', '✓ built in 8.41s', shell]]], 60))
      .toMatchObject({ state: 'finished', said: true, by: 'prompt', at: 12, line: '✓ built in 8.41s' })
  })
  it('reports a failure from the same evidence', () => {
    const end = watch([[0, build], [6, [...build, 'src/main.ts(4,2): error TS2304: Cannot find name foo', 'npm ERR! code 1', shell]]], 60)
    expect(end).toMatchObject({ state: 'failed', said: true, by: 'prompt', line: 'npm ERR! code 1' })
  })
  it('knows a prompt by the command typed behind it, whatever it looks like', () => {
    expect(watch([[0, ['mars » make', 'cc main.c']], [6, ['mars » make', 'cc main.c', 'mars »']]], 60))
      .toMatchObject({ state: 'finished', said: false, by: 'prompt' })
  })
  it('says nothing while a quiet command still runs', () => {
    expect(watch([[0, [shell + ' ./deploy.sh']], [3, [shell + ' ./deploy.sh', 'Uploading files']]], 900)).toBeUndefined()
  })
  it('ends on a server that is ready and never returns a prompt', () => {
    const run = [shell + ' npm run dev', 'starting']
    expect(watch([[0, run], [6, [...run, 'ready in 412 ms', 'Local: http://localhost:5173/']]], 60))
      .toMatchObject({ state: 'finished', by: 'words' })
  })
  it('takes no verdict from the middle of the output', () => {
    const lines = (n: number) => [...build, ...Array.from({ length: n }, (_, i) => 'compiled chunk ' + i)]
    expect(watch(Array.from({ length: 40 }, (_, i) => [i * 6, lines(i)] as Scene[number]), 220)).toBeUndefined()
  })
  it('reports what ended before the user asked', () => {
    expect(watch([[0, [...build, '✓ built in 2s', shell]]], 60)).toMatchObject({ state: 'finished', said: true, at: 3 })
  })
  it('ignores an older failure above the last command', () => {
    const before = [shell + ' npm test', '3 failed', shell + ' npm test', 'running']
    expect(watch([[0, before], [6, [...before, '12 passed', shell]]], 60)).toMatchObject({ state: 'finished', line: '12 passed' })
  })
  it('tells when a command stops to ask', () => {
    const run = [shell + ' ./setup']
    expect(watch([[0, run], [3, [...run, 'Overwrite the existing folder?']]], 90)).toMatchObject({ by: 'quiet', said: false })
  })
  it('follows a tool that keeps an input box on screen', () => {
    const chat = (s: string[]) => ['> fix the login page', ...s, '>', 'Type / for commands']
    expect(watch([[0, chat(['Working 4s'])], [3, chat(['Working 7s'])], [6, chat(['Working 12s'])],
      [9, chat(['The login page now keeps the session.'])]], 120)).toMatchObject({ by: 'quiet', at: 54 })
  })
})

describe('a window with progress', () => {
  it('ends when a moving figure completes', () => {
    const row = (s: string) => ['Downloads', 'holiday.zip', s]
    expect(watch([[0, row('12 MB of 80 MB')], [3, row('40 MB of 80 MB')], [12, row('80 MB')]], 60))
      .toMatchObject({ state: 'finished', by: 'progress', at: 18 })
  })
  it('is not fooled by a stalled figure or one whose wording changes', () => {
    expect(watch([[0, ['2 minutes left']], [3, ['1 minute left']], [6, ['50 seconds left']]], 900)).toBeUndefined()
  })
  it('reads a failed download', () => {
    expect(watch([[0, ['a.zip 20%']], [3, ['a.zip 30%']], [9, ['a.zip', 'Failed: network error']]], 60))
      .toMatchObject({ state: 'failed', said: true })
  })
  it('ends when a progress bar goes away', () => {
    expect(watch([[0, ['Exporting film'], true], [30, ['Film.mov']]], 60)).toMatchObject({ by: 'progress', at: 36 })
  })
  it('does not call a page number or a date progress', () => {
    expect(watch([[0, ['Loading']], [6, ['Page 1 of 10', '12/18/2026', 'A story about boats']]], 90)).toMatchObject({ by: 'quiet' })
  })
})

describe('a window that only changes', () => {
  it('waits for it to come to rest and says so', () => {
    expect(watch([[0, ['Loading']], [6, ['Weather', 'Sunny, 21°']]], 120)).toMatchObject({ by: 'quiet', said: false, at: 51 })
  })
  it('never ends a window that did nothing, or on a clock', () => {
    expect(watch([[0, ['Notes', 'Shopping']]], 900)).toBeUndefined()
    expect(watch(Array.from({ length: 300 }, (_, i) => [i * 3, ['Notes', '10:' + String(i % 60).padStart(2, '0')]] as Scene[number]), 890)).toBeUndefined()
  })
  it('does not take a link for a prompt', () => {
    expect(watch([[0, ['Loading']], [3, ['Results', 'Next >']]], 30)).toBeUndefined()
  })
})

it('weighs wording, not file names or counts of nothing', () => {
  for (const line of ['0 errors', 'no failures', 'errors: 0', 'src/errors.ts', 'Compiling error.rs']) expect(failing(line), line).toBe(false)
  for (const line of ['ValueError: bad input', 'zsh: command not found: foo', 'exited with code 2', '1 failed, 20 passed']) expect(failing(line), line).toBe(true)
  for (const line of ['added 214 packages in 9s', 'Listening on port 3000', '✓ built']) expect(succeeding(line), line).toBe(true)
})

it('reads controls as lines and notices a field that was cut short', () => {
  const tree = ['Term · window "a"', 'e1 textarea = "' + 'morgan % ls\\nfile '.repeat(8) + '…" focused', 'e2 progress = 0.40', 'e3 text "Saving"', 'e4 password "x" (password field)'].join('\n')
  const look = treeLook('a', tree)
  expect(look).toMatchObject({ clipped: true, bar: true })
  expect(look.lines.at(-1)).toBe('Saving')
  expect(treeLook('a', 'x\ne2 progress = 1').bar).toBeUndefined()
})

it('puts recognised words back in reading order', () => {
  const box = (text: string, x: number, y: number) => ({ text, x, y, w: 40, h: 12 })
  expect(pictureLook('t', [box('second', 0, 40), box('build', 60, 2), box('npm run', 0, 0)]).lines).toEqual(['npm run build', 'second'])
})
