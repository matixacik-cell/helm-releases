import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildClaudeArgs, claudeLockHooks } from '../engines/claude/launch'
import { buildPiArgs, buildPiEnv } from '../engines/pi/config'
import { LOCKS_EXTENSION_SOURCE, LockServer, piLockUrl, type LockQuery } from './locks'

const REASON = "Parker's Tinihero is editing app/page.tsx; wait or ask."

describe('the lock endpoint', () => {
  const asked: LockQuery[] = []
  const server = new LockServer((q) => {
    asked.push(q)
    return q.path.endsWith('page.tsx') ? { allow: false, reason: REASON } : { allow: true }
  })
  let url = ''
  const post = (path: string, body: unknown) => fetch(`${url}${path}`, { method: 'POST', body: JSON.stringify(body) })
  beforeAll(async () => {
    url = await server.start()
  })
  afterAll(() => server.stop())

  it('answers Claude hooks: a deny with the plain line, or {} (no opinion: "Ask for approval" still asks)', async () => {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{20,}$/)
    const deny = await (await post('/claude/chat%201', { tool_name: 'Edit', tool_input: { file_path: '/p/app/page.tsx' }, cwd: '/p' })).json()
    expect(deny).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: REASON } })
    expect(asked.at(-1)).toEqual({ chatId: 'chat 1', path: '/p/app/page.tsx', tool: 'Edit', cwd: '/p' })
    expect(await (await post('/claude/c', { tool_name: 'Write', tool_input: { file_path: '/p/README.md' } })).json()).toEqual({})
    expect(await (await post('/claude/c', { tool_name: 'NotebookEdit', tool_input: { notebook_path: '/p/app/page.tsx' } })).json()).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } })
  })

  it('answers the Pi extension; a wrong token gets nothing, garbage is refused', async () => {
    expect(await (await post('/pi/c', { tool: 'edit', path: 'app/page.tsx', cwd: '/p' })).json()).toEqual({ block: true, reason: REASON })
    expect(await (await post('/pi/c', { tool: 'write', path: 'b.md' })).json()).toEqual({ block: false })
    expect((await fetch(`${url.replace(/\/[^/]+$/, '/nope')}/pi/c`, { method: 'POST', body: '{}' })).status).toBe(404)
    expect(await (await fetch(`${url}/pi/c`, { method: 'POST', body: 'not json' })).json()).toMatchObject({ block: true })
  })

  it("Tinihero's Pi extension blocks a locked edit, lets others through, and blocks when Tinihero is gone", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-locks-ext-'))
    const file = join(dir, 'helm-locks.mjs')
    writeFileSync(file, LOCKS_EXTENSION_SOURCE)
    const run = async (lockUrl: string | undefined, toolName: string, input: Record<string, unknown>) => {
      const old = process.env.HELM_LOCKS_URL
      if (lockUrl) process.env.HELM_LOCKS_URL = lockUrl
      else delete process.env.HELM_LOCKS_URL
      try {
        const mod = (await import(`${pathToFileURL(file).href}?v=${Math.random()}`)) as { default: (pi: unknown) => void }
        let handler: ((e: unknown) => Promise<unknown>) | null = null
        mod.default({ on: (_ev: string, h: (e: unknown) => Promise<unknown>) => (handler = h) })
        return handler ? await (handler as (e: unknown) => Promise<unknown>)({ toolName, input }) : 'no handler'
      } finally {
        if (old === undefined) delete process.env.HELM_LOCKS_URL
        else process.env.HELM_LOCKS_URL = old
      }
    }
    expect(await run(piLockUrl(url, 'c'), 'edit', { path: 'app/page.tsx' })).toEqual({ block: true, reason: REASON })
    expect(await run(piLockUrl(url, 'c'), 'write', { path: 'ok.md' })).toBeUndefined()
    expect(await run(piLockUrl(url, 'c'), 'bash', { command: 'echo hi > app/page.tsx' })).toBeUndefined()
    expect(await run('http://127.0.0.1:9/none', 'edit', { path: 'app/page.tsx' })).toMatchObject({ block: true })
    expect(await run(undefined, 'edit', { path: 'app/page.tsx' })).toMatchObject({ block: true })
  })
})

describe('engines get the lock hook', () => {
  const settingsOf = (args: string[]) => JSON.parse(args[args.indexOf('--settings') + 1]!) as Record<string, unknown>
  it('Claude: one --settings with the plans folder AND an HTTP PreToolUse hook on every edit tool', () => {
    const args = buildClaudeArgs({ access: 'full', systemPrompt: 'x', plansInGit: true, locksUrl: 'http://127.0.0.1:5/t/claude/c1' })
    expect(args.filter((a) => a === '--settings')).toHaveLength(1)
    expect(settingsOf(args)).toEqual({
      plansDirectory: '.git/helm-plans',
      hooks: { PreToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit', hooks: [{ type: 'http', url: 'http://127.0.0.1:5/t/claude/c1', timeout: 30, onFailure: 'block' }] }] }
    })
    expect(args).toContain('bypassPermissions')
    expect(settingsOf(buildClaudeArgs({ access: 'ask', systemPrompt: 'x', locksUrl: 'u' }))).toHaveProperty('hooks')
    expect(buildClaudeArgs({ access: 'full', systemPrompt: 'x' })).not.toContain('--settings')
    expect(buildClaudeArgs({ access: 'full', systemPrompt: 'x', readOnly: true, locksUrl: 'u' })).not.toContain('--settings')
  })
  it('Pi: the lock extension loads first (before "Ask for approval"), never on plan mode or read-only helpers; its URL is in the env', () => {
    const base = { sessionDir: '/s', systemPrompt: '', approvalExtension: '/x/helm-approval.js', locksExtension: '/x/helm-locks.js' }
    const ask = buildPiArgs({ ...base, access: 'ask' })
    const exts = ask.flatMap((a, i) => (a === '--extension' ? [ask[i + 1]] : []))
    expect(exts).toEqual(['/x/helm-locks.js', '/x/helm-approval.js'])
    expect(buildPiArgs({ ...base, access: 'full' }).filter((a) => a === '/x/helm-locks.js')).toHaveLength(1)
    expect(buildPiArgs({ ...base, access: 'full', plan: true })).not.toContain('/x/helm-locks.js')
    expect(buildPiArgs({ ...base, access: 'full', readonlyExtension: '/x/ro.js' })).not.toContain('/x/helm-locks.js')
    const env = buildPiEnv({ source: { HOME: '/h' }, agentDir: '/a', token: '', chatId: 'c', locksUrl: 'http://127.0.0.1:5/t/pi/c' })
    expect(env.HELM_LOCKS_URL).toBe('http://127.0.0.1:5/t/pi/c')
  })
})

describe('locks fail closed', () => {
  const NO = { block: true, reason: "Blocked: Tinihero could not check this file's lock." }
  type Hook = (event: { toolName: string; input?: Record<string, unknown> }) => Promise<unknown>
  function load(env: Record<string, string>, fetchImpl: unknown): Hook {
    const factory = new Function('process', 'fetch', LOCKS_EXTENSION_SOURCE.replace('export default function (pi)', 'return function (pi)'))
    let hook: Hook | undefined
    factory({ env, cwd: () => '/w' }, fetchImpl)({ on: (_: string, h: Hook) => (hook = h) })
    return hook!
  }
  const url = { HELM_LOCKS_URL: 'http://127.0.0.1:1/t/pi/c' }
  const edit = { toolName: 'edit', input: { path: 'a.ts' } }
  const answer = (status: number, body: string) => async () => new Response(body, { status })

  it('Pi: yes goes on, no is passed on', async () => {
    expect(await load(url, answer(200, '{"block":false}'))(edit)).toBeUndefined()
    expect(await load(url, answer(200, '{"block":true,"reason":"Busy"}'))(edit)).toEqual({ block: true, reason: 'Busy' })
  })
  it.each([
    ['refused connection', async () => { throw new TypeError('fetch failed') }],
    ['HTTP 500', answer(500, '{"block":false}')],
    ['not JSON', answer(200, 'x')],
    ['empty object', answer(200, '{}')]
  ])('Pi: %s blocks the edit', async (_n, f) => {
    expect(await load(url, f)(edit)).toEqual(NO)
  })
  it('Pi: other tools, and edits without a path, are not its business', async () => {
    const f = async () => { throw new Error('must not be called') }
    expect(await load(url, f)({ toolName: 'read', input: { path: 'a' } })).toBeUndefined()
    expect(await load(url, f)({ toolName: 'edit', input: {} })).toBeUndefined()
  })
  it('Pi: no address blocks an edit', async () => {
    expect(await load({}, async () => undefined)(edit)).toEqual(NO)
  })

  const post = async (server: LockServer, path: string, body: string) => {
    const base = await server.start()
    return fetch(`${base}/${path}`, { method: 'POST', body }).then((r) => r.json())
  }
  it.each(['{broken', '', '[]', 'null'])('server: an unreadable question is refused: %j', async (body) => {
    const s = new LockServer(() => ({ allow: true }))
    expect(await post(s, 'pi/c', body)).toMatchObject({ block: true })
    s.stop()
  })
  it('server: an error while checking is refused', async () => {
    const s = new LockServer(() => { throw new Error('boom') })
    expect(await post(s, 'pi/c', JSON.stringify({ tool: 'edit', path: 'a' }))).toMatchObject({ block: true })
    s.stop()
  })
  it('server: a Write of a large file is still checked', async () => {
    const seen: string[] = []
    const s = new LockServer((q) => (seen.push(q.path), { allow: false, reason: 'busy' }))
    const body = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: '/w/big.txt', content: 'x'.repeat(2 * 1024 * 1024) } })
    expect(await post(s, 'claude/c', body)).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'busy' } })
    expect(seen).toEqual(['/w/big.txt'])
    s.stop()
  })
  it('server: nothing to lock is fine', async () => {
    const s = new LockServer(() => { throw new Error('must not be called') })
    expect(await post(s, 'pi/c', JSON.stringify({ tool: 'edit' }))).toEqual({ block: false })
    s.stop()
  })
  it('Claude: the hook is a command that blocks on failure', () => {
    const h = claudeLockHooks('http://127.0.0.1:1/t', { node: '/n', script: '/s.mjs' }) as { hooks: { PreToolUse: { hooks: Record<string, unknown>[] }[] } }
    expect(h.hooks.PreToolUse[0]!.hooks[0]).toMatchObject({ type: 'command', onFailure: 'block', timeout: 30 })
    expect(h.hooks.PreToolUse[0]!.hooks[0]!.command).toContain('|| exit 2')
  })
})
