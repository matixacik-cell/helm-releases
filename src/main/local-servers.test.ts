/** Ollama and LM Studio on this computer, against stand-ins. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { LocalServerFinder } from './local-servers'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'helm-local-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const shows: Record<string, object> = {
  'llama4:8b': { capabilities: ['completion', 'tools', 'vision'], model_info: { 'llama.context_length': 131072 } },
  'poet:1b': { capabilities: ['completion'] },
  'nomic-embed-text': { capabilities: ['embedding'] }
}
const answers = (url: string, body?: string): object | undefined => ({
  'http://127.0.0.1:11434/api/tags': { models: Object.keys(shows).map((name) => ({ name })) },
  'http://127.0.0.1:11434/api/show': shows[JSON.parse(body ?? '{}').model as string],
  'http://127.0.0.1:1234/api/v0/models': { data: [{ id: 'qwen4-vl', type: 'vlm', max_context_length: 32768 }, { id: 'bge', type: 'embeddings' }] }
} as Record<string, object | undefined>)[url]

it('finds every chat model of both, says what each can do, and leaves the others out', async () => {
  const finder = new LocalServerFinder({ file: join(dir, 'off.json'), fetchImpl: async (url, init) => Response.json(answers(String(url), init?.body as string) ?? {}) })
  expect(await finder.look()).toEqual({
    ollama: { address: 'http://127.0.0.1:11434', models: [{ id: 'llama4:8b', images: true, context: 131072 }, { id: 'poet:1b', tools: false }] },
    lmstudio: { address: 'http://127.0.0.1:1234', models: [{ id: 'qwen4-vl', images: true, context: 32768 }] }
  })
  // Stopped by hand: it stays off after the next look, until it is used again.
  finder.setOff('ollama', true)
  expect((await finder.look()).ollama?.off).toBe(true)
  finder.setOff('ollama', false)
  expect((await finder.look()).ollama?.off).toBeUndefined()
})

it('one that is not running is simply not there', async () => {
  const finder = new LocalServerFinder({ file: join(dir, 'off.json'), fetchImpl: async () => { throw new TypeError('fetch failed') } })
  expect(await finder.look()).toEqual({})
})
