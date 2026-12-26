import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CLAUDE_COMPUTER_TOOL } from '@shared/computer'
import { DENIED_MESSAGE } from '@shared/engine'
import { CAGE_REFUSAL, REFUSE_INPUT } from './rules'
import { GUARD_ASKER_GAVE_UP, GUARD_NO_CHECK, guardNoAnswer } from '@shared/waits'
import { GUARD_ASKER_WAIT_MS, GUARD_EXTENSION_SOURCE, GUARD_TOO_LARGE, GUARD_UNREADABLE, GUARD_WAIT_MS, ShellGuardServer } from './server'

// The card tests need ~/elsewhere outside the workspace and the exempt temp tree used by safe-run.
vi.mock('node:os', async importOriginal => ({
  ...await importOriginal<typeof import('node:os')>(), homedir: () => '/Users/test'
}))

const made = (o: Partial<ConstructorParameters<typeof ShellGuardServer>[0]> = {}, answer = true) => {
  const asked: string[] = []
  const g = new ShellGuardServer({
    workspaceOf: () => '/Users/you/work/site',
    accessOf: () => 'full',
    isDot: () => true,
    ask: async (_c, card) => {
      asked.push(card.title)
      return answer
    },
    platform: 'darwin',
    ...o
  })
  return { g, asked }
}
const q = (command: string, engine: 'claude' | 'pi' = 'pi', tool = engine === 'pi' ? 'bash' : 'Bash') => ({ engine, chatId: 'c1', tool, command, cwd: '/Users/you/work/site' })

// The cards here are a Hero's (isDot); a chat never gets one, see "no card in a chat" below.
describe('the shell guard: one rule, both brains', () => {
  it.each(['claude', 'pi'] as const)('%s: keystrokes are refused with the note, no card', async (engine) => {
    const { g, asked } = made()
    expect(await g.decide(q(`osascript -e 'tell application "System Events" to keystroke "a"'`, engine))).toEqual({ allow: false, reason: REFUSE_INPUT })
    expect(asked).toEqual([])
  })
  it.each(['claude', 'pi'] as const)('%s: deleting outside the task asks: Allow runs it, Deny blocks it', async (engine) => {
    const yes = made()
    expect(await yes.g.decide(q('rm -rf /Users/you/Documents/old', engine))).toEqual({ allow: true })
    expect(yes.asked).toEqual(['Delete /Users/you/Documents/old?'])
    const no = made({}, false)
    expect(await no.g.decide(q('rm -rf /Users/you/Documents/old', engine))).toEqual({ allow: false, reason: DENIED_MESSAGE })
  })
  it.each(['claude', 'pi'] as const)('%s: once allowed, the same command in the same chat does not ask again; a Deny is not remembered', async (engine) => {
    const { g, asked } = made()
    expect(await g.decide(q('rm -rf /Users/you/Documents/old', engine))).toEqual({ allow: true })
    expect(await g.decide(q('rm -rf /Users/you/Documents/old', engine))).toEqual({ allow: true })
    expect(asked).toHaveLength(1)
    expect(await g.decide({ ...q('rm -rf /Users/you/Documents/old', engine), chatId: 'c2' })).toEqual({ allow: true })
    expect(await g.decide(q('rm -rf /Users/you/Documents/other', engine))).toEqual({ allow: true })
    expect(asked).toHaveLength(3)
    const no = made({}, false)
    await no.g.decide(q('rm -rf /Users/you/x', engine))
    await no.g.decide(q('rm -rf /Users/you/x', engine))
    expect(no.asked).toHaveLength(2)
  })
  it.each(['claude', 'pi'] as const)('%s: a Deny with a reason (the user typed a message instead) tells the brain that reason', async (engine) => {
    const g = new ShellGuardServer({ workspaceOf: () => '/Users/you/work/site', accessOf: () => 'full', isDot: () => true, ask: async () => 'READ THE NEXT MESSAGE', platform: 'darwin' })
    expect(await g.decide(q('rm -rf /Users/you/Documents/old', engine))).toEqual({ allow: false, reason: 'READ THE NEXT MESSAGE' })
  })
  it.each(['claude', 'pi'] as const)('%s: deleting inside the task never asks', async (engine) => {
    const { g, asked } = made()
    expect(await g.decide(q('rm -rf node_modules dist', engine))).toEqual({ allow: true })
    expect(asked).toEqual([])
  })
  it.each(['full', 'ask'] as const)('no card in a chat on %s: deletes run (the brain asks by itself on "ask"), keystrokes are refused', async (access) => {
    const { g, asked } = made({ accessOf: () => access, isDot: () => false }, false)
    for (const engine of ['claude', 'pi'] as const) {
      expect(await g.decide(q('rm -rf /Users/you/Documents/old', engine))).toEqual({ allow: true })
      expect(await g.decide(q('cliclick c:1,1', engine))).toEqual({ allow: false, reason: REFUSE_INPUT })
    }
    expect(asked).toEqual([])
  })
  it('other tools are none of its business', async () => {
    const { g } = made()
    expect(await g.decide({ ...q('rm -rf /x'), tool: 'read' })).toEqual({ allow: true })
  })
  it('Windows enforces the same rules', async () => {
    const w = made({ platform: 'win32', workspaceOf: () => 'C:\\Users\\you\\work\\site' })
    const win = (command: string) => ({ ...q(command), cwd: 'C:\\Users\\you\\work\\site' })
    expect(await w.g.decide(win('rm -rf node_modules'))).toEqual({ allow: true })
    expect(w.asked).toEqual([])
    expect(await w.g.decide(win('rm -rf /c/Users/you/Documents/old'))).toEqual({ allow: true })
    expect(w.asked).toEqual(['Delete C:\\Users\\you\\Documents\\old?'])
    expect((await w.g.decide(win(`powershell -Command "[System.Windows.Forms.SendKeys]::SendWait('a')"`))).allow).toBe(false)
    const denied = made({ platform: 'win32', workspaceOf: () => 'C:\\Users\\you\\work\\site' }, false)
    expect(await denied.g.decide(win('cmd //c del C:\\Windows\\x'))).toEqual({ allow: false, reason: DENIED_MESSAGE })
  })
})

describe('the guard fails closed', () => {
  const post = async (g: ShellGuardServer, path: string, body: string) => {
    const base = await g.start()
    return fetch(`${base}/${path}`, { method: 'POST', body }).then((r) => r.json())
  }
  const blocked = (reason: string) => ({ block: true, reason })
  const denied = (reason: string) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } })

  it('a question over 1 MB is refused, for both brains', async () => {
    const { g, asked } = made()
    const huge = 'x'.repeat(1024 * 1024 + 1)
    expect(await post(g, 'pi/c1', JSON.stringify({ tool: 'bash', command: `echo ${huge}` }))).toEqual(blocked(GUARD_TOO_LARGE))
    expect(await post(g, 'claude/c1', JSON.stringify({ tool_name: 'Bash', tool_input: { command: `rm -rf ~/x ${huge}` } }))).toEqual(denied(GUARD_TOO_LARGE))
    expect(asked).toEqual([])
    g.stop()
  })
  it.each(['{not json', '', '[]', 'null', '"text"'])('an unreadable question is refused: %j', async (body) => {
    const { g } = made()
    expect(await post(g, 'pi/c1', body)).toEqual(blocked(GUARD_UNREADABLE))
    g.stop()
  })
  it('an error while judging is refused', async () => {
    const { g } = made({ workspaceOf: () => { throw new Error('boom') } })
    expect(await post(g, 'pi/c1', JSON.stringify({ tool: 'bash', command: 'ls' }))).toEqual(blocked(GUARD_UNREADABLE))
    g.stop()
  })
  it('a question that is just under the limit is still judged', async () => {
    const { g } = made()
    const command = `echo ${'x'.repeat(1024 * 1024 - 100)}`
    expect(await post(g, 'pi/c1', JSON.stringify({ tool: 'bash', command }))).toEqual({ block: false })
    g.stop()
  })
})

describe('the cage: a real model on the fake Mac', () => {
  const caged = () => made({ cage: true }).g
  it.each(['ls ~', 'cat /x/settings.json', `osascript -e 'tell application "TextEdit" to activate'`, 'rm -rf node_modules', 'npm test', 'helm-computer apps; ls ~'])('Pi may not run: %s', async (c) => {
    expect(await caged().decide(q(c))).toEqual({ allow: false, reason: CAGE_REFUSAL })
  })
  it.each(['read', 'write', 'edit', 'grep', 'find', 'ls'])('Pi may not use its %s tool', async (tool) => {
    expect((await caged().decide({ ...q(''), tool })).allow).toBe(false)
  })
  it('Pi may run helm-computer and helm-plan', async () => {
    expect((await caged().decide(q('helm-computer tree Notes'))).allow).toBe(true)
    expect((await caged().decide(q('helm-plan done 1'))).allow).toBe(true)
  })
  it.each(['Bash', 'Read', 'Write', 'Edit', 'WebFetch', 'mcp__helm-browser__navigate'])('Claude may not use %s', async (tool) => {
    expect((await caged().decide({ ...q('ls', 'claude'), tool })).allow).toBe(false)
  })
  it('Claude may use the computer tool', async () => {
    expect((await caged().decide({ ...q('', 'claude'), tool: CLAUDE_COMPUTER_TOOL })).allow).toBe(true)
  })
  it('the HTTP answers are what each brain reads; an unreadable question is refused in the cage', async () => {
    const g = caged()
    const base = await g.start()
    const post = (path: string, body: string) => fetch(`${base}/${path}`, { method: 'POST', body }).then((r) => r.json())
    expect(await post('pi/c1', JSON.stringify({ tool: 'bash', command: 'ls' }))).toEqual({ block: true, reason: CAGE_REFUSAL })
    expect(await post('pi/c1', JSON.stringify({ tool: 'bash', command: 'helm-computer apps' }))).toEqual({ block: false })
    expect(await post('claude/c1', JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }))).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: CAGE_REFUSAL } })
    expect(await post('claude/c1', JSON.stringify({ tool_name: CLAUDE_COMPUTER_TOOL, tool_input: {} }))).toEqual({})
    expect(await post('pi/c1', '{not json')).toEqual({ block: true, reason: CAGE_REFUSAL })
    expect((await fetch(`${base.replace(/\/[^/]+$/, '/wrong')}/pi/c1`, { method: 'POST', body: '{}' })).status).toBe(404)
    g.stop()
  })
  it('in the cage every Pi tool asks', () => {
    expect(GUARD_EXTENSION_SOURCE).toContain('if (!CAGED && !ALL && event.toolName !== "bash") return undefined')
  })
})

describe('Pi\'s extension: only an explicit yes lets a command through', () => {
  const NO = { block: true, reason: GUARD_NO_CHECK }
  type Hook = (event: { toolName: string; input?: Record<string, unknown> }) => Promise<unknown>
  let dir: string
  let file: string
  let canned: Server
  let cannedUrl: string
  let reply: { status: number; body: string }
  let n = 0
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'helm-guard-ext-'))
    file = join(dir, 'helm-guard.mjs')
    writeFileSync(file, GUARD_EXTENSION_SOURCE)
    canned = createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        res.writeHead(reply.status)
        res.end(reply.body)
      })
    })
    await new Promise<void>((r) => canned.listen(0, '127.0.0.1', r))
    cannedUrl = `http://127.0.0.1:${(canned.address() as { port: number }).port}/t/pi/c`
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    await new Promise((r) => canned.close(r))
    rmSync(dir, { recursive: true, force: true })
  })

  /** Loads the extension's real source, as Pi does, with the given environment. */
  async function load(env: { HELM_GUARD_URL?: string; HELM_GUARD_CAGE?: string }): Promise<Hook> {
    vi.stubEnv('HELM_GUARD_URL', env.HELM_GUARD_URL ?? '')
    vi.stubEnv('HELM_GUARD_CAGE', env.HELM_GUARD_CAGE ?? '')
    const mod = (await import(/* @vite-ignore */ `${pathToFileURL(file).href}?n=${n++}`)) as { default: (pi: unknown) => void }
    let hook: Hook | undefined
    mod.default({ on: (_: string, h: Hook) => (hook = h) })
    return hook!
  }
  const answered = (status: number, body: string) => {
    reply = { status, body }
    return load({ HELM_GUARD_URL: cannedUrl })
  }
  const bash = { toolName: 'bash', input: { command: 'ls' } }

  it('Tinihero says yes: it runs', async () => {
    expect(await (await answered(200, '{"block":false}'))(bash)).toBeUndefined()
  })
  it('Tinihero says no: its reason is passed on', async () => {
    expect(await (await answered(200, '{"block":true,"reason":"Nope"}'))(bash)).toEqual({ block: true, reason: 'Nope' })
  })
  it.each([
    ['HTTP 404', 404, ''],
    ['HTTP 500 that looks like a yes', 500, '{"block":false}'],
    ['not JSON', 200, '<html>'],
    ['empty', 200, ''],
    ['empty object', 200, '{}'],
    ['null', 200, 'null'],
    ['block is not a boolean', 200, '{"block":0}']
  ])('%s: blocked', async (_name, status, body) => {
    expect(await (await answered(status, body))(bash)).toEqual(NO)
  })
  it('a real refused connection is blocked', async () => {
    const g = made().g
    const base = await g.start()
    g.stop()
    await new Promise((r) => setTimeout(r, 20))
    expect(await (await load({ HELM_GUARD_URL: `${base}/pi/c1` }))(bash)).toEqual(NO)
  })
  it('a connection that drops while waiting is blocked', async () => {
    const drop = createServer((req) => void setTimeout(() => req.socket.destroy(), 50))
    await new Promise<void>((r) => drop.listen(0, '127.0.0.1', r))
    const hook = await load({ HELM_GUARD_URL: `http://127.0.0.1:${(drop.address() as { port: number }).port}/t/pi/c` })
    expect(await hook(bash)).toEqual(NO)
    await new Promise((r) => drop.close(r))
  })
  it('it asks with plain http and allows itself an hour, never a fetch (a fetch gives up at 300 s)', () => {
    expect(GUARD_EXTENSION_SOURCE).toContain('import { request } from "node:http";')
    expect(GUARD_EXTENSION_SOURCE).toContain('const WAIT_MS = 3600000;')
    expect(GUARD_EXTENSION_SOURCE).not.toMatch(/\bfetch\(/)
    expect(GUARD_WAIT_MS).toBeLessThan(GUARD_ASKER_WAIT_MS)
  })
  it('its own wait running out says so (Tinihero answers sooner, so this is the last resort)', async () => {
    const hang = createServer((req) => void req.resume())
    await new Promise<void>((r) => hang.listen(0, '127.0.0.1', r))
    const quick = join(dir, 'helm-guard-quick.mjs')
    writeFileSync(quick, GUARD_EXTENSION_SOURCE.replace('const WAIT_MS = 3600000;', 'const WAIT_MS = 150;'))
    vi.stubEnv('HELM_GUARD_URL', `http://127.0.0.1:${(hang.address() as { port: number }).port}/t/pi/c`)
    vi.stubEnv('HELM_GUARD_CAGE', '')
    const mod = (await import(/* @vite-ignore */ pathToFileURL(quick).href)) as { default: (pi: unknown) => void }
    let hook: Hook | undefined
    mod.default({ on: (_: string, h: Hook) => (hook = h) })
    expect(await hook!(bash)).toEqual({ block: true, reason: GUARD_ASKER_GAVE_UP })
    hang.closeAllConnections()
    await new Promise((r) => hang.close(r))
  })
  it('with no address, shell commands are blocked and other tools are left alone', async () => {
    const hook = await load({})
    expect(await hook(bash)).toEqual(NO)
    expect(await hook({ toolName: 'read' })).toBeUndefined()
  })
  it('in the cage, a missing address stops the extension from loading', async () => {
    await expect(load({ HELM_GUARD_CAGE: '1' })).rejects.toThrow('no guard address')
  })
  it('it runs against the real guard', async () => {
    const { g } = made()
    const base = await g.start()
    const hook = await load({ HELM_GUARD_URL: `${base}/pi/c1` })
    expect(await hook(bash)).toBeUndefined()
    expect(await hook({ toolName: 'bash', input: { command: 'cliclick c:1,1' } })).toEqual({ block: true, reason: REFUSE_INPUT })
    g.stop()
  })
})

/**
 * The bug (docs/HANDOFF-honest-waits.md): the wait behind a card was one fetch, and a fetch gives up after
 * 300 s without an answer (Node's default; Pi sets the same on every fetch in its process). The brain was
 * then told "Helm could not check this command". Here that limit is cut to 0.4 s in a real child process,
 * so the test is quick: a fetch dies at it, the guard's askers do not.
 */
describe('a card can wait longer than a fetch can', () => {
  const FETCH_LIMIT_MS = 400
  const CARD_MS = 1500
  const undici = pathToFileURL(createRequire(import.meta.url).resolve('undici')).href
  const shortFetch = `import { Agent, setGlobalDispatcher } from ${JSON.stringify(undici)}; setGlobalDispatcher(new Agent({ headersTimeout: ${FETCH_LIMIT_MS}, bodyTimeout: ${FETCH_LIMIT_MS} }));`
  let dir: string
  const node = (args: string[], input = '') =>
    new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, args, { windowsHide: true })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d) => (stdout += d))
      child.stderr.on('data', (d) => (stderr += d))
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, stdout, stderr }))
      child.stdin.end(input)
    })
  /** A guard whose card is answered Allow after CARD_MS. */
  const slowGuard = () =>
    made({
      ask: (_c, _card, gone) =>
        new Promise<boolean>((resolve) => {
          const t = setTimeout(() => resolve(true), CARD_MS)
          gone?.addEventListener('abort', () => (clearTimeout(t), resolve(false)))
        })
    }).g
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'helm-guard-wait-'))
    writeFileSync(join(dir, 'short-fetch.mjs'), shortFetch)
    writeFileSync(join(dir, 'helm-guard.mjs'), GUARD_EXTENSION_SOURCE)
    // What the extension did before, and what Pi's process does to it: one fetch, under the short limit.
    writeFileSync(
      join(dir, 'old-way.mjs'),
      `const t0 = Date.now(); try { const r = await fetch(process.env.HELM_GUARD_URL, { method: "POST", body: process.env.Q, signal: AbortSignal.timeout(3600000) }); console.log(JSON.stringify({ answer: await r.json() })); } catch (e) { console.log(JSON.stringify({ died: String(e && e.cause && e.cause.code), ms: Date.now() - t0 })); }`
    )
    writeFileSync(
      join(dir, 'new-way.mjs'),
      `const t0 = Date.now(); const mod = await import(${JSON.stringify(pathToFileURL(join(dir, 'helm-guard.mjs')).href)}); let hook; mod.default({ on: (_n, h) => (hook = h) }); const r = await hook({ toolName: "bash", input: { command: process.env.CMD } }); console.log(JSON.stringify({ result: r === undefined ? "runs" : r, ms: Date.now() - t0 }));`
    )
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const run = async (script: string, url: string) => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(join(dir, 'short-fetch.mjs')).href, join(dir, script)], {
      windowsHide: true,
      env: { ...process.env, HELM_GUARD_URL: url, HELM_GUARD_CAGE: '', CMD: 'rm -rf ~/elsewhere', Q: JSON.stringify({ tool: 'bash', command: 'rm -rf ~/elsewhere' }) }
    })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    await new Promise((r) => child.on('close', r))
    return JSON.parse(out) as { died?: string; answer?: unknown; result?: unknown; ms: number }
  }

  it('the old single fetch dies at the limit while the card is still up', async () => {
    const g = slowGuard()
    const r = await run('old-way.mjs', `${await g.start()}/pi/c1`)
    expect(r.died).toBe('UND_ERR_HEADERS_TIMEOUT')
    expect(r.ms).toBeLessThan(CARD_MS)
    g.stop()
  })
  it("Pi's extension outlives it: Allow after the limit still runs the command", async () => {
    const g = slowGuard()
    const r = await run('new-way.mjs', `${await g.start()}/pi/c1`)
    expect(r.result).toBe('runs')
    expect(r.ms).toBeGreaterThanOrEqual(CARD_MS - 50)
    g.stop()
  })
  it("Claude's spare hook outlives it too", async () => {
    const g = slowGuard()
    const t0 = Date.now()
    const hook = join(process.cwd(), 'src', 'main', 'shell-guard', 'bin', 'helm-guard-hook.mjs')
    const r = await node(['--import', pathToFileURL(join(dir, 'short-fetch.mjs')).href, hook, `${await g.start()}/claude/c1`], JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'rm -rf ~/elsewhere' }, cwd: '/Users/you/work/site' }))
    expect(r).toEqual({ code: 0, stdout: '{}', stderr: '' })
    expect(Date.now() - t0).toBeGreaterThanOrEqual(CARD_MS - 50)
    g.stop()
  })
})

describe('a card nobody answers', () => {
  const del = 'rm -rf ~/elsewhere'
  /** A card that stays up until its asker is gone. `state` shows what became of it. */
  const hanging = (o: Partial<ConstructorParameters<typeof ShellGuardServer>[0]> = {}) => {
    const state = { cards: 0, takenDown: 0 }
    const g = made({
      ask: (_c, _card, gone) =>
        new Promise<boolean>((resolve) => {
          state.cards++
          gone?.addEventListener('abort', () => {
            state.takenDown++
            resolve(false)
          })
        }),
      ...o
    }).g
    return { g, state }
  }

  it.each(['claude', 'pi'] as const)('%s is told the truth when the wait runs out, and the card comes off the screen', async (engine) => {
    const { g, state } = hanging({ waitMs: 60 })
    const d = await g.decide(q(del, engine))
    expect(d).toEqual({ allow: false, reason: guardNoAnswer('Delete ~/elsewhere?', 60) })
    expect((d as { reason: string }).reason).toBe(
      'Not run. Tinihero asked the user to allow this (delete ~/elsewhere) and no answer came in 1 second, so Tinihero stopped waiting and closed the question. Do other work, or tell the user what you need and run it again when they are back.'
    )
    expect((d as { reason: string }).reason).not.toContain('could not check')
    expect(state).toEqual({ cards: 1, takenDown: 1 })
  })
  it('the real wait is 55 minutes, said in minutes', () => {
    expect(GUARD_WAIT_MS).toBe(55 * 60_000)
    expect(guardNoAnswer('Delete ~/elsewhere and 3 more?', GUARD_WAIT_MS)).toContain('(delete ~/elsewhere and 3 more) and no answer came in 55 minutes')
  })
  it('over HTTP each brain reads it in its own shape', async () => {
    const { g } = hanging({ waitMs: 60 })
    const base = await g.start()
    const post = (path: string, body: string) => fetch(`${base}/${path}`, { method: 'POST', body }).then((r) => r.json())
    const text = guardNoAnswer('Delete ~/elsewhere?', 60)
    expect(await post('pi/c1', JSON.stringify({ tool: 'bash', command: del, cwd: '/Users/you/work/site' }))).toEqual({ block: true, reason: text })
    expect(await post('claude/c1', JSON.stringify({ tool_name: 'Bash', tool_input: { command: del }, cwd: '/Users/you/work/site' }))).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: text } })
    g.stop()
  })
  it('an answer in time is still the user\'s answer, and nothing is taken down twice', async () => {
    const seen: boolean[] = []
    const g = made({
      waitMs: 5000,
      ask: (_c, _card, gone) =>
        new Promise<boolean>((resolve) => {
          gone?.addEventListener('abort', () => seen.push(true))
          setTimeout(() => resolve(true), 30)
        })
    }).g
    expect(await g.decide(q(del))).toEqual({ allow: true })
    const no = made({ waitMs: 5000 }, false).g
    expect(await no.decide(q(del))).toEqual({ allow: false, reason: DENIED_MESSAGE })
  })
  it('the asker goes away while the card is up: the card comes off the screen', async () => {
    const { g, state } = hanging()
    const base = new URL(await g.start())
    const body = JSON.stringify({ tool: 'bash', command: del, cwd: '/Users/you/work/site' })
    const req = request({ host: base.hostname, port: base.port, path: `${base.pathname}/pi/c1`, method: 'POST', agent: false, headers: { 'content-length': Buffer.byteLength(body) } })
    req.on('error', () => undefined)
    req.end(body)
    await vi.waitFor(() => expect(state.cards).toBe(1))
    expect(state.takenDown).toBe(0)
    // What the end of a brain's process looks like from here: its connection closes with no answer read.
    req.destroy()
    await vi.waitFor(() => expect(state.takenDown).toBe(1))
    g.stop()
  })
  it('a card stays up while its asker waits', async () => {
    const { g, state } = hanging()
    const base = new URL(await g.start())
    const body = JSON.stringify({ tool: 'bash', command: del, cwd: '/Users/you/work/site' })
    const req = request({ host: base.hostname, port: base.port, path: `${base.pathname}/pi/c1`, method: 'POST', agent: false, headers: { 'content-length': Buffer.byteLength(body) } })
    req.on('error', () => undefined)
    req.end(body)
    await vi.waitFor(() => expect(state.cards).toBe(1))
    await new Promise((r) => setTimeout(r, 300))
    expect(state.takenDown).toBe(0)
    req.destroy()
    g.stop()
  })
})

describe('a Hero on Windows and on the Mac', () => {
  const places = {
    darwin: { workspace: '/Users/you/work/site', outside: 'rm -rf /Users/you/Documents/old', inside: 'rm -rf node_modules', root: 'rm -rf /etc/x' },
    win32: { workspace: 'C:\\Users\\you\\work\\site', outside: 'rm -rf /c/Users/you/Documents/old', inside: 'rm -rf node_modules', root: 'rm -rf /c/Windows/x' }
  } as const
  const run = async (platform: 'darwin' | 'win32', access: 'full' | 'ask', which: 'outside' | 'inside' | 'root', answer: boolean) => {
    const p = places[platform]
    const { g, asked } = made({ platform, accessOf: () => access, workspaceOf: () => p.workspace }, answer)
    const decision = await g.decide({ engine: 'pi', chatId: 'c1', tool: 'bash', command: p[which], cwd: p.workspace })
    return { allow: decision.allow, cards: asked.length }
  }
  it.each(['outside', 'root'] as const)('deleting %s the task shows one card on both', async (which) => {
    expect(await run('win32', 'full', which, true)).toEqual({ allow: true, cards: 1 })
    expect(await run('darwin', 'full', which, true)).toEqual({ allow: true, cards: 1 })
    expect(await run('win32', 'full', which, false)).toEqual({ allow: false, cards: 1 })
    expect(await run('darwin', 'full', which, false)).toEqual({ allow: false, cards: 1 })
  })
  it('deleting inside the task never asks on either', async () => {
    expect(await run('win32', 'full', 'inside', false)).toEqual({ allow: true, cards: 0 })
    expect(await run('darwin', 'full', 'inside', false)).toEqual({ allow: true, cards: 0 })
  })
  it('"Ask for approval" leaves it to the brain\'s own card on both', async () => {
    expect(await run('win32', 'ask', 'outside', false)).toEqual({ allow: true, cards: 0 })
    expect(await run('darwin', 'ask', 'outside', false)).toEqual({ allow: true, cards: 0 })
  })
})
