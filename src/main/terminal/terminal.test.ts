import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TerminalManager, availableShells, shellArgs, terminalEnv } from './manager'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('terminal (real node-pty)', () => {
  it('spawns a shell in the folder, runs "echo hi", resizes, and is killed', async () => {
    const out = new Map<string, string>()
    const exits: string[] = []
    const m = new TerminalManager({ onData: (id, d) => out.set(id, (out.get(id) ?? '') + d), onExit: (id) => exits.push(id) })
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'helm-term-')))
    const t = m.create({ cwd: dir, cols: 80, rows: 24 })
    expect(t.cwd).toBe(dir)
    expect(alive(t.pid)).toBe(true)
    m.write(t.id, 'echo hi$((40+2)) && pwd\r')
    for (let i = 0; i < 60 && !(out.get(t.id) ?? '').includes('hi42'); i++) await sleep(100)
    expect(out.get(t.id)).toContain('hi42')
    expect(out.get(t.id)).toContain(dir)
    m.resize(t.id, 120, 40)
    m.write(t.id, 'echo "$COLUMNS x $LINES"\r')
    for (let i = 0; i < 40 && !(out.get(t.id) ?? '').includes('120 x 40'); i++) await sleep(100)
    expect(out.get(t.id)).toContain('120 x 40')
    expect(m.replay(t.id)).toContain('hi42')
    m.killAll()
    for (let i = 0; i < 40 && alive(t.pid); i++) await sleep(100)
    expect(alive(t.pid)).toBe(false)
    expect(m.list()).toEqual([])
  }, 20_000)

  it('a missing folder opens in home; helm secrets never reach the shell', () => {
    const env = terminalEnv({ PATH: '/bin', HOME: '/h', DEEPSEEK_GATE_TOKEN: 'x', ANTHROPIC_API_KEY: 'y', HELM_HIDDEN: '1', ELECTRON_RUN_AS_NODE: '1', LANG: 'C' })
    expect(env).toMatchObject({ PATH: '/bin', HOME: '/h', TERM: 'xterm-256color', LANG: 'C' })
    expect(Object.keys(env).some((k) => /DEEPSEEK|ANTHROPIC|HELM_|ELECTRON/.test(k))).toBe(false)
  })

  it('default shell: the user\'s login shell on Mac, PowerShell on Windows (Git Bash optional)', () => {
    const mac = availableShells({ SHELL: '/bin/zsh' }, 'darwin')
    expect(mac[0]).toMatchObject({ id: 'zsh', default: true, path: '/bin/zsh' })
    const win = availableShells({ SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\System32\\cmd.exe' }, 'win32')
    expect(win[0]).toMatchObject({ id: 'powershell', default: true })
    expect(win.map((s) => s.id)).toContain('cmd')
    expect(shellArgs('zsh')).toEqual(['-l'])
    expect(shellArgs('gitbash')).toEqual(['--login', '-i'])
  })

  /** node-pty as Windows has it, without Windows. */
  function fakePty(broken = false) {
    const calls: Record<string, unknown>[] = []
    const written: string[] = []
    const state = { say: (_d: string) => {}, end: () => {}, readersEnded: 0 }
    const spawn = (_file: string, _args: string[], opts: Record<string, unknown>) => {
      calls.push(opts)
      if (broken && opts.useConptyDll) throw new Error('Cannot find conpty.dll')
      return {
        pid: 1,
        _agent: { _conoutSocketWorker: { dispose: () => state.readersEnded++ } },
        onData: (f: (d: string) => void) => (state.say = f),
        onExit: (f: (e: { exitCode: number }) => void) => (state.end = () => f({ exitCode: 0 })),
        write: (d: string) => written.push(d),
        resize: () => {},
        kill: () => {}
      }
    }
    return { calls, written, state, loadPty: () => ({ spawn }) as unknown as typeof import('node-pty') }
  }
  const win = { platform: 'win32' as const, env: { SystemRoot: 'C:\\Windows' }, onData: () => {}, onExit: () => {} }

  it('Windows shells run on the terminal layer Tinihero brings, the only one that passes the mouse on', () => {
    const f = fakePty()
    new TerminalManager({ ...win, loadPty: f.loadPty }).create({ cols: 80, rows: 24 })
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0]).toMatchObject({ useConpty: true, useConptyDll: true })
    const mac = fakePty()
    new TerminalManager({ ...win, platform: 'darwin', loadPty: mac.loadPty }).create({ cols: 80, rows: 24 })
    expect(mac.calls[0]).not.toHaveProperty('useConptyDll')
  })

  it('without its files the shell still opens, on the layer in Windows', () => {
    const f = fakePty(true)
    const m = new TerminalManager({ ...win, loadPty: f.loadPty })
    m.create({ cols: 80, rows: 24 })
    expect(f.calls.map((c) => c.useConptyDll)).toEqual([true, undefined])
    expect(m.list()).toHaveLength(1)
  })

  it("the layer's first question is answered once and never kept; a program's own question goes to the terminal", () => {
    const f = fakePty()
    const m = new TerminalManager({ ...win, loadPty: f.loadPty })
    const { id } = m.create({ cols: 80, rows: 24 })
    f.state.say('\x1b[c\x1b[?1004hPS> ')
    expect(f.written).toEqual(['\x1b[?1;2c'])
    expect(m.replay(id)).toBe('\x1b[?1004hPS> ')
    f.state.say('\x1b[c')
    expect(f.written).toHaveLength(1)
    expect(m.replay(id)).toBe('\x1b[?1004hPS> \x1b[c')
    f.state.end()
    expect(f.state.readersEnded).toBe(1)
  })

  it('on Windows quitting can wait until the end of a closed shell is reported, but not for ever', async () => {
    const f = fakePty()
    const m = new TerminalManager({ ...win, loadPty: f.loadPty })
    m.create({ cols: 80, rows: 24 })
    m.killAll()
    expect(m.list()).toEqual([])
    expect(m.ending).toBe(true)
    let ended = false
    const waiting = m.whenEnded(5000).then(() => (ended = true))
    await sleep(20)
    expect(ended).toBe(false)
    f.state.end()
    await waiting
    expect(m.ending).toBe(false)
    m.create({ cols: 80, rows: 24 })
    m.killAll()
    await m.whenEnded(10)
    const mac = fakePty()
    const onMac = new TerminalManager({ ...win, platform: 'darwin', loadPty: mac.loadPty })
    onMac.create({ cols: 80, rows: 24 })
    expect(onMac.ending).toBe(false)
  })
})
