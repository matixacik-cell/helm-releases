/** Subagents on Pi: the REAL Pi 1.5.1 with Tinihero's extensions, against the fake model server (free, no network). */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { EngineChat, EngineEvent, StartChatOptions } from '@shared/engine'
import type { TokenSpend } from '@shared/token-activity'
// @ts-expect-error plain JS test server
import { startFakeOpenAI } from '../../../../scripts/lib/fake-openai.mjs'
import { buildPiArgs, TOOLS } from './config'
import { createPiEngine, type PiEngineOptions } from './index'
import { SUBAGENT_NOTE, SUBAGENTS_AT_ONCE, subagentArgs } from './subagent'

const PI = join(process.cwd(), 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js')
let fake: { url: string; log: { method: string; body?: string }[]; close: () => void }
let dir: string
let projectDir: string
let chat: EngineChat | undefined
beforeAll(async () => { fake = await startFakeOpenAI({ model: 'fake-coder' }) })
afterAll(() => { fake.close() })
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-subagent-'))
  projectDir = join(dir, 'project')
  mkdirSync(projectDir)
  fake.log.length = 0
})
afterEach(async () => {
  await chat?.dispose()
  chat = undefined
  rmSync(dir, { recursive: true, force: true })
})

async function start(over: Partial<StartChatOptions> = {}, engine: Partial<PiEngineOptions> = {}, onEvent?: (e: EngineEvent) => void) {
  const events: EngineEvent[] = []
  const spends: TokenSpend[] = []
  const eng = createPiEngine({
    agentDir: join(dir, 'pi-agent'), sessionDir: join(dir, 'pi-sessions'), env: { HOME: dir, USER: 'test', TMPDIR: tmpdir() },
    gateToken: 'not-a-real-token', gateUrl: fake.url, recordSpend: (s) => spends.push(s),
    providers: {
      key: () => undefined, gate: () => ({ baseUrl: fake.url, key: 'not-a-real-token' }), custom: () => null,
      launcher: () => ({ launcher: { kind: 'node', path: PI }, nodePath: process.execPath })
    },
    ...engine
  })
  chat = await eng.startChat({ chatId: 'chat-1', projectDir, access: 'full', ...over }, (e) => { events.push(e); onEvent?.(e) })
  return { chat, events, spends }
}
const agent = (description: string, prompt: string) => ({ tool: 'Agent', args: { description, prompt } })
/** All in one message, so they run at the same time. */
const together = (...calls: object[]) => `FAKE TOGETHER: ${JSON.stringify(calls)}`
const commands = (...list: unknown[]) => `FAKE COMMANDS: ${JSON.stringify(list)}`
const ends = (events: EngineEvent[]) => events.filter((e) => e.type === 'tool-end')
const requests = () => fake.log.filter((l) => l.method === 'POST').map((l) => JSON.parse(l.body!) as { model: string; reasoning_effort?: string; messages: { role: string; content: unknown }[]; tools: { function: { name: string } }[] })
const isChild = (r: ReturnType<typeof requests>[number]) => JSON.stringify(r.messages[0]).includes('You are a subagent')

describe('the launch of a subagent', () => {
  it('is the chat’s own, without its session, its connectors and the Agent tool', () => {
    const own = buildPiArgs({ sessionDir: '/s', access: 'ask', systemPrompt: '--session is a word here', sessionFile: '/s/1.jsonl', model: 'openai/gpt', effort: 'high', guardExtension: '/x/helm-guard.js', approvalExtension: '/x/helm-approval.js', shellLimitExtension: '/x/helm-shell-limit.js', subagentExtension: '/x/helm-subagent.js', mcpExtension: '/x/helm-mcp.js', ownMcp: true })
    expect(own[own.indexOf('--tools') + 1]!.split(',')).toContain('Agent')
    const child = subagentArgs(own, TOOLS.full, SUBAGENT_NOTE)
    expect(child[child.indexOf('--tools') + 1]).toBe(TOOLS.full.join(','))
    expect(child.filter((_, i) => child[i - 1] === '--extension')).toEqual(['/x/helm-guard.js', '/x/helm-shell-limit.js', '/x/helm-approval.js'])
    for (const flag of ['--model', '--thinking', '--session-dir', '--mode']) expect(child[child.indexOf(flag) + 1]).toBe(own[own.indexOf(flag) + 1])
    expect(child).not.toContain('/s/1.jsonl')
    expect(child).toContain('--session is a word here')
    expect(child.slice(-3)).toEqual(['--no-session', '--append-system-prompt', SUBAGENT_NOTE])
  })

  it.each([['plan mode', { plan: true }], ['a chat that only reads', { readonlyExtension: '/x/helm-readonly.js' }], ['the cage', { cage: true }], ['a model without tools', { chatOnly: true }]])('%s has none', (_name, more) => {
    const args = buildPiArgs({ sessionDir: '/s', access: 'full', systemPrompt: '', subagentExtension: '/x/helm-subagent.js', ...more })
    expect(args.join(' ')).not.toMatch(/Agent|helm-subagent/)
  })
})

describe('subagents in a chat', () => {
  it('one step each: running, then the report; same model and effort, no subagents of its own, usage counts', async () => {
    const { chat, events, spends } = await start({ effort: 'high' })
    await chat.send({ text: together(agent('Write the footer', commands('echo hi > footer.txt', 'pwd'))) })
    expect(events.filter((e) => e.type === 'tool-start')).toMatchObject([{ kind: 'other', title: 'Running a subagent: Write the footer', tool: 'Agent' }])
    expect(ends(events)).toMatchObject([{ ok: true, title: 'Ran a subagent: Write the footer', detail: expect.stringContaining('DONE. OUTPUTS') }])
    expect(readFileSync(join(projectDir, 'footer.txt'), 'utf8')).toBe('hi\n')
    const [parent, child] = [requests().filter((r) => !isChild(r)), requests().filter(isChild)]
    expect(child.length).toBe(3)
    expect(child[0]).toMatchObject({ model: parent[0]!.model, reasoning_effort: 'high' })
    expect(parent[0]!.reasoning_effort).toBe('high')
    expect(parent[0]!.tools.map((t) => t.function.name)).toContain('Agent')
    expect(child[0]!.tools.map((t) => t.function.name).sort()).toEqual([...TOOLS.full].sort())
    // The report is all the chat's own AI gets.
    expect(JSON.stringify(parent.at(-1)!.messages)).toContain('DONE. OUTPUTS')
    expect(spends).toHaveLength(requests().length)
    const usage = events.filter((e) => e.type === 'usage')
    expect(usage.at(-1)!.turnOutputTokens).toBe(spends.reduce((n, s) => n + s.output, 0))
    // Its context never moves the chat's meter.
    expect(new Set(usage.map((u) => u.usedTokens)).size).toBe(parent.length)
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'complete' })
  }, 60_000)

  it(`runs ${SUBAGENTS_AT_ONCE} at a time, the rest wait`, async () => {
    const { chat, events } = await start()
    const n = SUBAGENTS_AT_ONCE + 1
    const script = (i: number) => commands(`echo start >> log.txt; sleep 1; echo end >> log.txt; echo ${i}`)
    await chat.send({ text: together(...Array.from({ length: n }, (_, i) => agent(`Job ${i}`, script(i)))) })
    expect(ends(events).map((e) => e.ok)).toEqual(Array(n).fill(true))
    let now = 0
    let most = 0
    for (const line of readFileSync(join(projectDir, 'log.txt'), 'utf8').trim().split('\n')) most = Math.max(most, (now += line === 'start' ? 1 : -1))
    expect(most).toBeGreaterThan(1)
    expect(most).toBeLessThanOrEqual(SUBAGENTS_AT_ONCE)
  }, 60_000)

  it('Ask for approval: the card is in the chat, Deny keeps the command from running', async () => {
    const answers = [true, false]
    const { chat, events } = await start({ access: 'ask' }, {}, (e) => {
      if (e.type === 'approval-request') void chat.respond(e.requestId, answers.shift()!)
    })
    await chat.send({ text: together(agent('Two files', commands('touch yes.txt', 'touch no.txt'))) })
    expect(events.filter((e) => e.type === 'approval-request').map((e) => e.title)).toEqual(['Run touch yes.txt', 'Run touch no.txt'])
    expect([existsSync(join(projectDir, 'yes.txt')), existsSync(join(projectDir, 'no.txt'))]).toEqual([true, false])
  }, 60_000)

  it('the shell guard holds: no answer from it, no command', async () => {
    const { chat, events } = await start({ guard: { url: 'http://127.0.0.1:9/none' } })
    await chat.send({ text: together(agent('Try it', commands('touch through.txt'))) })
    expect(existsSync(join(projectDir, 'through.txt'))).toBe(false)
    expect(ends(events)[0]!.detail).toMatch(/Tinihero/)
  }, 60_000)

  it('Stop ends all of them, with what they started', async () => {
    const { chat, events } = await start()
    const job = (i: number) => agent(`Job ${i}`, commands(`echo up > up${i}.txt; sleep 4; echo late > late${i}.txt`))
    const turn = chat.send({ text: together(job(1), job(2)) })
    while (!existsSync(join(projectDir, 'up1.txt')) || !existsSync(join(projectDir, 'up2.txt'))) await new Promise((r) => setTimeout(r, 50))
    await chat.cancel()
    await turn
    expect(ends(events)).toMatchObject([1, 2].map(() => ({ ok: false, summary: 'Stopped', title: expect.stringMatching(/^Ran a subagent: Job/) })))
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'cancelled' })
    await new Promise((r) => setTimeout(r, 4500))
    expect(existsSync(join(projectDir, 'late1.txt')) || existsSync(join(projectDir, 'late2.txt'))).toBe(false)
  }, 60_000)

  it('one that fails says so in plain words, and the chat goes on', async () => {
    const { chat, events } = await start()
    await chat.send({ text: together(agent('Broken', 'Now:\nfail account')) })
    expect(ends(events)).toMatchObject([{ ok: false, summary: 'Failed', detail: expect.stringContaining('verified') }])
    expect(events.at(-1)).toMatchObject({ type: 'turn-done', reason: 'complete' })
  }, 60_000)

  it('a silent AI service does not hold it forever', async () => {
    const { chat, events } = await start({}, { env: { HOME: dir, USER: 'test', TMPDIR: tmpdir(), HELM_STALL_MS: '1500' } })
    await chat.send({ text: together(agent('Quiet', 'start late 30')) })
    expect(ends(events)).toMatchObject([{ ok: false, summary: 'Failed', detail: expect.stringContaining('stopped answering') }])
  }, 60_000)
})
