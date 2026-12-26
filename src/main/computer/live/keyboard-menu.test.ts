import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node-pty'
import { expect, it, vi } from 'vitest'
import { positionedText } from '../window-reader'
import { chooseKeyboard, verifyKeyboardChange, type KeyboardView } from './keyboard-menu'

function screen(lines: string[]) {
  return {
    front: 'Terminal',
    tree: '',
    spots: new Map<string, { x: number; y: number; label: string }>(lines.flatMap((line, i) => line.startsWith('> ')
      ? [[`arrow${i}`, { x: 5, y: 20 * i, label: '>' }], [`p${i}`, { x: 25, y: 20 * i, label: line.slice(2) }]] as const
      : [[`p${i}`, { x: 25, y: 20 * i, label: line }]] as const))
  }
}

function menu(options: string[], initial: number, done = 'Ready for the next command.') {
  let active = initial
  let accepted: string | undefined
  const reads: string[] = []
  const host = {
    signal: new AbortController().signal,
    async read() {
      const optionsShown = options.map((line, i) => (i === active ? '> ' : '') + line)
      reads.push(accepted ?? options[active]!)
      return screen(accepted && done ? [done] : ['Choose a setting', ...optionsShown, 'Enter to confirm'])
    },
    key: vi.fn(async (key: string, repeat = 1) => {
      if (key === 'return') accepted = options[active]
      else active = Math.max(0, Math.min(options.length - 1, active + (key === 'up' ? -repeat : repeat)))
    })
  }
  return { host: host as typeof host & KeyboardView, reads, result: () => accepted }
}

it.each([
  { options: ['No', 'Yes'], start: 0, target: 'Yes', expected: 'Yes' },
  { options: ['Yes', 'No'], start: 0, target: 'No', expected: 'No' },
  { options: ['1. Local', '2. SSH', '3. HTTPS'], start: 0, target: '3', expected: '3. HTTPS' },
  { options: ['1) Rebase', '2) Merge', '3) Cancel'], start: 2, target: 'Rebase', expected: '1) Rebase' },
  { options: ['Install for all users', 'Install for this user only'], start: 0, target: 'this user only', expected: 'Install for this user only' },
  { options: ['Discard local changes', 'Keep local changes'], start: 1, target: 'Keep local changes', expected: 'Keep local changes' },
  { options: ['Continue setup', 'Review the configuration'], start: 0, target: 'Review', expected: 'Review the configuration' },
  { options: ['Use the default location', 'Choose a different location'], start: 1, target: 'default location', expected: 'Use the default location' }
])('verifies the marker before selecting $expected', async ({ options, start, target, expected }) => {
  const { host, reads, result } = menu(options, start)
  await chooseKeyboard(host, target)
  expect(result()).toBe(expected)
  expect(reads.at(-2)).toBe(expected)
  expect(host.key).toHaveBeenLastCalledWith('return')
})

it('holds the choice when approval is denied, the marker is absent, or the choice is ambiguous', async () => {
  const denied = menu(['Keep', 'Remove'], 0).host
  denied.authorize = async () => false
  await expect(chooseKeyboard(denied, 'Remove')).rejects.toThrow('unchanged')
  const ambiguous = menu(['View this file', 'View the folder'], 0).host
  await expect(chooseKeyboard(ambiguous, 'View')).rejects.toThrow('one matching choice')
  const absent = menu([], 0).host
  await expect(chooseKeyboard(absent, 'View')).rejects.toThrow('selection marker')
  for (const host of [denied, ambiguous, absent]) expect(host.key).not.toHaveBeenCalled()
})

it('reports unchanged output after two reads without sending Enter again', async () => {
  const { host } = menu(['Cancel', 'Keep'], 1, '')
  await expect(chooseKeyboard(host, 'Keep')).rejects.toThrow('still didn’t confirm')
  expect(host.key.mock.calls.filter(([key]) => key === 'return')).toHaveLength(1)
})

it('uses a terminal’s accessible text value when the window publishes it', async () => {
  const host = { signal: new AbortController().signal, read: vi.fn(), key: vi.fn() }
  const view = (value: string) => ({ front: 'Terminal', tree: 'e1 textarea "Screen" = ' + JSON.stringify(value) + ' focused' })
  host.read.mockResolvedValueOnce(view('> No, exit\n  Yes, continue'))
    .mockResolvedValueOnce(view('  No, exit\n> Yes, continue')).mockResolvedValueOnce(view('Files loaded.'))
  await expect(chooseKeyboard(host, 'Yes')).resolves.toMatchObject({ label: 'Yes, continue' })
  expect(host.key.mock.calls).toEqual([['down', 1], ['return']])
})

it('uses a real terminal marker and ignores the earlier shell prompt', async () => {
  const view = (options: string) => ({
    front: 'WezTerm',
    tree: 'p1 textarea = ' + JSON.stringify('❯ claude\n\n Trust this folder?\n\n' + options)
  })
  const host = { signal: new AbortController().signal, read: vi.fn(), key: vi.fn() }
  host.read.mockResolvedValueOnce(view(' ❯ No, exit\n   Yes, I trust this folder'))
    .mockResolvedValueOnce(view('   No, exit\n ❯ Yes, I trust this folder'))
    .mockResolvedValueOnce(view('Ready.'))
  await expect(chooseKeyboard(host, 'trust')).resolves.toMatchObject({ label: 'Yes, I trust this folder' })
  expect(host.key.mock.calls).toEqual([['down', 1], ['return']])
})

it.each([')', '•', '>'])('verifies a pictured menu whose selection reads as %s', async sign => {
  const view = (active: number) => ({
    front: 'WezTerm', tree: '',
    spots: positionedText([
      { text: '❯ claude', x: 22, y: 30, w: 100, h: 21 },
      { text: 'Trust this folder?', x: 38, y: 189, w: 298, h: 23 },
      { text: active === 0 ? sign + ' No, exit' : 'No, exit', x: active === 0 ? 41 : 72, y: 429, w: 162, h: 27 },
      { text: active === 1 ? sign + ' Yes, I tnust this folder' : 'Yes, I tnust this folder', x: active === 1 ? 41 : 71, y: 469, w: 401, h: 27 },
      { text: 'enter to confirm', x: 39, y: 548, w: 265, h: 23 }
    ]).spots
  })
  const host = { signal: new AbortController().signal, read: vi.fn(), key: vi.fn() }
  host.read.mockResolvedValueOnce(view(0)).mockResolvedValueOnce(view(1)).mockResolvedValueOnce(screen(['Ready.']))
  await expect(chooseKeyboard(host, 'trust')).resolves.toMatchObject({ label: 'Yes, I tnust this folder' })
  expect(host.key.mock.calls).toEqual([['down', 1], ['return']])

  host.key.mockClear()
  host.read.mockResolvedValue(view(0))
  await expect(chooseKeyboard(host, 'trust')).rejects.toThrow('couldn’t confirm')
  expect(host.key.mock.calls).toEqual([['down', 1]])
})

it.each(['$ git status', '$ ls', '$ printf ready', '$ cd /tmp'])('reads ordinary text around %s', async line => {
  const host = { signal: new AbortController().signal, read: vi.fn(), key: vi.fn() }
  host.read.mockResolvedValueOnce(screen(['$'])).mockResolvedValueOnce(screen([line]))
  await verifyKeyboardChange(host, host.key, line.slice(2))
  expect(host.read).toHaveBeenCalledTimes(2)
  expect(host.key).toHaveBeenCalledTimes(1)
})

it('leaves a private field untouched', async () => {
  const host = { signal: new AbortController().signal, read: async () => screen(['Enter your password:']), key: vi.fn() }
  await expect(verifyKeyboardChange(host, host.key)).rejects.toThrow('private field')
  expect(host.key).not.toHaveBeenCalled()
})

it('chooses trust in the real fake-tui over a private pty', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'helm-keyboard-menu-'))
  const log = join(dir, 'keys.log')
  const script = fileURLToPath(new URL('../../../../scripts/lib/fake-tui.mjs', import.meta.url))
  const terminal = spawn(process.execPath, [script, 'trust', log], {
    cols: 80, rows: 24, cwd: dir, env: { TERM: 'xterm-256color' }
  })
  let output = ''
  const data = terminal.onData(chunk => { output += chunk })
  try {
    const host: KeyboardView = {
      signal: AbortSignal.timeout(2000),
      async read() {
        while (!/Enter to confirm|CHOSE:/.test(output.slice(output.lastIndexOf('\x1b[2J')))) await sleep(5, undefined, { signal: host.signal })
        return screen(output.split('\x1b[2J\x1b[H').at(-1)!.split(/\r?\n/).map(line => line.trim()).filter(Boolean))
      },
      async key(key) {
        const checkpoint = output.length
        terminal.write(key === 'down' ? '\x1b[B' : key === 'up' ? '\x1b[A' : '\r')
        while (output.length === checkpoint) await sleep(5, undefined, { signal: host.signal })
      }
    }
    const choice = await chooseKeyboard(host, 'trust')
    expect(choice.label).toBe('Yes, I trust this folder')
    await expect(chooseKeyboard(host, 'trust', choice)).resolves.toEqual(choice)
    expect(await readFile(log, 'utf8')).toBe('1b 5b 42\n0d\n')
  } finally {
    data.dispose()
    try { terminal.kill() } catch { /* the program already quit */ }
    await rm(dir, { recursive: true, force: true })
  }
})
