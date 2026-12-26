/** Claude's hook in helm-tools, judging by itself (guard-hook --judge). The real binary, a port nobody answers on. */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { canonWindowsPath } from './dialects'
import { REFUSE_INPUT } from './rules'
import { ShellGuardServer } from './server'
import { guardHookCommand } from '../engines/claude/launch'

const exe = process.env.GUARD_PARITY_BIN ?? join(process.cwd(), 'native', 'helm-tools', 'target', 'release', process.platform === 'win32' ? 'helm-tools.exe' : 'helm-tools')
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'helm-hook-')))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const NOBODY = 'http://127.0.0.1:1/token/claude/c'
const form = (p: string) => (process.platform === 'win32' ? (canonWindowsPath(p) ?? p) : p)

function judgeWord(workspace = dir): string {
  const server = new ShellGuardServer({ workspaceOf: () => workspace, accessOf: () => 'full', ask: async () => true, noTempExemption: true })
  return server.judgeContext('c') as string
}
const hook = (command: string, cwd = dir, judge = judgeWord()) =>
  spawnSync(exe, ['guard-hook', NOBODY, '--judge', judge], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd }), encoding: 'utf8', windowsHide: true })

describe.skipIf(!existsSync(exe))('the hook judging by itself', () => {
  it('allows a normal command without reaching Tinihero', () => {
    const r = hook('npm test && rm -rf ./dist')
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('{}')
  })
  it('refuses keystrokes with the words Tinihero uses', () => {
    const r = hook('cliclick c:1,1')
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: REFUSE_INPUT } })
  })
  it('a command that needs a card goes to Tinihero, and no Tinihero means blocked', () => {
    const r = hook('rm -rf /some/outside/folder')
    expect(r.status).toBe(2)
    expect(r.stdout).toBe('')
  })
  it('a command from outside the task folder goes to Tinihero', () => {
    expect(hook('echo hi', tmpdir()).status).toBe(2)
  })
  it('unreadable input goes to Tinihero, and fails closed', () => {
    const r = spawnSync(exe, ['guard-hook', NOBODY, '--judge', judgeWord()], { input: 'not json', encoding: 'utf8', windowsHide: true })
    expect(r.status).toBe(2)
  })
  it('a broken --judge is the same as none', () => {
    expect(hook('echo hi', dir, '%%%').status).toBe(2)
  })
})

describe('what the hook is told', () => {
  const on = (o: Partial<ConstructorParameters<typeof ShellGuardServer>[0]>) => new ShellGuardServer({ workspaceOf: () => '/w', accessOf: () => 'full', ask: async () => true, ...o })
  it('the folders the rules use', () => {
    const got = JSON.parse(Buffer.from(on({ platform: 'linux', noTempExemption: true }).judgeContext('c') as string, 'base64').toString('utf8'))
    expect(got).toMatchObject({ workspace: '/w', tempDirs: [] })
    expect(typeof got.home).toBe('string')
    expect(form).toBeTypeOf('function')
  })
  it('nothing in the cage, nothing without a folder', () => {
    expect(on({ cage: true }).judgeContext('c')).toBeUndefined()
    expect(on({ workspaceOf: () => undefined }).judgeContext('c')).toBeUndefined()
  })
  it('the hook line carries it only when there is a native runner and something to carry', () => {
    const runner = { node: '/n', script: '/s', native: '/h', judge: 'abc' }
    expect(guardHookCommand('u', runner, false)).toBe("'/h' guard-hook 'u' --judge 'abc' || exit 2")
    expect(guardHookCommand('u', { node: '/n', script: '/s', native: '/h' }, false)).toBe("'/h' guard-hook 'u' || exit 2")
    expect(guardHookCommand('u', { node: '/n', script: '/s', judge: 'abc' }, false)).not.toContain('judge')
  })
})
