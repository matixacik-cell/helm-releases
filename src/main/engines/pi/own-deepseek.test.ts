// DeepSeek on the user's own server entry (helm-custom/bleeding_edge), on the bundled Pi against the fake server:
// what each thinking level really sends, and what the user sees when the server refuses one.
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { normalizeChoice, parseEffort } from '@shared/models'
// @ts-expect-error plain JS test server
import { startFakeOpenAI } from '../../../../scripts/lib/fake-openai.mjs'
import { createPiEngine } from './index'
import { buildModelsJson } from './config'

const NAME = 'bleeding_edge'
const MODEL = 'helm-custom/' + NAME
const KEY = 'ZZ-TEST-own-server-key'
const cleanup: (() => void)[] = []
afterEach(() => { for (const f of cleanup.splice(0).reverse()) f() })

type Entry = { compat: object; models: Record<string, unknown>[] }

/** `texts` sent one after another. `asMain`: Pi reads the entry as Helm wrote it before 23.12.2026. */
async function chat(effort: string | undefined, o: { key?: boolean; refuseLevel?: boolean; asMain?: boolean; texts?: string[]; name?: string } = {}) {
  const NAME = o.name ?? 'bleeding_edge'
  const MODEL = 'helm-custom/' + NAME
  const dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-own-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const server = await startFakeOpenAI({ model: NAME, refuseLevel: !!o.refuseLevel })
  cleanup.push(() => server.close())
  const engine = createPiEngine({
    agentDir: join(dir, 'pi'), env: { HOME: dir, PATH: '' },
    spawn: ((command: string, args: string[], options: { env: Record<string, string> }) => {
      if (o.asMain) {
        const file = join(options.env.PI_CODING_AGENT_DIR!, 'models.json')
        const json = JSON.parse(readFileSync(file, 'utf8')) as { providers: Record<string, Entry> }
        const own = json.providers['helm-custom']!
        own.compat = { supportsDeveloperRole: false }
        own.models = own.models.map(({ thinkingLevelMap: _map, ...m }) => ({ ...m, reasoning: false }))
        writeFileSync(file, JSON.stringify(json))
      }
      return spawn(command, args, options)
    }) as never,
    providers: {
      key: (p) => (o.key !== false && p === 'custom' ? KEY : undefined),
      custom: () => ({ baseUrl: server.url, model: NAME, label: 'ZZ-TEST server' }),
      launcher: () => ({ launcher: { kind: 'node', path: join(process.cwd(), 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js') }, nodePath: process.execPath })
    }
  })
  const events: EngineEvent[] = []
  const c = await engine.startChat({
    chatId: 'ZZ-TEST', model: MODEL, ...(o.key === false ? {} : { keyModel: MODEL }), projectDir: dir, access: 'full', ...(effort === undefined ? {} : { effort })
  }, (e) => events.push(e))
  try { for (const text of o.texts ?? ['ZZ-TEST']) await c.send({ text }) } finally { await c.dispose() }
  const sent = (server.log as { method: string; body?: string }[]).filter((r) => r.method === 'POST').map((r) => r.body!.replaceAll(dir, '<dir>').replace(/call_\d+/g, 'call'))
  return {
    sent, levels: sent.map((b) => (JSON.parse(b) as { reasoning_effort?: string }).reasoning_effort),
    notes: events.flatMap((e) => (e.type === 'computer-note' ? [e.message] : [])),
    errors: events.flatMap((e) => (e.type === 'error' ? [e.message] : [])),
    answers: events.flatMap((e) => (e.type === 'message-done' ? [e.text] : [])),
    ends: events.flatMap((e) => (e.type === 'turn-done' ? [e.reason] : []))
  }
}
const pick = (level: string) => normalizeChoice('deepseek', { model: MODEL, effort: parseEffort('deepseek', level, MODEL)! }).effort
const HELLO = 'Hello from the fake model.'
const PLAIN = 'This server does not accept an effort level.'
/** What the AI is told about its level, in each request. */
const told = (body: string) => /This chat's (?:effort level is [^.]+|server does not accept an effort level[^.]*)\./.exec(body)?.[0]

describe('DeepSeek on the user\'s own server', () => {
  it('Off, and a level saved before levels were sent, send exactly what Tinihero sent before: no thinking field', async () => {
    const texts = ['ZZ-TEST\nlive edit ZZ-TEST.txt', 'ZZ-TEST again']
    const before = await chat('medium', { asMain: true, texts })
    expect(before.sent.length).toBe(4)
    for (const effort of ['off', 'medium', 'high', undefined]) {
      const now = await chat(effort, { texts })
      // Byte for byte (the scratch folder and the fake server's own call numbers aside).
      expect(now.sent).toEqual(before.sent)
      expect(now.ends).toEqual(['complete', 'complete'])
    }
    for (const body of before.sent) expect(Object.keys(JSON.parse(body) as object).filter((k) => /reason|think|effort|template/.test(k))).toEqual([])
  }, 120_000)

  it.each(['low', 'high', 'max'])('%s is really sent, and nothing else changes', async (level) => {
    const off = JSON.parse((await chat('off')).sent[0]!) as object
    const { sent, answers, notes } = await chat(pick(level))
    const name = level[0]!.toUpperCase() + level.slice(1)
    expect(sent.map(told)).toEqual([`This chat's effort level is ${name}.`])
    expect(JSON.parse(sent[0]!.replace(`effort level is ${name}.`, 'effort level is Off.'))).toEqual({ ...off, reasoning_effort: level })
    expect([answers, notes]).toEqual([[HELLO], []])
  }, 60_000)

  it('a server that refuses the level: the same message goes once more without it, and one line says so', async () => {
    const r = await chat(pick('high'), { refuseLevel: true, texts: ['ZZ-TEST one', 'ZZ-TEST two'] })
    expect(r.levels).toEqual(['high', undefined, undefined])
    expect(r.answers).toEqual([HELLO, HELLO])
    expect(r.ends).toEqual(['complete', 'complete'])
    expect([r.notes, r.errors]).toEqual([[PLAIN + ' This chat goes on without one.'], []])
    // The AI hears the truth in the very request that carries no level.
    expect(r.sent.map(told)).toEqual(["This chat's effort level is High.", ...Array(2).fill("This chat's server does not accept an effort level, so it runs without one.")])
  }, 60_000)

  it('a model Tinihero knows nothing about: the picked level is sent, and a refusal is dropped the same way', async () => {
    const level = parseEffort('deepseek', 'medium', 'helm-custom/zz-mine')!
    const ok = await chat(level, { name: 'zz-mine' })
    expect([ok.levels, ok.sent.map(told), ok.notes]).toEqual([['medium'], ["This chat's effort level is Medium."], []])
    const no = await chat(level, { name: 'zz-mine', refuseLevel: true })
    expect([no.levels, no.answers, no.notes]).toEqual([['medium', undefined], [HELLO], [PLAIN + ' This chat goes on without one.']])
    // Levels saved while none was sent still send none.
    expect((await chat('low', { name: 'zz-mine' })).levels).toEqual([undefined])
  }, 90_000)

  it('a refusal that is about something else is asked once more and then shown, with no word about thinking', async () => {
    const r = await chat(pick('high'), { texts: ['ZZ-TEST\nfail long'] })
    expect(r.levels).toEqual(['high', undefined])
    expect(r.ends).toEqual(['error'])
    expect(r.notes).toEqual([])
    expect(r.errors.join()).not.toContain('thinking')
  }, 60_000)

  it('a server without a key: the level is sent, and a refusal is dropped the same way', async () => {
    const r = await chat(pick('high'), { key: false, refuseLevel: true })
    expect([r.levels, r.answers, r.notes, r.errors]).toEqual([['high', undefined], [HELLO], [PLAIN + ' This chat goes on without one.'], []])
    expect((await chat(pick('high'), { key: false })).levels).toEqual(['high'])
  }, 60_000)

  it('any other model on the user\'s own server takes the three common levels', () => {
    const entry = (model: string) => (buildModelsJson('', { gate: false, custom: { baseUrl: 'http://x/v1', model } }) as { providers: Record<string, Entry> }).providers['helm-custom']!
    expect(entry('qwen3-coder').compat).toEqual({ supportsDeveloperRole: false, supportsReasoningEffort: true })
    expect(entry('qwen3-coder').models[0]).toEqual({ id: 'qwen3-coder', name: 'qwen3-coder', reasoning: true, thinkingLevelMap: { minimal: null, low: 'low', medium: 'medium', high: 'high' }, input: ['text'], contextWindow: 128000, maxTokens: 16000 })
    expect(entry(NAME).models[0]).toMatchObject({ reasoning: true, input: ['text'], contextWindow: 128000, maxTokens: 16000 })
  })
})
