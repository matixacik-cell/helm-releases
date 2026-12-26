import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { HelmToolsCheck, type HelmToolsState } from './helm-tools-check'
import { checkHelmTools, describeVerify, type VerifyResult } from './native-tools'

const dir = mkdtempSync(join(tmpdir(), 'helm-tools-check-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const result = (r: Partial<VerifyResult>): VerifyResult => ({ ok: false, ms: 5, code: 1, signal: null, timedOut: false, stdout: '', stderr: '', ...r })

/** A check on a scripted verify: each try takes the next answer. */
function rig(answers: VerifyResult[], o: { find?: () => string | undefined; platform?: NodeJS.Platform; now?: () => number } = {}) {
  const tries: { exe: string; timeoutMs: number }[] = []
  const proven: string[] = []
  const states: HelmToolsState[] = []
  const logFile = join(dir, `log-${Math.random().toString(36).slice(2)}.log`)
  const check = new HelmToolsCheck({
    find: o.find ?? (() => 'C:\\Helm\\resources\\native\\helm-tools.exe'),
    verify: async (exe, timeoutMs) => {
      tries.push({ exe, timeoutMs })
      return answers.shift() ?? result({})
    },
    onProven: (exe) => proven.push(exe),
    onChange: (s) => states.push(s),
    platform: o.platform ?? 'win32',
    logFile,
    ...(o.now ? { now: o.now } : {})
  })
  return { check, tries, proven, states, log: () => readFileSync(logFile, 'utf8') }
}

describe('proving helm-tools runs, with second chances (school PCs: antivirus holds or blocks it)', () => {
  it('Windows: 30 s per try, a second try after a failure, then proven and handed out once', async () => {
    const r = rig([result({ timedOut: true, code: null, signal: 'SIGTERM', ms: 30_000 }), result({ ok: true, code: 0, stdout: 'helm-tools 0.1.0' })])
    expect(await r.check.check('startup')).toBe('ok')
    expect(r.tries.map((t) => t.timeoutMs)).toEqual([30_000, 30_000])
    expect(r.proven).toEqual(['C:\\Helm\\resources\\native\\helm-tools.exe'])
    expect(r.states).toEqual(['checking', 'ok'])
    // Proven stays proven: no more checks.
    expect(await r.check.check('retry')).toBe('ok')
    expect(r.tries).toHaveLength(2)
  })

  it('the Mac keeps 10 s per try', async () => {
    const r = rig([result({ ok: true, code: 0, stdout: 'helm-tools 0.1.0' })], { platform: 'darwin' })
    await r.check.check('startup')
    expect(r.tries[0]!.timeoutMs).toBe(10_000)
  })

  it('both tries fail: failed, and every try is a line in native-tools.log with the exit code and stderr', async () => {
    const r = rig([result({ code: 1, stderr: 'Access is denied.' }), result({ error: 'EPERM', code: null })])
    expect(await r.check.check('startup')).toBe('failed')
    expect(r.proven).toEqual([])
    const lines = r.log().trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/startup try 1\/2: .*helm-tools\.exe -> failed: exit code 1 after 5 ms; stderr: Access is denied\./)
    expect(lines[1]).toMatch(/startup try 2\/2: .* -> could not start \(EPERM\)/)
    expect(lines[0]).toMatch(/^\d{4}-\d\d-\d\dT/)
  })

  it('a missing program (quarantined) is missing, logged, and found again on a later check', async () => {
    let there = false
    const r = rig([result({ ok: true, code: 0, stdout: 'helm-tools 0.1.0' })], { find: () => (there ? 'C:\\h\\helm-tools.exe' : undefined) })
    expect(await r.check.check('startup')).toBe('missing')
    expect(r.log()).toMatch(/startup: the native tools were not found/)
    there = true
    expect(await r.check.check('retry')).toBe('ok')
    expect(r.states).toEqual(['missing', 'checking', 'ok'])
  })

  it('a listener that throws (the window is not there yet) never stops the check', async () => {
    const check = new HelmToolsCheck({
      find: () => 'x.exe',
      verify: async () => result({ ok: true, code: 0, stdout: 'helm-tools 1' }),
      onProven: () => undefined,
      onChange: () => {
        throw new ReferenceError('broadcast is not ready')
      }
    })
    expect(await check.check('startup')).toBe('ok')
  })

  it('a check already running is joined, not started twice', async () => {
    let release: (r: VerifyResult) => void = () => undefined
    const tries: string[] = []
    const check = new HelmToolsCheck({
      find: () => 'x.exe',
      verify: (exe) => {
        tries.push(exe)
        return new Promise((res) => (release = res))
      },
      onProven: () => undefined,
      platform: 'win32'
    })
    const a = check.check('startup')
    const b = check.check('retry')
    expect(check.state()).toBe('checking')
    release(result({ ok: true, code: 0, stdout: 'helm-tools 1' }))
    expect(await a).toBe('ok')
    expect(await b).toBe('ok')
    expect(tries).toHaveLength(1)
  })

  it('a chat start checks again in the background, at most every 20 s, and only while it is unproven', async () => {
    let now = 0
    const r = rig([result({}), result({}), result({ ok: true, code: 0, stdout: 'helm-tools 1' })], { now: () => now })
    r.check.recheck()
    expect(r.tries).toHaveLength(0) // never checked yet: the startup check does that
    await r.check.check('startup')
    expect(r.check.state()).toBe('failed')
    now = 1000
    r.check.recheck()
    await new Promise((res) => setTimeout(res, 0))
    expect(r.check.state()).toBe('ok')
    expect(r.log()).toMatch(/chat try 1\/2/)
    now = 2000
    r.check.recheck()
    expect(r.tries).toHaveLength(3)
  })

  it('rechecks are spaced out', async () => {
    let now = 0
    const r = rig([], { now: () => now })
    await r.check.check('startup')
    r.check.recheck()
    await new Promise((res) => setTimeout(res, 0))
    const after = r.tries.length
    now = 5000
    r.check.recheck()
    expect(r.tries.length).toBe(after)
    now = 30_000
    r.check.recheck()
    await new Promise((res) => setTimeout(res, 0))
    expect(r.tries.length).toBe(after + 2)
  })
})

describe('one real check, in plain words', () => {
  const script = (name: string, body: string) => {
    const p = join(dir, name)
    writeFileSync(p, `#!/bin/sh\n${body}\n`)
    chmodSync(p, 0o755)
    return p
  }
  it.skipIf(process.platform === 'win32')('a blocked program: its exit code and stderr', async () => {
    const r = await checkHelmTools(script('blocked', 'echo "Operation did not complete successfully because the file contains a virus" >&2; exit 225'))
    expect(r).toMatchObject({ ok: false, code: 225, timedOut: false })
    expect(describeVerify(r)).toMatch(/failed: exit code 225 after .*; stderr: Operation did not complete/)
  })
  it.skipIf(process.platform === 'win32')('a program that hangs (antivirus still scanning): stopped and said so', async () => {
    const r = await checkHelmTools(script('slow', 'exec sleep 30'), 300)
    expect(r).toMatchObject({ ok: false, timedOut: true })
    expect(describeVerify(r)).toMatch(/no answer in \d+ ms, stopped/)
  })
  it.skipIf(process.platform === 'win32')('the right answer is ok', async () => {
    const r = await checkHelmTools(script('good', 'echo "helm-tools 0.1.0"'))
    expect(r.ok).toBe(true)
    expect(describeVerify(r)).toMatch(/^ok in \d+ ms \(helm-tools 0\.1\.0\)$/)
  })
  it('a file that is not there could not start', async () => {
    const r = await checkHelmTools(join(dir, 'no-such-helm-tools'))
    expect(r.ok).toBe(false)
    expect(r.error).toBe('ENOENT')
    expect(describeVerify(r)).toMatch(/could not start \(ENOENT\)/)
  })
})
