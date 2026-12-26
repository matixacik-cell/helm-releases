/**
 * Live smoke test: a real 1-turn chat through the Claude engine.
 * `--model haiku`, one short prompt, in a throwaway scratch folder.
 * Prints every mapped EngineEvent so a human can eyeball the stream.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { createClaudeEngine } from '../index'
import { refusal } from '../../../../../scripts/lib/safe-run.mjs'

// The no-real-files rule: a real model with a real shell only ever runs caged.
const refused = refusal({ env: process.env, realModel: true })
if (refused) throw new Error(`REFUSED by the no-real-files rule: ${refused}`)

it('real Claude turn (haiku): health, session, tool, text, usage, turn-done', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'helm-claude-smoke-'))
  writeFileSync(join(dir, 'index.html'), '<html><head><title>Tinihero smoke</title></head><body><h1>Hi</h1></body></html>\n')
  const engine = createClaudeEngine()
  const events: EngineEvent[] = []
  // process.stdout directly: vitest swallows console.log of passing tests.
  const say = (line: string) => process.stdout.write(`[smoke] ${line}\n`)
  const print = (e: EngineEvent) => {
    events.push(e)
    const { chatId: _chatId, ...rest } = e
    say(JSON.stringify(rest))
  }
  try {
    const health = await engine.health()
    say(`health: ${JSON.stringify(health)}`)
    expect(health.ok).toBe(true)

    const chat = await engine.startChat({ chatId: 'smoke', projectDir: dir, access: 'full', model: 'haiku' }, print)
    const started = Date.now()
    await chat.send({ text: 'Read index.html with the Read tool, then tell me its <title> in under 8 words.' })
    say(`turn took ${((Date.now() - started) / 1000).toFixed(1)}s, session ${chat.sessionId}`)
    await chat.dispose()

    const turnDone = events.filter((e) => e.type === 'turn-done')
    expect(turnDone).toEqual([{ type: 'turn-done', chatId: 'smoke', reason: 'complete' }])
    expect(events.some((e) => e.type === 'session')).toBe(true)
    expect(events.some((e) => e.type === 'tool-start' && e.kind === 'read')).toBe(true)
    expect(events.some((e) => e.type === 'message-done' && /smoke/i.test(e.text))).toBe(true)
    expect(events.some((e) => e.type === 'usage' && e.limitTokens > 0)).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
