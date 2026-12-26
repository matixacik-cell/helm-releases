import { access, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { TerminalRuns } from './terminal-run'

// `deaf` = a folder watch that reports nothing, as macOS does while another watch opens or closes.
const watching = vi.hoisted(() => ({ deaf: false }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const watch = (path: string, options: object, listener: (event: string, file: string | null) => void) =>
    fs.watch(path, options, (event, file) => { if (!watching.deaf) listener(event, file as string | null) })
  return { ...fs, default: { ...fs, watch }, watch }
})
// Only a backstop: a busy Mac may answer late, an idle one answers in milliseconds.
const LIMIT = 10_000
afterEach(() => { watching.deaf = false })

it('waits for the shell start and exit events and reserves only its own window', async () => {
  const runs = new TerminalRuns()
  const window = { app: 'Terminal', id: 'one' }
  const run = await runs.prepare(window, "printf '%s' 'a;b'")
  const script = run.input.slice(2)
  const dir = join(script, '..')
  const staging = join(dir, 'status.tmp'), status = join(dir, 'status'), marker = join(dir, 'started')
  try {
    const body = await readFile(script!, 'utf8')
    expect(body).toContain('builtin eval -- ')
    expect(body).not.toMatch(/\btrap\b|\bumask\b/)
    await expect(runs.prepare(window, 'date')).rejects.toThrow('already running')
    const other = await runs.prepare({ ...window, id: 'two' }, 'date')
    other.abandon()
    const done = vi.fn()
    void run.finished.then(done)
    await writeFile(marker!, '')
    await expect(run.started).resolves.toBe(true)
    expect(done).not.toHaveBeenCalled()
    await writeFile(staging!, '17\n')
    await rename(staging!, status!)
    await expect(run.finished).resolves.toBe(17)
    expect(done).toHaveBeenCalledExactlyOnceWith(17)
    const next = await runs.prepare(window, 'date')
    next.abandon()
  } finally { run.abandon() }
  await vi.waitFor(() => expect(access(script!)).rejects.toMatchObject({ code: 'ENOENT' }), { timeout: LIMIT })
})

it('still hears a command start and end when the folder watch reports nothing', async () => {
  watching.deaf = true
  const run = await new TerminalRuns().prepare({ app: 'Terminal', id: 'one' }, 'date')
  const dir = join(run.input.slice(2), '..')
  try {
    await writeFile(join(dir, 'started'), '')
    await expect(run.started).resolves.toBe(true)
    await writeFile(join(dir, 'status'), '3\n')
    await expect(run.finished).resolves.toBe(3)
  } finally { run.abandon() }
}, 30_000)

it('discards an unsent invocation and resolves both listeners', async () => {
  const runs = new TerminalRuns()
  const run = await runs.prepare({ app: 'Terminal', id: 'one' }, 'pwd')
  run.abandon()
  await expect(run.started).resolves.toBe(false)
  await expect(run.finished).resolves.toBeUndefined()
})

it.runIf(process.platform === 'darwin').each(['bash', 'zsh'])('runs in the existing interactive %s session', async shell => {
  const dir = await mkdtemp(join(tmpdir(), 'helm-shell-test-'))
  const rc = join(dir, '.zshrc')
  const quote = (path: string) => "'" + path.replaceAll("'", "'\\''") + "'"
  const prompt = 'helm-shell-test> '
  await writeFile(rc, [
    'PS1=' + quote(prompt),
    'HISTFILE=' + quote(join(dir, 'history')),
    'umask 027',
    "trap ':' USR1",
    "alias daily='printf DAIL-%s\\\\n ALIAS'",
    'daily_fn() { printf "DAILY-FUNCTION\\n"; }'
  ].join('\n') + '\n')
  const { spawn } = await import('node-pty')
  const terminal = spawn('/bin/' + shell, shell === 'bash' ? ['--noprofile', '--rcfile', rc, '-i'] : ['-d', '-i'], {
    name: 'dumb', cols: 120, rows: 24, cwd: dir,
    env: { ZDOTDIR: dir, HISTFILE: join(dir, 'history'), TERM: 'dumb', PATH: '/usr/bin:/bin' }
  })
  const runs = new TerminalRuns()
  const window = { app: 'Simulated Terminal', id: shell }
  const live = new Set<Awaited<ReturnType<TerminalRuns['prepare']>>>()
  let output = ''
  terminal.onData(chunk => { output += chunk })
  const received = <T>(event: Promise<T>) => Promise.race([event, sleep(LIMIT, undefined, { ref: false }).then(() => {
    throw Error('The test shell did not acknowledge the command. ' + output.slice(-500))
  })])
  const atPrompt = async (after: number) => vi.waitFor(() => expect(output.slice(after)).toContain(prompt), { interval: 10, timeout: LIMIT })
  const send = (text: string) => { const at = output.length; terminal.write(text + '\r'); return at }
  const start = async (command: string) => {
    const run = await runs.prepare(window, command)
    live.add(run)
    const probe = send(run.detect!.input)
    await expect(received(run.detect!.shell)).resolves.toBe(shell)
    await atPrompt(probe)
    const at = send(run.input)
    await expect(received(run.started)).resolves.toBe(true)
    return { run, at }
  }
  const run = async (command: string, code = 0) => {
    const { run, at } = await start(command)
    await expect(received(run.finished)).resolves.toBe(code)
    await atPrompt(at)
    live.delete(run)
    return output.slice(at).replaceAll('\r', '')
  }
  try {
    await atPrompt(0)
    const snapshot = (name: string) => '{ umask; trap; ' + (shell === 'bash' ? 'set +o' : 'setopt') + '; } > ' + quote(join(dir, name))
    await atPrompt(send(snapshot('before')))
    await run('cd /private/tmp')
    expect(await run('pwd')).toMatch(/\n\/private\/tmp\n/)
    await run('export HELM_TEST_SHELL_VALUE="saved in the interactive shell"')
    expect(await run('echo "$HELM_TEST_SHELL_VALUE"')).toContain('\nsaved in the interactive shell\n')
    expect(await run('daily')).toContain('\nDAIL-ALIAS\n')
    expect(await run('daily_fn')).toContain('\nDAILY-FUNCTION\n')
    expect(await run("printf '%s\\n' \"A&B's\n\\$HOME\"")).toContain("\nA&B's\n$HOME\n")
    const failed = await start('(exit 17)')
    await expect(received(failed.run.finished)).resolves.toBe(17)
    await atPrompt(failed.at)
    const prior = send('printf "<exit %s>\\n" "$?"')
    await atPrompt(prior)
    expect(output.slice(prior)).toMatch(/\n<exit 17>\r?\n/)
    const history = send(shell === 'bash' ? 'history' : 'fc -l -40')
    await atPrompt(history)
    expect(output.slice(history)).toMatch(/\d+\s+cd \/private\/tmp/)
    await atPrompt(send(snapshot('after')))
    expect(await readFile(join(dir, 'after'), 'utf8')).toBe(await readFile(join(dir, 'before'), 'utf8'))
    const interrupted = await start('/bin/sleep 20')
    await vi.waitFor(() => expect(output.slice(interrupted.at)).toMatch(/\n\/bin\/sleep 20\r?\n/), { timeout: LIMIT })
    await sleep(30)
    terminal.write('\x03')
    await atPrompt(interrupted.at)
    expect(await Promise.race([interrupted.run.finished, sleep(100, undefined)])).not.toBe(0)
  } finally {
    for (const run of live) run.abandon()
    terminal.kill()
    await rm(dir, { recursive: true, force: true })
  }
}, 60_000)
