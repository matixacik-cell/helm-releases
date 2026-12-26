import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, describe, expect, it } from 'vitest'
import { helmToolsName } from '../native-tools'
import { NativeProcs } from './native-procs'
import { parseCim, programName, displayCommand, backgroundOf } from './processes'

const binary = join(process.cwd(), 'native', 'helm-tools', 'target', 'release', helmToolsName())

/** A stand-in for the helper: the test decides what it answers. */
function fake() {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams & { sent: Record<string, unknown>[] }
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  child.sent = []
  Object.assign(child, { stdin, stdout, stderr: new PassThrough(), kill: () => true })
  stdin.setEncoding('utf8')
  stdin.on('data', (l: string) => child.sent.push(JSON.parse(l)))
  return { child, stdout, reply: (o: unknown) => stdout.write(`${typeof o === 'string' ? o : JSON.stringify(o)}\n`) }
}

describe('talking to the helper', () => {
  const settle = () => new Promise((r) => setTimeout(r, 5))

  it('no binary: the old way, and nothing is started', async () => {
    let started = 0
    const n = new NativeProcs(() => undefined, (() => (started++, fake().child)) as never)
    expect(await n.table()).toBeNull()
    expect(await n.killTree(1, 2)).toBeNull()
    expect(started).toBe(0)
  })
  it('one helper answers many questions, matched by id', async () => {
    const f = fake()
    let started = 0
    const n = new NativeProcs(() => '/x', (() => (started++, f.child)) as never)
    const a = n.table()
    const b = n.killTree(10, 11)
    await settle()
    expect(started).toBe(1)
    expect(f.child.sent).toEqual([{ op: 'table', id: 1 }, { op: 'kill_tree', root: 10, pid: 11, id: 2 }])
    f.reply({ id: 2, killed: true })
    f.reply({ id: 1, rows: [{ pid: 5, ppid: 1, command: 'x' }] })
    expect(await a).toEqual([{ pid: 5, ppid: 1, command: 'x' }])
    expect(await b).toBe(true)
  })
  it('an answer cut across chunks and noise on the line are handled', async () => {
    const f = fake()
    const n = new NativeProcs(() => '/x', (() => f.child) as never)
    const a = n.killTree(1, 2)
    await settle()
    f.stdout.write('garbage\n{"id":1,')
    await settle()
    f.stdout.write('"killed":false}\n')
    expect(await a).toBe(false)
  })
  it('a "no" is an answer; an error is not', async () => {
    const f = fake()
    const n = new NativeProcs(() => '/x', (() => f.child) as never)
    const a = n.killTree(1, 2)
    await settle()
    f.reply({ id: 1, error: 'bad request' })
    expect(await a).toBeNull()
  })
  it('the helper dying: the old way now, another try later', async () => {
    let now = 1000
    const f = fake()
    const g = fake()
    const made = [f.child, g.child]
    const n = new NativeProcs(() => '/x', (() => made.shift()) as never, 5_000, () => now)
    const a = n.table()
    await settle()
    f.child.emit('exit', 1)
    expect(await a).toBeNull()
    expect(await n.table()).toBeNull()
    now += 30_001
    const b = n.table()
    await settle()
    g.reply({ id: g.child.sent[0]!.id, rows: [] })
    expect(await b).toEqual([])
  })
  it('a helper that cannot start: the old way', async () => {
    const n = new NativeProcs(() => '/x', (() => { throw new Error('ENOENT') }) as never)
    expect(await n.table()).toBeNull()
  })
  it('a helper that does not answer in time: the old way', async () => {
    const f = fake()
    const n = new NativeProcs(() => '/x', (() => f.child) as never, 10)
    expect(await n.table()).toBeNull()
  })
  it('stop closes its input, so the helper ends', async () => {
    const f = fake()
    const n = new NativeProcs(() => '/x', (() => f.child) as never)
    const a = n.table()
    await settle()
    const ended = new Promise((r) => f.child.stdin.once('finish', r))
    n.stop()
    expect(await a).toBeNull()
    await ended
    expect(await n.table()).toBeNull()
  })
})

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function until(check: () => boolean, ms = 6000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return check()
}

describe.skipIf(!existsSync(binary))('the real helper', () => {
  const n = new NativeProcs(() => binary)
  afterAll(() => n.stop())
  const script = `const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(c.pid);setInterval(()=>{},1000)`
  function tree(extra: string[] = []) {
    const child = spawn(process.execPath, ['-e', script, ...extra], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    const grandchild = new Promise<number>((r) => child.stdout.once('data', (d) => r(Number(String(d).trim()))))
    return { child, grandchild }
  }

  it('lists this process and its parent', async () => {
    const rows = (await n.table())!
    const me = rows.find((r) => r.pid === process.pid)!
    expect(me.ppid).toBe(process.ppid)
    expect(me.command.toLowerCase()).toContain('node')
    expect(Math.abs(Date.now() - me.startedAt!)).toBeLessThan(3_600_000)
  })
  it('stops a command and what it started, and leaves its parent alone', async () => {
    const { child, grandchild } = tree()
    const inner = await grandchild
    expect(alive(child.pid!)).toBe(true)
    expect(alive(inner)).toBe(true)
    await expect(n.killTree(process.pid, child.pid!)).resolves.toBe(true)
    expect(await until(() => !alive(child.pid!) && !alive(inner))).toBe(true)
    expect(alive(process.pid)).toBe(true)
  })
  it('will not stop what is not a direct child of the root', async () => {
    const { child, grandchild } = tree()
    const inner = await grandchild
    await expect(n.killTree(process.pid, inner)).resolves.toBe(false)
    await expect(n.killTree(1, child.pid!)).resolves.toBe(false)
    await expect(n.killTree(process.pid, process.pid)).resolves.toBe(false)
    expect(alive(child.pid!)).toBe(true)
    expect(alive(inner)).toBe(true)
    await n.killTree(process.pid, child.pid!)
    await until(() => !alive(child.pid!))
  })
  it('many calls in a row stay fast: nothing new is started', async () => {
    const t = performance.now()
    for (let i = 0; i < 10; i++) expect((await n.table())!.length).toBeGreaterThan(0)
    expect((performance.now() - t) / 10).toBeLessThan(500)
  })

  it.runIf(process.platform === 'win32')('reads a command line the same as the PowerShell query does', async () => {
    const { child, grandchild } = tree(['an arg', 'plain', 'with "quotes"'])
    const inner = await grandchild
    const cim = await new Promise<string>((resolve, reject) =>
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json -Compress'], { windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (e, out) => (e ? reject(e) : resolve(out)))
    )
    const native = (await n.table())!
    const old = parseCim(cim)
    for (const pid of [child.pid!, inner]) {
      const a = native.find((r) => r.pid === pid)!
      const b = old.find((r) => r.pid === pid)!
      expect(a.ppid).toBe(b.ppid)
      expect(programName(a.command)).toBe(programName(b.command))
      expect(displayCommand(a.command)).toBe(displayCommand(b.command))
      expect(Math.abs(a.startedAt! - b.startedAt!)).toBeLessThan(2000)
    }
    expect(backgroundOf(native, process.pid).find((p) => p.pid === child.pid)?.command).toBe(backgroundOf(old, process.pid).find((p) => p.pid === child.pid)?.command)
    await n.killTree(process.pid, child.pid!)
    await until(() => !alive(child.pid!) && !alive(inner))
  }, 30_000)
})
