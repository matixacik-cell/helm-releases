/**
 * The ChatGPT chat against FakeCodex (scripts/lib/fake-codex.mjs): the real JSON-RPC path,
 * a scratch HOME/CODEX_HOME, no network, no account.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { CodexChat } from './codex-chat'
import { CodexServers } from './codex-servers'
import { CliEngine } from '.'
import { SubscriptionAccountPool } from '../../subscriptions/account-pool'
import { LiveTrace, measureHandover } from '../../computer/live/timing'
import { randomUUID } from 'node:crypto'

const FAKE = resolve(__dirname, '../../../../scripts/lib/fake-codex.mjs')
let dir: string
let codexHome: string
let logFile: string

function launch() {
  return {
    program: { launcher: { kind: 'node' as const, path: FAKE }, helmOwned: false },
    env: { HOME: dir, CODEX_HOME: codexHome, PATH: process.env.PATH ?? '', HELM_FAKE_CODEX_LOG: logFile },
    nodeRunner: process.execPath
  }
}

function chat(extra: Partial<ConstructorParameters<typeof CodexChat>[0]> = {}) {
  const events: EngineEvent[] = []
  const c = new CodexChat({ chatId: 'c1', projectDir: dir, access: 'full', model: 'chatgpt/gpt-6.1-sol', ...extra }, (e) => events.push(e), { launch })
  return { c, events }
}

const calls = () =>
  readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown>; approvalAnswer?: unknown })

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-codex-'))
  codexHome = join(dir, '.codex')
  mkdirSync(codexHome, { recursive: true })
  writeFileSync(join(codexHome, 'fake-auth.json'), JSON.stringify({ email: 'amy@example.com', plan: 'plus' }))
  logFile = join(dir, 'calls.jsonl')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('CodexChat on FakeCodex', () => {
  it('reuses the warmed app-server and one thread for a Live handoff and a typed reply', async () => {
    const { c } = chat()
    const phases: string[] = []
    try {
      c.warm()
      await vi.waitFor(() => expect(calls().map(call => call.method)).toContain('initialize'))
      expect(calls().some(call => call.method === 'turn/start')).toBe(false)
      const message = { text: 'Draw a square.' }
      measureHandover(message, new LiveTrace(randomUUID(), 'codex', line => phases.push(line.split(' ')[3]!)))
      await c.send(message)
      await c.send({ text: 'Make it smaller.' })
      const methods = calls().map(call => call.method)
      expect(methods.filter(method => method === 'initialize')).toHaveLength(1)
      expect(methods.filter(method => method === 'thread/start')).toHaveLength(1)
      expect(methods.filter(method => method === 'turn/start')).toHaveLength(2)
      expect(phases).toEqual(['chat_process_ready', 'chat_message_sent', 'chat_model_stream'])
    } finally { await c.dispose() }
  })

  it('reuses the initialized process across idle chats, then resumes the first chat by id', async () => {
    const engine = new CliEngine({ codex: launch, state: async () => ({ installed: true, connected: true }) })
    const events: EngineEvent[] = []
    const open = (chatId: string, access: 'full' | 'ask') => engine.startChat({ chatId, projectDir: dir, access, model: 'chatgpt/gpt-6.1-sol' }, e => events.push(e))
    const a = await open('a', 'full')
    const b = await open('b', 'ask')
    try {
      await a.send({ text: 'first only' })
      const pid = a.childPid?.()
      const id = a.sessionId
      await b.send({ text: 'second only' })
      expect(b.childPid?.()).toBe(pid)
      expect(b.sessionId).not.toBe(id)
      expect(a.childPid?.()).toBeUndefined()
      await a.send({ text: 'first again' })
      expect(a.sessionId).toBe(id)
      expect(calls().filter(c => c.method === 'initialize')).toHaveLength(1)
      expect(calls().filter(c => c.method === 'thread/unsubscribe')).toHaveLength(2)
      expect(calls().filter(c => c.method === 'turn/start').map(c => c.params?.approvalPolicy)).toEqual(['never', 'untrusted', 'never'])
      expect(calls().findLast(c => c.method === 'thread/resume')?.params).toMatchObject({ threadId: id, excludeTurns: true })
      expect(events.filter(e => e.type === 'message-done').map(e => [e.chatId, e.text])).toEqual([
        ['a', 'Hello from ChatGPT. You said: first only'],
        ['b', 'Hello from ChatGPT. You said: second only'],
        ['a', 'Hello from ChatGPT. You said: first again']
      ])
    } finally { await engine.dispose() }
  })

  it('isolates an outstanding approval, Stop and a crash from another chat', async () => {
    const servers = new CodexServers()
    const make = (chatId: string) => {
      const events: EngineEvent[] = []
      const c = new CodexChat({ chatId, projectDir: dir, access: 'ask' }, e => events.push(e), { launch, servers })
      return { c, events }
    }
    const a = make('a')
    const b = make('b')
    try {
      const asking = a.c.send({ text: 'late subagent edit' })
      await expect.poll(() => a.events.some(e => e.type === 'approval-request')).toBe(true)
      await b.c.send({ text: 'independent' })
      const bPid = b.c.childPid()
      expect(a.c.childPid()).not.toBe(bPid)
      expect(b.events.some(e => e.type === 'approval-request')).toBe(false)
      await a.c.cancel()
      await asking
      expect(a.events.filter(e => e.type === 'approval-done')).toMatchObject([{ allowed: false }])
      expect(a.events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'cancelled' })
      expect(b.c.childPid()).toBe(bPid)

      const bId = b.c.sessionId
      const working = b.c.send({ text: 'ask' })
      await expect.poll(() => b.events.some(e => e.type === 'approval-request')).toBe(true)
      process.kill(bPid!, 'SIGKILL')
      await working
      expect(b.events.filter(e => e.type === 'approval-done')).toMatchObject([{ allowed: false }])
      expect(b.events.filter(e => e.type === 'error')).toHaveLength(1)
      expect(b.events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'error' })
      await b.c.send({ text: 'resume after the crash' })
      expect(b.c.sessionId).toBe(bId)
      expect(b.c.childPid()).not.toBe(bPid)
    } finally { await servers.dispose() }
  })

  it('expires idle processes and reopens the same thread after auth changes', async () => {
    const servers = new CodexServers(150)
    const c = new CodexChat({ chatId: 'a', projectDir: dir, access: 'full' }, () => {}, { launch, servers })
    try {
      await c.send({ text: 'hello' })
      const id = c.sessionId
      const pid = c.childPid()
      writeFileSync(join(codexHome, 'auth.json'), '{}')
      await c.send({ text: 'using refreshed auth' })
      expect(c.sessionId).toBe(id)
      expect(c.childPid()).not.toBe(pid)
      await expect.poll(() => c.childPid()).toBeUndefined()
      await c.send({ text: 'after idle' })
      expect(c.sessionId).toBe(id)
      expect(calls().filter(c => c.method === 'initialize')).toHaveLength(3)
    } finally { await servers.dispose() }
  })

  it('keeps compatible launchers separated by account and workspace', async () => {
    const servers = new CodexServers()
    const pool = new SubscriptionAccountPool(join(dir, 'accounts.json'))
    const folder = join(dir, 'other')
    mkdirSync(folder)
    const make = (chatId: string, projectDir: string, id: string) => new CodexChat(
      { chatId, projectDir, access: 'full' }, () => {}, {
        launch, servers, subscription: { id, pool, strictResume: false, limit() {} }
      }
    )
    try {
      const a = make('a', dir, 'account-one')
      await a.send({ text: 'hello first' })
      const b = make('b', dir, 'account-two')
      await b.send({ text: 'hello second' })
      const c = make('c', folder, 'account-one')
      await c.send({ text: 'hello third' })
      expect(new Set([a.childPid(), b.childPid(), c.childPid()]).size).toBe(3)
      expect(calls().filter(call => call.method === 'initialize')).toHaveLength(3)
      expect(calls().filter(call => call.method === 'thread/unsubscribe')).toEqual([])
    } finally { await servers.dispose() }
  })

  it('does not lend an idle server once its owner starts closing it', async () => {
    const servers = new CodexServers()
    const a = new CodexChat({ chatId: 'a', projectDir: dir, access: 'full' }, () => {}, { launch, servers })
    const b = new CodexChat({ chatId: 'b', projectDir: dir, access: 'full' }, () => {}, { launch, servers })
    try {
      await a.send({ text: 'first' })
      const pid = a.childPid()
      await Promise.all([a.dispose(), b.send({ text: 'second' })])
      expect(b.childPid()).toBeTypeOf('number')
      expect(b.childPid()).not.toBe(pid)
    } finally { await servers.dispose() }
  })

  it('a turn streams the answer, reports the session, usage and ends complete', async () => {
    const { c, events } = chat()
    await c.send({ text: 'hi there' })
    await c.dispose()
    const types = events.map((e) => e.type)
    expect(types[0]).toBe('session')
    expect(types).toContain('text-delta')
    expect(events.find((e) => e.type === 'message-done')).toMatchObject({ text: 'Hello from ChatGPT. You said: hi there' })
    expect(types).toContain('usage')
    expect(types.at(-2)).toBe('turn-mark')
    expect(events.at(-1)).toEqual({ type: 'turn-done', chatId: 'c1', reason: 'complete' })
    const start = calls().find((x) => x.method === 'thread/start')!.params!
    expect(start).toMatchObject({ model: 'gpt-6.1-sol', approvalPolicy: 'never', sandbox: 'danger-full-access', cwd: dir })
    expect(String(start.developerInstructions)).toContain('## Your tools in this chat')
    // ChatGPT's own level stands when none was picked: nothing is claimed.
    expect(String(start.developerInstructions)).not.toContain('effort level')
  })

  it('starts a Dot with its own tools and brief, with local command execution off', async () => {
    const { c } = chat({
      instructions: 'You are Beacon, Morgan’s Dot.',
      dot: { id: 'beacon' },
      browser: { url: 'http://127.0.0.1:12', token: 'bound-token', binDir: '/helm/bin', nodePath: process.execPath,
        dot: { browser: true, terminal: true }, handoff: true }
    })
    try {
      await c.send({ text: 'What can you do?' })
      expect(calls().find((call) => call.method === 'thread/start')?.params).toMatchObject({
        sandbox: 'read-only',
        developerInstructions: expect.stringContaining('Morgan’s Dot'),
        config: {
          features: { shell_tool: false, unified_exec: false },
          mcp_servers: { 'helm-browser': { env: { HELM_DOT_TOOLS: '1', HELM_BROWSER_CHAT: 'c1', HELM_BROWSER_HANDOFF: '1' } } }
        }
      })
    } finally {
      await c.dispose()
    }
  })

  it('lets Codex prepare compaction without sending a separate Tinihero turn', async () => {
    const { c } = chat({ backgroundCompact: true })
    try {
      await c.send({ text: 'Hi again' })
      expect(calls().find((call) => call.method === 'thread/start')?.params).toMatchObject({
        config: { features: { async_compaction: true } }
      })
      expect(calls().filter((call) => call.method === 'turn/start')).toHaveLength(1)
      expect(calls().some((call) => call.method === 'thread/compact/start')).toBe(false)
    } finally {
      await c.dispose()
    }
  })

  it('a saved picture reaches the chat as the file Codex wrote', async () => {
    const { c, events } = chat()
    await c.send({ text: 'draw a picture of a whale' })
    await c.dispose()
    const shown = events.find((e) => e.type === 'generated-image') as Extract<EngineEvent, { type: 'generated-image' }> | undefined
    expect(shown).toMatchObject({ id: 'call_img_1' })
    expect(shown?.path.endsWith(`${join('generated_images', 'whale.png')}`)).toBe(true)
    expect(existsSync(shown!.path)).toBe(true)
    expect(events.find((e) => e.type === 'tool-start' && (e as { tool?: string }).tool === 'image_generation')).toMatchObject({ title: 'Making an image' })
  })

  it('the Fast switch: turn/start asks for the tier; off = null (normal speed) on the next turn', async () => {
    const { c } = chat()
    await c.send({ text: 'hi there', fast: 'priority' })
    await c.send({ text: 'and again' })
    await c.dispose()
    const turns = calls().filter((x) => x.method === 'turn/start')
    expect(turns.map((t) => t.params!.serviceTier)).toEqual(['priority', null])
  })

  it('inline image bytes with no path are saved and shown', async () => {
    const { c, events } = chat()
    await c.send({ text: 'a quick sketch of a whale' })
    await c.dispose()
    const shown = events.find((e) => e.type === 'generated-image') as Extract<EngineEvent, { type: 'generated-image' }> | undefined
    expect(shown?.path).toBe(join(dir, 'generated_images', 'call_img_1.png'))
    expect(existsSync(shown!.path)).toBe(true)
    expect(events.find((e) => e.type === 'tool-end' && (e as { id?: string }).id === 'call_img_1')).toMatchObject({ ok: true, title: 'Made an image' })
  })

  it('tool steps, a file change and the plan reach the timeline', async () => {
    const { c, events } = chat()
    await c.send({ text: 'use a tool please' })
    await c.dispose()
    const starts = events.filter((e) => e.type === 'tool-start')
    expect(starts.map((e) => (e as { title: string }).title)).toEqual([expect.stringMatching(/Listed|Looked|files|folder/i), 'Created notes.md'])
    expect(events.filter((e) => e.type === 'tool-end').every((e) => (e as { ok: boolean }).ok)).toBe(true)
    expect(events.some((e) => e.type === 'todos')).toBe(true)
  })

  it('releases tool output and replies when their turns end', async () => {
    const { c } = chat()
    try {
      for (let i = 0; i < 3; i++) await c.send({ text: 'use a tool please' })
      expect(c['fileApprovals'].size).toBe(0)
    } finally {
      await c.dispose()
    }
  })

  it.each(['allow', 'decline', 'stop', 'follow-up allow', 'follow-up decline', 'follow-up stop'])('keeps a subagent edit open after the parent answers (%s)', async (scenario) => {
    const answer = scenario.split(' ').at(-1)
    const { c, events } = chat({ access: 'ask' })
    const sent = c.send({ text: 'late subagent edit ' + scenario })
    try {
      await expect.poll(() => events.find((e) => e.type === 'approval-request'), { timeout: 4000 }).toMatchObject({ title: 'Created notes.md', detail: 'notes.md' })
      expect(events.some((e) => e.type === 'turn-done')).toBe(false)
      if (answer === 'stop') await c.cancel()
      else await c.respond(events.find((e) => e.type === 'approval-request')!.requestId, answer === 'allow')
      await sent
      expect(events.filter((e) => e.type === 'turn-done')).toMatchObject([{ reason: answer === 'stop' ? 'cancelled' : 'complete' }])
      if (answer === 'stop') {
        expect(c.childPid()).toBeUndefined()
        expect(events.findLast((e) => e.type === 'tool-end')).toMatchObject({ summary: 'Stopped' })
      } else {
        expect(calls().find((x) => x.approvalAnswer)?.approvalAnswer).toEqual({ decision: answer === 'allow' ? 'accept' : 'decline' })
        expect(events.findLast((e) => e.type === 'tool-end')).toMatchObject({ detail: answer === 'allow' ? 'Created notes.md' : 'Declined' })
      }
    } finally {
      await c.dispose()
    }
  })

  it.each(['use a tool with file approval', 'ask before installing'])('Bypass permissions accepts by itself: %s', async (text) => {
    const { c, events } = chat()
    try {
      await c.send({ text })
      expect(events.filter((e) => e.type === 'approval-request')).toEqual([])
      expect(calls().find((x) => x.approvalAnswer)?.approvalAnswer).toEqual({ decision: 'accept' })
    } finally {
      await c.dispose()
    }
  })

  it('file approvals still show the file while its edit is running', async () => {
    const { c, events } = chat({ access: 'ask' })
    const sent = c.send({ text: 'use a tool with file approval' })
    try {
      for (let i = 0; i < 100 && !events.some((e) => e.type === 'approval-request'); i++) await new Promise((r) => setTimeout(r, 20))
      const approval = events.find((e) => e.type === 'approval-request') as Extract<EngineEvent, { type: 'approval-request' }>
      expect(approval).toMatchObject({ kind: 'write', title: 'Created notes.md', detail: 'notes.md' })
      await c.respond(approval.requestId, true)
      await sent
    } finally {
      await c.dispose()
    }
  })

  it('Ask for approval: the command waits for the card; Deny declines it', async () => {
    const { c, events } = chat({ access: 'ask' })
    const sent = c.send({ text: 'ask before installing' })
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'approval-request'); i++) await new Promise((r) => setTimeout(r, 20))
    const req = events.find((e) => e.type === 'approval-request') as Extract<EngineEvent, { type: 'approval-request' }>
    expect(req).toMatchObject({ kind: 'bash', title: expect.stringMatching(/Install/i), detail: 'npm install left-pad', toolId: 'call_rm_1' })
    await c.respond(req.requestId, false)
    await sent
    await c.dispose()
    expect(events.find((e) => e.type === 'tool-end')).toMatchObject({ ok: false, summary: 'Not allowed' })
    expect(calls().find((x) => x.approvalAnswer)?.approvalAnswer).toEqual({ decision: 'decline' })
    expect(calls().find((x) => x.method === 'thread/start')!.params).toMatchObject({ approvalPolicy: 'untrusted' })
  })

  it('gives a fresh approval card its own id after reopening a thread', async () => {
    let session: string | undefined
    const ids: string[] = []
    for (let turn = 0; turn < 2; turn++) {
      const { c, events } = chat({ access: 'ask', ...(session ? { resumeSessionId: session } : {}) })
      const sent = c.send({ text: 'ask before installing' })
      try {
        for (let i = 0; i < 100 && !events.some((e) => e.type === 'approval-request'); i++) await new Promise((r) => setTimeout(r, 20))
        const approval = events.find((e) => e.type === 'approval-request') as Extract<EngineEvent, { type: 'approval-request' }>
        ids.push(approval.requestId)
        await c.respond(approval.requestId, false)
        await sent
        session = c.sessionId
      } finally {
        await c.dispose()
      }
    }
    expect(new Set(ids).size).toBe(2)
    expect(calls().filter((call) => call.approvalAnswer)).toHaveLength(2)
  })

  it('a plan-limit error is one plain line and the turn ends with error', async () => {
    const { c, events } = chat()
    await c.send({ text: 'hit the limit' })
    await c.dispose()
    expect(events.filter((e) => e.type === 'error')).toEqual([
      { type: 'error', chatId: 'c1', message: 'Your ChatGPT plan hit its usage limit for now. Try again later, or pick another model.' }
    ])
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'error' })
  })

  it('Stop interrupts the turn', async () => {
    const { c, events } = chat()
    const sent = c.send({ text: 'slow answer please' })
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'text-delta'); i++) await new Promise((r) => setTimeout(r, 20))
    await c.cancel()
    await sent
    await c.dispose()
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'cancelled' })
    expect(calls().some((x) => x.method === 'turn/interrupt')).toBe(true)
  })

  it('steer reaches the running turn', async () => {
    const { c, events } = chat()
    const sent = c.send({ text: 'slow answer please' })
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'text-delta'); i++) await new Promise((r) => setTimeout(r, 20))
    expect(await c.steer({ text: 'shorter please' }, 's1')).toBe(true)
    await c.cancel()
    await sent
    await c.dispose()
    expect(events).toContainEqual({ type: 'steered', chatId: 'c1', steerId: 's1' })
  })

  it('signed out: the turn says to sign in again', async () => {
    rmSync(join(codexHome, 'fake-auth.json'))
    const { c, events } = chat()
    await c.send({ text: 'hi' })
    await c.dispose()
    expect(events.find((e) => e.type === 'error')).toMatchObject({ message: 'ChatGPT needs you to sign in again: Settings > Subscriptions > ChatGPT > Add account.' })
  })

  it('resume uses the saved thread; compact runs', async () => {
    const { c, events } = chat({ resumeSessionId: 'thr_saved' })
    await c.compact()
    await c.dispose()
    expect(calls().find((x) => x.method === 'thread/resume')?.params).toMatchObject({ threadId: 'thr_saved' })
    expect(events.map((e) => e.type)).toEqual(['usage', 'compacted', 'turn-done'])
    expect(events.find((e) => e.type === 'compacted')).toMatchObject({ tokensAfter: 3000 })
  })

  it('its own thread is gone: a fresh start, ONE plain notice, the real error in the log', async () => {
    const lines: string[] = []
    const events: EngineEvent[] = []
    const c = new CodexChat({ chatId: 'c1', projectDir: dir, access: 'full', model: 'chatgpt/gpt-6.2-sol', resumeSessionId: 'gone-thr-1' }, (e) => events.push(e), { launch, log: (l) => lines.push(l) })
    await c.send({ text: 'hi' })
    await c.send({ text: 'again' })
    await c.dispose()
    expect(calls().filter((x) => x.method === 'thread/start')).toHaveLength(1)
    expect(events.filter((e) => e.type === 'error')).toEqual([{ type: 'error', chatId: 'c1', message: "Couldn't find the earlier ChatGPT conversation, so this one starts fresh." }])
    expect(events.find((e) => e.type === 'session')).toMatchObject({ sessionId: expect.stringMatching(/^thr_/) })
    expect(lines).toEqual([expect.stringMatching(/^chat=c1 codex thread\/resume gone-thr-1 failed, started fresh: no rollout found for thread id gone-thr-1$/)])
  })

  // Every resumed ChatGPT chat said "Codex could not resume
  // this conversation on the selected account." Codex 0.173 refuses thread/resume `path` without the
  // experimental API, and Helm sent it whenever it found the rollout file. FakeCodex refuses it the same way.
  it('a plan chat resumes its thread by id only (never `path`), on the same account', async () => {
    const first = chat()
    await first.c.send({ text: 'hi' })
    await first.c.dispose()
    const thread = (first.events.find((e) => e.type === 'session') as { sessionId: string }).sessionId
    const events: EngineEvent[] = []
    const subscription = { id: 'local-chatgpt', strictResume: true, pool: new SubscriptionAccountPool(dir), limit: () => undefined }
    const c = new CodexChat({ chatId: 'c1', projectDir: dir, access: 'full', model: 'chatgpt/gpt-6.2-astra', resumeSessionId: thread }, (e) => events.push(e), { launch, subscription })
    await c.send({ text: 'r u on fast mode rn?', fast: 'priority' })
    await c.dispose()
    const resume = calls().find((x) => x.method === 'thread/resume')!.params!
    expect(resume).toMatchObject({ threadId: thread })
    expect(resume).not.toHaveProperty('path')
    expect(events.some((e) => e.type === 'error')).toBe(false)
    expect(events.find((e) => e.type === 'message-done')).toMatchObject({ text: 'Hello from ChatGPT. You said: r u on fast mode rn?' })
  })

  it('a thread Codex cannot open goes on in a fresh one that hears the visible chat: no dead chat, no error', async () => {
    const lines: string[] = []
    const events: EngineEvent[] = []
    const subscription = { id: 'local-chatgpt', strictResume: true, pool: new SubscriptionAccountPool(dir), limit: () => undefined }
    const c = new CodexChat({ chatId: 'c1', projectDir: dir, access: 'full', model: 'chatgpt/gpt-6.2-astra', resumeSessionId: 'gone-thr-2' }, (e) => events.push(e), { launch, subscription, log: (l) => lines.push(l) })
    const context = '(Note from Tinihero: earlier messages)\n- User: Yolo\n- ChatGPT: Hey Morgan! What are we working on today?'
    await c.send({ text: 'hi', subscriptionContext: context })
    await c.send({ text: 'and again', subscriptionContext: context })
    await c.dispose()
    expect(events.some((e) => e.type === 'error')).toBe(false)
    expect(calls().filter((x) => x.method === 'thread/start')).toHaveLength(1)
    const said = calls().filter((x) => x.method === 'turn/start').map((x) => ((x.params!.input as { text?: string }[])[0]!.text))
    expect(said[0]).toMatch(/^Continue the same Tinihero chat\. The earlier messages below are context\./)
    expect(said[0]).toContain('- ChatGPT: Hey Morgan! What are we working on today?')
    expect(said[0]!.endsWith('\n\nhi')).toBe(true)
    // Once only: the fresh thread holds it from then on.
    expect(said[1]).toBe('and again')
    expect(lines).toEqual([expect.stringMatching(/^chat=c1 codex thread\/resume gone-thr-2 failed, started fresh: no rollout found for thread id gone-thr-2$/)])
  })

  it('a turn on its own thread after a model switch resumes it with no notice', async () => {
    const first = chat()
    await first.c.send({ text: 'hi' })
    await first.c.dispose()
    const thread = (first.events.find((e) => e.type === 'session') as { sessionId: string }).sessionId
    const { c, events } = chat({ resumeSessionId: thread, model: 'chatgpt/gpt-6-luna' })
    await c.send({ text: 'hello again' })
    await c.dispose()
    expect(calls().filter((x) => x.method === 'thread/resume').map((x) => x.params?.threadId)).toEqual([thread])
    expect(events.some((e) => e.type === 'error')).toBe(false)
  })

  it('the engine one-shot answers from an ephemeral thread', async () => {
    const e = new CliEngine({ codex: launch, state: async () => ({ installed: true, connected: true }) })
    const text = await e.oneShot!({ prompt: 'recap', model: 'chatgpt/gpt-6-luna', cwd: dir })
    expect(text).toMatch(/Hello from ChatGPT/)
    expect(calls().find((x) => x.method === 'thread/start')?.params).toMatchObject({ ephemeral: true, model: 'gpt-6-luna', approvalPolicy: 'never' })
  })
})

describe('Codex missing for a moment (an update swapping it)', () => {
  const gone = { kind: 'exe' as const, path: '/nonexistent/helm-test/codex' }

  it('not found, then its file gone at spawn, then there: the turn runs, no error', async () => {
    let looks = 0
    const sometimes = () => {
      const n = looks++
      if (n === 0) return null // not found
      if (n === 1) return { ...launch(), program: { launcher: gone, helmOwned: false } } // found, gone at spawn (ENOENT)
      return launch()
    }
    const events: EngineEvent[] = []
    const c = new CodexChat({ chatId: 'c1', projectDir: dir, access: 'full', model: 'chatgpt/gpt-6.1-sol' }, (e) => events.push(e), { launch: sometimes })
    await c.send({ text: 'hi there' })
    await c.dispose()
    expect(looks).toBe(3)
    expect(events.some((e) => e.type === 'error')).toBe(false)
    expect(events.find((e) => e.type === 'message-done')).toMatchObject({ text: 'Hello from ChatGPT. You said: hi there' })
    expect(events.at(-1)).toEqual({ type: 'turn-done', chatId: 'c1', reason: 'complete' })
  })

  it('really not installed: one plain error after looking for a while', async () => {
    const events: EngineEvent[] = []
    const c = new CodexChat({ chatId: 'c1', projectDir: dir, access: 'full', model: 'chatgpt/gpt-6.1-sol' }, (e) => events.push(e), { launch: () => null, programWaitMs: 600 })
    await c.send({ text: 'hi' })
    await c.dispose()
    expect(events.filter((e) => e.type === 'error').map((e) => (e as { message: string }).message)).toEqual([expect.stringMatching(/Codex is not installed/)])
    expect(events.at(-1)).toEqual({ type: 'turn-done', chatId: 'c1', reason: 'error' })
  })

  it('the user\'s Stop while it looks: stopped, no error', async () => {
    const events: EngineEvent[] = []
    const c = new CodexChat({ chatId: 'c1', projectDir: dir, access: 'full', model: 'chatgpt/gpt-6.1-sol' }, (e) => events.push(e), { launch: () => null })
    const sending = c.send({ text: 'hi' })
    await new Promise((r) => setTimeout(r, 60))
    await c.cancel()
    await sending
    await c.dispose()
    expect(events.some((e) => e.type === 'error')).toBe(false)
    expect(events.at(-1)).toEqual({ type: 'turn-done', chatId: 'c1', reason: 'cancelled' })
  })
})
