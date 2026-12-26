import { spawn } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { claudeGuardHook, guardHookCommand } from '../engines/claude/launch'
import { findGitBash } from '../platform'
import { GUARD_ASKER_GAVE_UP } from '@shared/waits'
import { REFUSE_INPUT } from './rules'
import { ShellGuardServer } from './server'

const script = join(process.cwd(), 'src', 'main', 'shell-guard', 'bin', 'helm-guard-hook.mjs')
const question = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: '/work' })

function run(file: string, args: string[], input = question, env: NodeJS.ProcessEnv = process.env) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    child.stdin.end(input)
  })
}

describe('the hook script: exit 2 unless Tinihero answers', () => {
  let server: Server
  let url: string
  let reply: { status: number; body: string }
  let received = ''
  beforeAll(async () => {
    server = createServer((req, res) => {
      received = ''
      req.on('data', (d) => (received += d))
      req.on('end', () => {
        res.writeHead(reply.status)
        res.end(reply.body)
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/t/claude/c1`
  })
  afterAll(() => new Promise((r) => server.close(r)))
  const hook = () => run(process.execPath, [script, url])
  const BLOCKED = { code: 2, stdout: '', stderr: 'Blocked: Tinihero could not check this.\n' }

  it('allow: exit 0, and it sends the question as it came', async () => {
    reply = { status: 200, body: '{}' }
    expect(await hook()).toEqual({ code: 0, stdout: '{}', stderr: '' })
    expect(received).toBe(question)
  })
  it('deny: the decision goes to Claude untouched', async () => {
    reply = { status: 200, body: '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"No"}}' }
    expect(await hook()).toEqual({ code: 0, stdout: reply.body, stderr: '' })
  })
  it.each([
    ['HTTP 500', { status: 500, body: '{}' }],
    ['HTTP 404', { status: 404, body: '' }],
    ['not JSON', { status: 200, body: '<html>' }],
    ['empty', { status: 200, body: '' }],
    ['null', { status: 200, body: 'null' }],
    ['an array', { status: 200, body: '[]' }]
  ])('%s: blocked', async (_name, r) => {
    reply = r
    expect(await hook()).toEqual(BLOCKED)
  })
  it('connection refused: blocked', async () => {
    const dead = createServer()
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r))
    const port = (dead.address() as { port: number }).port
    await new Promise((r) => dead.close(r))
    expect(await run(process.execPath, [script, `http://127.0.0.1:${port}/t`])).toEqual(BLOCKED)
  })
  it('asks with plain http, never a fetch (a fetch gives up at 300 s, and a card can wait longer)', () => {
    const source = readFileSync(script, 'utf8')
    expect(source).toContain("import { request } from 'node:http'")
    expect(source).not.toMatch(/\bfetch\(/)
    expect(source).toContain('export const WAIT_MS = 3_600_000')
    expect(source).toContain(`const GAVE_UP = '${GUARD_ASKER_GAVE_UP}'`)
  })
  it('its own wait running out says so, and still blocks', async () => {
    const hang = createServer((req) => void req.resume())
    await new Promise<void>((r) => hang.listen(0, '127.0.0.1', r))
    const dir = mkdtempSync(join(tmpdir(), 'helm-guard-hook-'))
    const quick = join(dir, 'hook.mjs')
    writeFileSync(quick, readFileSync(script, 'utf8').replace('export const WAIT_MS = 3_600_000', 'export const WAIT_MS = 150'))
    expect(await run(process.execPath, [quick, `http://127.0.0.1:${(hang.address() as { port: number }).port}/t/claude/c1`])).toEqual({ code: 2, stdout: '', stderr: `${GUARD_ASKER_GAVE_UP}\n` })
    hang.closeAllConnections()
    await new Promise((r) => hang.close(r))
    rmSync(dir, { recursive: true, force: true })
  })
  it('no address: blocked', async () => {
    expect(await run(process.execPath, [script])).toEqual(BLOCKED)
  })
  it('against the real guard: allow and refuse', async () => {
    const g = new ShellGuardServer({ workspaceOf: () => '/w', accessOf: () => 'full', ask: async () => true, platform: 'darwin' })
    const base = await g.start()
    const allow = await run(process.execPath, [script, `${base}/claude/c1`])
    expect(allow).toMatchObject({ code: 0, stdout: '{}' })
    const refused = await run(process.execPath, [script, `${base}/claude/c1`], JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'cliclick c:1,1' }, cwd: '/w' }))
    expect(refused.code).toBe(0)
    expect(JSON.parse(refused.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: 'deny', permissionDecisionReason: REFUSE_INPUT })
    g.stop()
  })
})

describe('the hook in Claude\'s settings', () => {
  const runner = { node: "C:\\Program Files\\He'lm\\Helm.exe", script: 'C:\\app\\helm-guard-hook.mjs' }
  it('is a command that blocks on failure', () => {
    const h = claudeGuardHook('http://127.0.0.1:1/t/claude/c', false, runner) as { matcher: string; hooks: Record<string, unknown>[] }
    expect(h.matcher).toBe('Bash')
    expect(h.hooks[0]).toMatchObject({ type: 'command', timeout: 3600, onFailure: 'block' })
  })
  it('the cage watches every tool', () => {
    expect((claudeGuardHook('u', true, runner) as { matcher: string }).matcher).toBe('.*')
  })
  it('Windows paths get forward slashes and survive spaces and quotes', () => {
    expect(guardHookCommand('http://u/t', runner, true)).toBe(`ELECTRON_RUN_AS_NODE=1 'C:/Program Files/He'\\''lm/Helm.exe' 'C:/app/helm-guard-hook.mjs' 'http://u/t' || exit 2`)
  })
  it('a Mac path is left alone', () => {
    expect(guardHookCommand('u', { node: '/A B/Helm', script: '/s.mjs' }, false)).toBe(`ELECTRON_RUN_AS_NODE=1 '/A B/Helm' '/s.mjs' 'u' || exit 2`)
  })

  const sh = process.platform === 'win32' ? findGitBash(process.env) : '/bin/sh'
  it.skipIf(!sh)('a program that cannot start still exits 2, in a real shell', async () => {
    const cmd = guardHookCommand('http://127.0.0.1:1/t', { node: join(process.cwd(), 'no-such-program'), script }, process.platform === 'win32')
    expect((await run(sh!, ['-c', cmd])).code).toBe(2)
  })
  it.skipIf(!sh)('a dead guard exits 2, in a real shell', async () => {
    const cmd = guardHookCommand('http://127.0.0.1:1/t', { node: process.execPath, script }, process.platform === 'win32')
    const r = await run(sh!, ['-c', cmd])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('could not check')
  })
})
