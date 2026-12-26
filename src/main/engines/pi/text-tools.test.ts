import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { TEXT_TOOL_CORRECTION, TEXT_TOOL_GAVE_UP } from '@shared/text-tool-calls'
import { buildPiArgs } from './config'
import { PiEventMapper } from './mapper'
import { TEXT_TOOLS_EXTENSION_SOURCE, stepsFromText } from './text-tools'

type Handler = (event: Record<string, unknown>, ctx?: unknown) => Promise<unknown>
type Msg = { role: string; content: Record<string, unknown>[]; stopReason?: string }

async function loadExtension(tools?: string[]): Promise<Record<string, Handler>> {
  const dir = mkdtempSync(join(tmpdir(), 'helm-text-tools-'))
  const file = join(dir, `ext-${Math.random().toString(36).slice(2)}.mjs`)
  writeFileSync(file, TEXT_TOOLS_EXTENSION_SOURCE)
  const mod = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as { default: (pi: unknown) => void }
  const on: Record<string, Handler> = {}
  mod.default({ on: (name: string, h: Handler) => (on[name] = h), ...(tools ? { getActiveTools: () => tools } : {}) })
  rmSync(dir, { recursive: true, force: true })
  return on
}
const reply = (text: string, extra: Record<string, unknown>[] = []): Msg => ({ role: 'assistant', content: [{ type: 'text', text }, ...extra], stopReason: 'stop' })

describe("Tinihero's text-tools extension inside Pi", () => {
  let on: Record<string, Handler>
  beforeAll(async () => {
    on = await loadExtension()
  })
  const end = async (m: Msg) => ((await on.message_end!({ type: 'message_end', message: m })) as { message: Msg } | undefined)?.message
  const settle = () => on.agent_before_settle!({ type: 'agent_before_settle' })
  const newRequest = () => on.before_agent_start!({ type: 'before_agent_start', messageType: 'user' })

  it('a well-formed text call becomes a real tool call Pi runs', async () => {
    await newRequest()
    const m = await end(reply('Writing it.\n<invoke name="write">\n<parameter name="path">index.html</parameter>\n<parameter name="content"><h1>Hi</h1></parameter>\n</invoke>\n<function_results>{"ok":true}</function_results>\nThe file was written successfully.'))
    expect(m!.stopReason).toBe('toolUse')
    expect(m!.content[0]).toEqual({ type: 'text', text: 'Writing it.' })
    expect(m!.content[1]).toMatchObject({ type: 'toolCall', name: 'write', arguments: { path: 'index.html', content: '<h1>Hi</h1>' } })
    expect(String(m!.content[1]!.id)).toMatch(/^helm_text_/)
    expect(JSON.stringify(m)).not.toContain('function_results')
    expect(await settle()).toBeUndefined()
  })
  it('kept next to a real call in the same reply', async () => {
    await newRequest()
    const m = await end(reply('<tool_call>{"name":"bash","arguments":{"command":"ls"}}</tool_call>', [{ type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'a' } }]))
    expect(m!.content.map((b) => b.name)).toEqual(['bash', 'read'])
    expect(m!.stopReason).toBe('toolUse')
  })
  it('unreadable markup or a made-up result: cleaned, ONE correction, then one plain line', async () => {
    await newRequest()
    const first = await end(reply('Done!\n<function_results>{"ok":true}</function_results>'))
    expect(first!.content).toEqual([{ type: 'text', text: 'Done!' }])
    expect(first!.stopReason).toBe('stop')
    const fix = (await settle()) as { entries: { content: string; display: boolean }[]; continue: boolean }
    expect(fix.continue).toBe(true)
    expect(fix.entries[0]).toMatchObject({ type: 'custom_message', content: TEXT_TOOL_CORRECTION, display: false })
    const again = await end(reply('<tool_call>{"name": broken</tool_call>'))
    expect(again!.content).toEqual([{ type: 'text', text: TEXT_TOOL_GAVE_UP }])
    expect(await settle()).toBeUndefined()
    // The next request the user sends gets its own correction.
    await newRequest()
    await end(reply('<tool_call>{bad</tool_call>'))
    expect(await settle()).toMatchObject({ continue: true })
  })
  it('a correction run does not reset the count', async () => {
    await newRequest()
    await end(reply('<tool_call>{bad</tool_call>'))
    await settle()
    await on.before_agent_start!({ type: 'before_agent_start', messageType: 'custom' })
    const again = await end(reply('Here: <tool_call>{bad</tool_call>'))
    expect(again!.content).toEqual([{ type: 'text', text: 'Here:' }, { type: 'text', text: `\n\n${TEXT_TOOL_GAVE_UP}` }])
  })
  it('a computer call whose steps arrived as text runs, also with a bracket too many or too few', async () => {
    const steps = [{ do: 'draw', area: 'e280', strokes: [{ type: 'ellipse', cx: 500, cy: 500, rx: 350, ry: 350 }, 'M 330 610 Q 500 790 670 610'] }]
    const whole = JSON.stringify(steps)
    const call = (actions: unknown, name = 'mcp__helm_computer__computer'): Msg => ({ role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'c1', name, arguments: { action: 'act', app: 'Google Chrome', actions } }] })
    // As DeepSeek wrote them: one "}" after the last stroke, no "]" at the end.
    for (const written of [whole, whole.replace(']}]', '}]}]'), whole.slice(0, -1)])
      expect((await end(call(written)))!.content[0], written).toMatchObject({ id: 'c1', arguments: { action: 'act', app: 'Google Chrome', actions: steps } })
    // Cut off, not steps, a real list, another tool, a reply that hit its limit: left as it is.
    for (const other of [whole.slice(0, -8), '["cmd+t"]', '[]', 'open Chrome', '[{"id":"e1"}]', steps]) expect(await end(call(other))).toBeUndefined()
    expect(await end(call(whole, 'write'))).toBeUndefined()
    expect(await end({ ...call(whole.slice(0, -1)), stopReason: 'length' })).toBeUndefined()
    // Brackets and quotes inside a text are text.
    expect(stepsFromText('[{"do":"type","text":"a \\"]} b"}')).toEqual([{ do: 'type', text: 'a "]} b' }])
  })
  it('everything else is left alone', async () => {
    expect(await end(reply('A normal answer with `<invoke name="x">` in code.'))).toBeUndefined()
    expect(await on.message_end!({ type: 'message_end', message: { role: 'toolResult', content: [{ type: 'text', text: '<tool_call>{}</tool_call>' }] } })).toBeUndefined()
    expect(await end({ ...reply('<tool_call>{"name":"bash","arguments":{}}</tool_call>'), stopReason: 'error' })).toBeUndefined()
  })
})

describe('more families inside Pi', () => {
  it('Qwen3-coder and GLM become real calls; JSON only with the declared tools', async () => {
    const on = await loadExtension(['read', 'bash'])
    const end = async (text: string) => ((await on.message_end!({ type: 'message_end', message: reply(text) })) as { message: Msg } | undefined)?.message
    await on.before_agent_start!({ type: 'before_agent_start', messageType: 'user' })
    const q = await end('<tool_call>\n<function=bash>\n<parameter=command>\nls\n</parameter>\n</function>\n</tool_call>')
    expect(q!.content[0]).toMatchObject({ type: 'toolCall', name: 'bash', arguments: { command: 'ls' } })
    expect(q!.stopReason).toBe('toolUse')
    const g = await end('Reading.\n<tool_call>read\n<arg_key>path</arg_key>\n<arg_value>a.txt</arg_value>\n</tool_call>')
    expect(g!.content).toMatchObject([{ type: 'text', text: 'Reading.' }, { type: 'toolCall', name: 'read', arguments: { path: 'a.txt' } }])
    const j = await end('Checking.\n```json\n{"name":"read","arguments":{"path":"b.txt"}}\n```')
    expect(j!.content).toMatchObject([{ type: 'text', text: 'Checking.' }, { type: 'toolCall', name: 'read', arguments: { path: 'b.txt' } }])
    // A tool this chat does not have: a normal answer, left alone.
    expect(await end('```json\n{"name":"write","arguments":{"path":"c"}}\n```')).toBeUndefined()
    // No tool list from Pi at all: JSON stays text.
    const bare = await loadExtension()
    expect(await bare.message_end!({ type: 'message_end', message: reply('{"name":"read","arguments":{"path":"b"}}') })).toBeUndefined()
  })
})

describe('Pi launch', () => {
  const base = { sessionDir: '/s', access: 'full' as const, systemPrompt: 'P' }
  it('loads the text-tools extension', () => {
    const args = buildPiArgs({ ...base, textToolsExtension: '/x/helm-text-tools.js' })
    expect(args.join(' ')).toContain('--extension /x/helm-text-tools.js')
  })
  it('a chat-only model: no tools, no connectors, and a note to say so', () => {
    const args = buildPiArgs({ ...base, chatOnly: true, mcpExtension: '/x/mcp.js' })
    expect(args).toContain('--no-tools')
    expect(args).not.toContain('--tools')
    expect(args.join(' ')).not.toContain('/x/mcp.js')
    expect(args.filter((a) => a === '--append-system-prompt').length).toBe(2)
    expect(args.join(' ')).toMatch(/can't use tools/)
  })
})

describe('the screen never shows text-form tool calls', () => {
  function run(deltas: string[], final?: string) {
    const events: EngineEvent[] = []
    const m = new PiEventMapper({ chatId: 'c', emit: (e) => events.push(e), scrub: (s) => s, newMessageId: () => 'm' })
    m.handle({ type: 'message_start', message: { role: 'assistant' } })
    for (const delta of deltas) m.handle({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } })
    m.handle({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: final ?? deltas.join('') }] } })
    m.handle({ type: 'agent_settled' })
    const shown = events.flatMap((e) => (e.type === 'text-delta' ? [e.text] : [])).join('')
    const done = events.find((e) => e.type === 'message-done') as { text: string } | undefined
    return { shown, done: done?.text }
  }
  const raw = 'Let me check.\n\n<invoke name="bash">\n<parameter name="command">ls</parameter>\n</invoke>\n<function_results>a.txt</function_results>\nAll good.'
  it('streamed in small pieces, the markup never goes out', () => {
    const parts = raw.match(/.{1,3}/gs)!
    const r = run(parts, 'Let me check.')
    expect(r.shown).toBe('Let me check.\n\n')
    expect(r.done).toBe('Let me check.')
  })
  it('without the extension (fallback), the final text is cleaned too', () => {
    const r = run([raw])
    expect(r.shown).not.toContain('<invoke')
    expect(r.done).toBe('Let me check.')
  })
  it('normal answers stream as before, html included', () => {
    const t = 'Use <div> and a < b, see [docs].'
    expect(run(t.match(/.{1,2}/gs)!)).toEqual({ shown: t, done: t })
  })
})

