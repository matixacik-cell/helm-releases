import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LONG_FILE_NOTE_PI, PI_REPLY_CUT, REPLY_CUT_SUMMARY, replyCutAnswer } from '@shared/waits'
import { buildModelsJson, buildPiArgs } from './config'
import { PiEventMapper } from './mapper'
import { REPLY_LIMIT_EXTENSION_SOURCE } from './reply-limit'

type Handler = (event: Record<string, unknown>, ctx?: unknown) => Promise<unknown>
/** Pi's own answer for a tool call cut off by the reply-size cap, word for word. */
const piLine = (tool: string) => `Tool call "${tool}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`
const result = (text: string, o: Record<string, unknown> = {}) => ({ role: 'toolResult', toolCallId: 't1', toolName: 'write', content: [{ type: 'text', text }], isError: true, timestamp: 1, ...o })

describe('a tool call cut off by the reply-size cap', () => {
  let dir: string
  let onEnd: Handler
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'helm-reply-limit-'))
    const file = join(dir, 'ext.mjs')
    writeFileSync(file, REPLY_LIMIT_EXTENSION_SOURCE)
    const mod = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as { default: (pi: unknown) => void }
    mod.default({ on: (name: string, h: Handler) => name === 'message_end' && (onEnd = h) })
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it("Pi still says the line this extension looks for (check after every Pi upgrade)", () => {
    const scoped = join(process.cwd(), 'node_modules', '@earendil-works')
    const file = [join(scoped, 'pi-coding-agent', 'node_modules', '@earendil-works', 'pi-agent-core'), join(scoped, 'pi-agent-core')].map((d) => join(d, 'dist', 'agent-loop.js')).find((f) => existsSync(f))
    expect(file).toBeDefined()
    const loop = readFileSync(file!, 'utf8')
    expect(loop).toContain('was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.')
    expect(PI_REPLY_CUT.test(piLine('write'))).toBe(true)
  })

  it('a cut write: told it was not written, that the same call fails again, and to write in parts', async () => {
    const original = result(piLine('write'))
    const out = (await onEnd({ type: 'message_end', message: original }, { model: { maxTokens: 32000 } })) as { message: Record<string, unknown> }
    const text = (out.message.content as { text: string }[])[0]!.text
    expect(text).toBe(
      "Not run: your reply hit the size limit for one reply (about 32,000 tokens, thinking included) before this write call was complete, so nothing was written. Sending the same call again will be cut off the same way. Do it in parts: write the first part of the file (at most about 400 lines) with write, then add the rest in further steps with edit (replace the file's last line with that line plus the next part)."
    )
    expect(text).toBe(replyCutAnswer('write', 32000))
    expect(text).not.toContain('Re-issue')
    // Pi only swaps in a message of the same role; the rest of it is kept.
    expect(out.message).toMatchObject({ role: 'toolResult', toolCallId: 't1', toolName: 'write', isError: true, timestamp: 1 })
  })
  it('another tool, and a model whose cap is unknown', async () => {
    const out = (await onEnd({ type: 'message_end', message: result(piLine('bash'), { toolName: 'bash' }) }, {})) as { message: { content: { text: string }[] } }
    expect(out.message.content[0]!.text).toBe(replyCutAnswer('bash'))
    expect(out.message.content[0]!.text).toContain('before this bash call was complete, so nothing was done.')
  })
  it('everything else is left alone', async () => {
    expect(await onEnd({ type: 'message_end', message: result('ENOENT: no such file') })).toBeUndefined()
    expect(await onEnd({ type: 'message_end', message: result(piLine('write'), { isError: false }) })).toBeUndefined()
    expect(await onEnd({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: piLine('write') }] } })).toBeUndefined()
    expect(await onEnd({ type: 'message_end', message: { role: 'user', content: piLine('write') } })).toBeUndefined()
  })

  it('every Pi chat loads it', () => {
    const args = buildPiArgs({ sessionDir: '/s', access: 'full', systemPrompt: '', replyLimitExtension: '/x/helm-reply-limit.js' })
    expect(args.join(' ')).toContain('--extension /x/helm-reply-limit.js')
  })
  it('the model is told up front, with a part size that fits the smallest cap Tinihero sets', () => {
    expect(LONG_FILE_NOTE_PI).toContain('Never put a long file into one write call')
    expect(LONG_FILE_NOTE_PI).toContain('at most about 400 lines')
    const json = JSON.stringify(buildModelsJson('http://gate.test/v1', { gate: true, custom: { baseUrl: 'http://x/v1', model: 'm', label: 'm' } }))
    const caps = [...json.matchAll(/"maxTokens":(\d+)/g)].map((m) => Number(m[1]))
    // A long line of code is about 15 tokens: 400 lines must fit several times over, thinking included.
    expect(Math.min(...caps)).toBeGreaterThanOrEqual(400 * 15 * 2)
  })
  it('the step row gets short words, not the text meant for the model', () => {
    const events: Record<string, unknown>[] = []
    const mapper = new PiEventMapper({ chatId: 'c', emit: (e) => events.push(e as Record<string, unknown>), scrub: (s) => s })
    mapper.beginTurn()
    mapper.handle({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'write', args: { path: 'game.html' } })
    mapper.handle({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'write', result: { content: [{ type: 'text', text: piLine('write') }] }, isError: true })
    expect(events.find((e) => e.type === 'tool-end')).toMatchObject({ ok: false, summary: REPLY_CUT_SUMMARY })
  })
})
