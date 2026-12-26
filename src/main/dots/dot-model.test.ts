/**
 * A Dot on the model its owner picked, for real: Helm's bundled Pi, the real dot tools, control server and
 * ChatManager, and a scripted model on 127.0.0.1. No network, no real key, no usage.
 */
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { DOTS_IPC, dotChatId, type DotTurn } from '@shared/dots'
import { DOT_KEY_NEEDS_PICK } from '@shared/dot-model'
import { applyBrainSetup } from '@shared/models'
import { ControlServer } from '../browser/control-server'
import { ChatManager } from '../chat-manager'
import { createPiEngine } from '../engines/pi'
import { DotService, type DotAutomations } from './service'
import { DotTools } from './tools'

const KEY = 'ZZ-TEST-own-key-1234'
const LOOK = { color: 'blue', shape: 'circle' } as const
const root = process.cwd()

let dir: string
const stop: (() => unknown)[] = []
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-dot-model-')) })
afterEach(async () => {
  for (const f of stop.splice(0).reverse()) await f()
  rmSync(dir, { recursive: true, force: true })
})

type Step = { tool: string; args: object } | { text: string }
type Request = { model: string; messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }

/** An OpenAI-shaped model that answers each request with the next step of its script. */
async function model(script: Step[]) {
  const requests: Request[] = []
  const auth: (string | undefined)[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += String(chunk)
    if (req.method !== 'POST') return void res.writeHead(404).end()
    auth.push(req.headers.authorization)
    const asked = JSON.parse(body) as Request
    requests.push(asked)
    const step = script[requests.length - 1] ?? { text: 'Done.' }
    const delta = 'text' in step
      ? { role: 'assistant', content: step.text }
      : { role: 'assistant', tool_calls: [{ index: 0, id: `call_${requests.length}`, type: 'function', function: { name: step.tool, arguments: JSON.stringify(step.args) } }] }
    const chunk = { id: 'ZZ-TEST', model: asked.model, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: 'text' in step ? 'stop' : 'tool_calls' }] }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  stop.push(() => { server.closeAllConnections(); server.close() })
  return { requests, auth, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }
}

/** Main's side of a Dot, wired like src/main/index.ts. `keys` = the providers with a key saved right now. */
async function app(url: string, keys: Set<string>) {
  const events: EngineEvent[] = []
  const asked: { title: string; detail: string }[] = []
  const pushed: [string, unknown][] = []
  const terminal: unknown[] = []
  const gmail = join(dir, 'gmail.json')
  writeFileSync(gmail, JSON.stringify({ threads: [{ id: 't1', subject: 'ZZ-TEST invoice' }], sent: [], drafts: [], calls: [] }))
  let answer = true
  let site = 200
  const automations: DotAutomations = { state: () => ({ automations: [], runs: [] }), save: (raw) => raw as never, remove: async () => undefined }
  const service = new DotService({
    dataDir: join(dir, 'state'), root: () => join(dir, 'dots'), owner: () => 'Mia',
    push: (channel, payload) => pushed.push([channel, payload]),
    automations: () => automations, connectorNames: async () => ['gmail'],
    watch: { get: async () => site, gh: async () => '[]', searchMail: async () => '[]' },
    billsKey: (m) => !m.startsWith('helm-custom/') || keys.has('custom')
  })
  stop.push(() => service.stop())
  const tools = new DotTools({
    service: () => service,
    // The relay to the dot's own computer, standing in for the Dots computer.
    computers: () => ({
      available: () => ({ browser: true, terminal: true }),
      run: async (_chat, command) => ({ ran: (command as { type?: string }).type ?? 'command' }),
      terminal: async (_chat, command) => { terminal.push(command); return { stdout: 'ZZ-TEST-from-its-computer', code: 0 } }
    }),
    resolve: async () => [{ name: 'gmail', scope: 'user', type: 'stdio', command: process.execPath, args: [join(root, 'scripts/lib/fake-gmail-mcp.mjs')], env: { FAKE_GMAIL_STATE: gmail } }],
    env: () => ({ PATH: process.env.PATH, HOME: dir }),
    ask: async (_chat, card) => { asked.push(card); return answer },
    emit: (e) => events.push(e)
  })
  const control = new ControlServer(tools, { scoped: true })
  const address = await control.start()
  stop.push(() => control.stop())
  const engine = createPiEngine({
    agentDir: join(dir, 'pi'), sessionDir: join(dir, 'sessions'), env: { HOME: dir, PATH: process.env.PATH ?? '' },
    providers: {
      key: (p) => (keys.has(p) ? KEY : undefined),
      custom: () => ({ baseUrl: url, model: 'ZZ-TEST-model', label: 'ZZ-TEST server' }),
      apiKeys: () => [...keys].filter((k) => k !== 'custom').map((provider) => ({ provider, tail: '1234', models: [{ id: 'ZZ-TEST-model', label: 'ZZ-TEST-model', hint: '' }] }) as never),
      launcher: () => ({ launcher: { kind: 'node', path: join(root, 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js') }, nodePath: process.execPath }),
      apiKeyFixtureBase: url
    }
  })
  const chats = new ChatManager(() => engine, (e) => events.push(e), {
    dots: {
      isDot: (id) => service.isDot(id),
      launch: (id, brain, caps) => service.launch(id, brain === 'deepseek' ? 'pi' : 'claude', caps),
      capabilities: (id) => tools.capabilities(id, false),
      browser: (id, caps) => ({ ...address, token: control.tokenFor(id), binDir: join(root, 'src/main/browser/bin'), nodePath: process.execPath, handoff: false, dot: { browser: caps.computer, terminal: caps.terminal } })
    },
    hooks: { onTurnStart: (id) => tools.start(id), onTurnEnd: (id) => tools.end(id) }
  })
  stop.push(() => chats.disposeAll())
  const say = async (dot: { id: string; dir: string; brain: string; model: string }, text: string) => {
    const chatId = dotChatId(dot.id)
    // Exactly what the window sends for a Dot: its brain and model, never a word about a key.
    await chats.start({ chatId, brain: dot.brain as 'deepseek', model: dot.model, projectDir: dot.dir, access: 'full' })
    await chats.send(chatId, { text })
  }
  return { service, chats, events, asked, pushed, terminal, say, gmail: () => JSON.parse(readFileSync(gmail, 'utf8')) as { sent: unknown[]; calls: { name: string }[] }, deny: () => { answer = false }, siteDown: () => { site = 500 } }
}

const results = (r: Request) => r.messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content))
const system = (r: Request) => JSON.stringify(r.messages.filter((m) => m.role === 'system' || m.role === 'developer'))

describe('a Dot on the model its owner picked', () => {
  // DeepSeek with the user's own key, another Chinese maker, OpenRouter, and the user's own server.
  it.each(['deepseek/ZZ-TEST-model', 'openrouter/ZZ-TEST-model', 'helm-custom/ZZ-TEST-model'])('%s: a whole turn with every kind of tool', async (id) => {
    const m = await model([
      { tool: 'dot_memory', args: { action: 'write', section: 'facts', key: 'ZZ dentist', text: 'The dentist is Dr. Lee.' } },
      { tool: 'dot_note', args: { file: 'notes/plan.md', text: '# ZZ-TEST plan' } },
      { tool: 'dot_apps', args: { app: 'gmail' } },
      { tool: 'dot_app', args: { app: 'gmail', tool: 'search_threads', arguments: { query: 'invoice' } } },
      { tool: 'dot_app', args: { app: 'gmail', tool: 'send_message', arguments: { to: 'zz@example.test', subject: 'ZZ', body: 'ZZ' } } },
      { tool: 'dot_approval', args: { action: 'Post the ZZ-TEST update', detail: 'ZZ-TEST words' } },
      { tool: 'dot_terminal', args: { command: 'echo hi' } },
      { tool: 'dot_message', args: { to: 'Penny', text: 'ZZ-TEST hello' } },
      { tool: 'dot_setup', args: { offer: 'Check the invoices every Monday?' } },
      { text: 'ZZ-TEST all done' }
    ])
    const a = await app(m.url, new Set([id.split('/')[0]!.replace('helm-', '')]))
    const dot = a.service.create({ name: 'Scout', look: LOOK, brain: 'deepseek', model: id, keyModel: id })
    a.service.create({ name: 'Penny', look: { color: 'red', shape: 'circle' } })
    await a.service.apply({ dotId: dot.id, card: { kind: 'app', app: 'gmail', why: '' } })
    await a.service.apply({ dotId: dot.id, card: { kind: 'job', role: 'ZZ-TEST', text: 'ZZ-TEST job' } })
    await a.service.apply({ dotId: dot.id, card: { kind: 'done', summary: 'Ready' } })
    await a.say(dot, 'ZZ-TEST do your job')

    const errors = a.events.flatMap((e) => (e.type === 'error' ? [e.message] : []))
    expect(errors).toEqual([])
    expect(a.events.flatMap((e) => (e.type === 'message-done' ? [e.text] : [])).at(-1)).toContain('ZZ-TEST all done')
    // Every request went to the picked model, with the Dot's tools and its own name for that model.
    expect(new Set(m.requests.map((r) => r.model))).toEqual(new Set(['ZZ-TEST-model']))
    const offered = m.requests[0]!.tools!.map((t) => t.function.name)
    expect(offered).toEqual(expect.arrayContaining(['dot_memory', 'dot_note', 'dot_apps', 'dot_app', 'dot_approval', 'dot_terminal', 'dot_message', 'dot_setup']))
    expect(system(m.requests[0]!)).toContain('ZZ-TEST-model')
    const got = results(m.requests.at(-1)!)
    expect(got).toHaveLength(9)
    expect(got.join('\n')).not.toMatch(/not found|Unknown tool|no longer running/i)
    // Each tool really did its work.
    expect(a.service.memoryOf(dot).list().map((e) => e.text)).toContain('The dentist is Dr. Lee.')
    expect(readFileSync(join(dot.dir, 'notes/plan.md'), 'utf8')).toContain('ZZ-TEST plan')
    expect(got[2]).toContain('search_threads')
    expect(got[3]).toContain('ZZ-TEST invoice')
    expect(a.gmail().sent).toHaveLength(1)
    expect(a.asked.map((c) => c.title)).toEqual(expect.arrayContaining(['Post the ZZ-TEST update']))
    expect(a.asked).toHaveLength(2)
    expect(a.terminal).toEqual(['echo hi'])
    expect(got[6]).toContain('ZZ-TEST-from-its-computer')
    expect(got[7]).toContain('sent')
    // The key reached only the provider, never the app's events.
    expect(new Set(m.auth)).toEqual(new Set([`Bearer ${KEY}`]))
    expect(JSON.stringify(a.events)).not.toContain(KEY)
  }, 60_000)

  it('a denied ask sends nothing', async () => {
    const id = 'deepseek/ZZ-TEST-model'
    const m = await model([{ tool: 'dot_app', args: { app: 'gmail', tool: 'send_message', arguments: { to: 'zz@example.test', subject: 'ZZ', body: 'ZZ' } } }, { text: 'ok' }])
    const a = await app(m.url, new Set(['deepseek']))
    const dot = a.service.create({ name: 'Scout', look: LOOK, brain: 'deepseek', model: id, keyModel: id })
    await a.service.apply({ dotId: dot.id, card: { kind: 'app', app: 'gmail', why: '' } })
    a.deny()
    await a.say(dot, 'ZZ-TEST send it')
    expect(a.asked).toHaveLength(1)
    expect(a.gmail().sent).toEqual([])
    expect(results(m.requests[1]!).join()).toContain('did not approve')
  }, 60_000)

  it('a watcher wakes it on its own model', async () => {
    const id = 'deepseek/ZZ-TEST-model'
    const m = await model([{ text: 'ZZ-TEST I looked' }])
    const a = await app(m.url, new Set(['deepseek']))
    const dot = a.service.create({ name: 'Scout', look: LOOK, brain: 'deepseek', model: id, keyModel: id })
    await a.service.apply({ dotId: dot.id, card: { kind: 'watch', watch: 'site', target: 'example.test', task: 'Say so', why: '', every: 1 } })
    await a.service.tick()
    // Watching costs no model call at all; only a hit does.
    expect(m.requests).toHaveLength(0)
    a.siteDown()
    const watch = a.service.get(dot.id)!.watches[0]!
    await a.service.checkOne(dot.id, watch.id)
    await a.service.checkOne(dot.id, watch.id)
    await vi.waitFor(() => expect(a.pushed.some(([c]) => c === DOTS_IPC.turn)).toBe(true))
    const turn = a.pushed.find(([c]) => c === DOTS_IPC.turn)![1] as DotTurn
    expect(turn).toMatchObject({ dotId: dot.id, chatId: dotChatId(dot.id) })
    await a.say(dot, turn.text)
    expect(m.requests.map((r) => r.model)).toEqual(['ZZ-TEST-model'])
  }, 60_000)

  it('never bills a key its owner did not allow for this Dot, and says so when the key is gone', async () => {
    const id = 'deepseek/ZZ-TEST-model'
    const m = await model([{ text: 'ZZ-TEST hi' }])
    const keys = new Set(['deepseek'])
    const a = await app(m.url, keys)
    const dot = a.service.create({ name: 'Scout', look: LOOK, brain: 'deepseek', model: id })
    await expect(a.say(dot, 'hi')).rejects.toThrow(DOT_KEY_NEEDS_PICK)
    expect(m.requests).toHaveLength(0)
    // The user's pick in the Dot's own settings: the next message answers.
    await a.say(a.service.update({ id: dot.id, brain: 'deepseek', model: id, keyModel: id }), 'hi')
    expect(m.requests).toHaveLength(1)
    keys.clear()
    await a.chats.dispose(dotChatId(dot.id))
    await expect(a.say(dot, 'hi')).rejects.toThrow(/pick another model/)
    expect(m.requests).toHaveLength(1)
  }, 60_000)
})

describe('whose yes it is', () => {
  const id = 'deepseek/deepseek-v4.1-flash'
  const make = async () => (await app('http://127.0.0.1:9', new Set(['deepseek']))).service

  it('no Dot is made on a monthly plan, or moved onto one', async () => {
    const s = await make()
    const plan = { brain: 'deepseek' as const, model: 'moonshotai-plan/k3.1-pro', keyModel: 'moonshotai-plan/k3.1-pro' }
    expect(() => s.create({ name: 'Scout', look: LOOK, ...plan })).toThrow('Your Kimi plan is for chats only.')
    const d = s.create({ name: 'Scout', look: LOOK, brain: 'deepseek', model: id, keyModel: id })
    expect(() => s.update({ id: d.id, ...plan })).toThrow('Your Kimi plan is for chats only.')
    expect(s.launch(dotChatId(d.id), 'pi')!.keyModel).toBe(id)
  })

  it('the welcome makes one Hero, however often it finishes (a crash, a reload, two clicks)', async () => {
    const s = await make()
    const first = s.create({ name: 'Nova', look: LOOK, welcome: true })
    const again = s.create({ name: 'Pip', look: LOOK, brain: 'deepseek', model: id, keyModel: id, welcome: true })
    expect([again.id, again.name, again.model]).toEqual([first.id, 'Pip', id])
    expect(s.launch(dotChatId(first.id), 'pi')!.keyModel).toBe(id)
    expect(s.create({ name: 'Scout', look: LOOK }).id).not.toBe(first.id)
    expect(s.get(first.id)!.name).toBe('Pip')
  })

  it('keeps the yes with that one model: another model, brain or a restart never carries it over', async () => {
    const s = await make()
    const d = s.create({ name: 'Scout', look: LOOK, brain: 'deepseek', model: id, keyModel: id })
    expect(s.launch(dotChatId(d.id), 'pi')!.keyModel).toBe(id)
    expect(s.update({ id: d.id, name: 'Scout 2', effort: 'high' }).keyModel).toBe(id)
    expect(s.update({ id: d.id, model: 'openrouter/z-ai/glm-5' }).keyModel).toBeUndefined()
    expect(s.launch(dotChatId(d.id), 'pi')!.keyModel).toBeUndefined()
    // A yes for some other model is no yes.
    expect(s.update({ id: d.id, model: id, keyModel: 'openrouter/z-ai/glm-5' }).keyModel).toBeUndefined()
    expect(s.update({ id: d.id, brain: 'claude', model: 'sonnet', keyModel: 'sonnet' }).keyModel).toBeUndefined()
    expect(existsSync(join(dir, 'state', 'dots.json'))).toBe(true)
  })

  it('an AI card on a key needs the user\'s press on a screen that said so', async () => {
    const s = await make()
    const d = s.create({ name: 'Scout', look: LOOK, brain: 'claude', model: 'sonnet' })
    const card = { kind: 'ai', brain: 'deepseek', model: id, why: '' }
    await expect(s.apply({ dotId: d.id, card })).rejects.toThrow(/bills your API key/)
    expect(s.get(d.id)).toMatchObject({ brain: 'claude', model: 'sonnet' })
    expect((await s.apply({ dotId: d.id, card, keyModel: id })).dot).toMatchObject({ brain: 'deepseek', model: id, keyModel: id })
  })

  it('a Dot can neither spend the user\'s key on a new Dot nor move one onto a key', async () => {
    const s = await make()
    // The live model list, as main gets it from a saved key.
    applyBrainSetup({ claude: { path: '/claude', loggedIn: true, auth: 'login' }, keys: ['deepseek'], keyTails: { deepseek: '1234' }, apiKeys: [{ provider: 'deepseek', tail: '1234', models: [{ id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', hint: '' }] }], gate: false, custom: null, pi: true, gitBash: true } as never)
    const boss = s.create({ name: 'Boss', look: LOOK, brain: 'deepseek', model: id, keyModel: id })
    s.onTurnStart(dotChatId(boss.id), 'Make a dot called Helper and one called Free. Their job: sort the ZZ-TEST mail every morning')
    const made = s.createFor(boss.id, { name: 'Helper', instructions: 'Sort the ZZ-TEST mail every morning' })
    expect(made).toMatchObject({ brain: 'deepseek', model: id })
    expect(made.keyModel).toBeUndefined()
    expect(s.needsKeyPick(made)).toBe(true)
    const free = s.createFor(boss.id, { name: 'Free', instructions: 'Sort the ZZ-TEST mail every morning', model: 'haiku' })
    expect(free).toMatchObject({ brain: 'claude', model: 'haiku' })
    expect(s.needsKeyPick(free)).toBe(false)
    expect(() => s.updateFor(boss.id, 'Free', { model: id })).toThrow(/only they can choose it/)
    expect(() => s.updateFor(boss.id, 'Free', { model: 'DeepSeek V4.1 Flash' })).toThrow(/only they can choose it/)
    expect(() => s.updateFor(boss.id, 'Free', { model: 'zz-no-such-model' })).toThrow(/No model called/)
    expect(s.get(free.id)).toMatchObject({ brain: 'claude', model: 'haiku' })
  })
})
