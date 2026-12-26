/**
 * The bundled Pi itself, offline: which address and inputs it really uses for an OpenRouter model
 * once Helm's models.json is in place. No request is sent (only `get_state`), the key is fake, HOME
 * and Pi's agent dir are fresh temp folders, and HELM_OPENROUTER_URL is not set (the real app's case).
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { OpenRouterModel } from '@shared/openrouter'
import { buildModelsJson } from './config'

const PI_CLI = join(process.cwd(), 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js')

let dirs: string[] = []
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

/** Pi's own view of one model (RPC get_state), with Helm's models.json. */
function piModel(models: OpenRouterModel[], model: string): Promise<{ baseUrl: string; api: string; input: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'helm-pi-or-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'models.json'), JSON.stringify(buildModelsJson('', { gate: false, openrouter: { models } })))
  const env = { HOME: dir, PATH: '/usr/bin:/bin', PI_CODING_AGENT_DIR: dir, PI_OFFLINE: '1', OPENROUTER_API_KEY: 'sk-or-not-a-real-key' }
  const child = spawn(process.execPath, [PI_CLI, '--mode', 'rpc', '--no-session', '--no-extensions', '--no-skills', '--no-context-files', '--model', model], { env })
  return new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`Pi did not answer: ${out.slice(0, 300)}`))
    }, 20_000)
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString()
      const line = out.split('\n').find((l) => l.includes('"command":"get_state"'))
      if (!line) return
      clearTimeout(timer)
      child.kill('SIGKILL')
      resolve((JSON.parse(line) as { data: { model: { baseUrl: string; api: string; input: string[] } } }).data.model)
    })
    child.stdin.write(JSON.stringify({ id: '1', type: 'get_state' }) + '\n')
  })
}

describe('OpenRouter in the real Pi, without a test address', () => {
  it("Claude through OpenRouter goes to OpenRouter's OpenAI-format address (was /api: every request a 404) and sees pictures", async () => {
    const m = await piModel([{ id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5', free: false, context: 1_000_000, images: true }], 'openrouter/anthropic/claude-opus-5.5')
    expect(m).toMatchObject({ baseUrl: 'https://openrouter.ai/api/v1', api: 'openai-completions', input: ['text', 'image'] })
  }, 30_000)

  it('a free model Pi does not know: same address, text only when OpenRouter says so', async () => {
    const m = await piModel([{ id: 'acme/tiny:free', name: 'Tiny', free: true, context: 8000 }], 'openrouter/acme/tiny:free')
    expect(m).toMatchObject({ baseUrl: 'https://openrouter.ai/api/v1', input: ['text'] })
  }, 30_000)
})
