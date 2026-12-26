// Every maker in the built-in lists: a chat on its model really leaves the bundled Pi and gets past the key guard, in the
// format that maker's address takes. A local server stands in for all of them and only notes what was asked.
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { API_KEY_PROVIDERS } from '@shared/api-key-providers'
import { providerInfo } from '@shared/providers'
import { createPiEngine } from './engines/pi'

const secret = 'ZZ-TEST-never-show-7878'
const dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-listed-'))
const asked: { path: string; model?: string }[] = []
const server = createServer(async (req, res) => {
  let text = ''
  for await (const chunk of req) text += chunk
  asked.push({ path: req.url!, model: (JSON.parse(text || '{}') as { model?: string }).model })
  res.writeHead(400).end('{}')
})
beforeAll(async () => { server.listen(0, '127.0.0.1'); await once(server, 'listening') })
afterAll(() => { server.close(); server.closeAllConnections(); rmSync(dir, { recursive: true, force: true }) })

describe.each(API_KEY_PROVIDERS.filter((p) => p.id !== 'openrouter').map((p) => p.id))('%s', (provider) => {
  const { models, keyUrl } = providerInfo(provider)!
  it('is listed with its key page', () => {
    expect(models.length).toBeGreaterThan(0)
    expect(keyUrl).toMatch(/^https:\/\//)
    expect(new Set(models.map((m) => m.id)).size).toBe(models.length)
  })

  // The first and the last one: known to Pi and added by the app.
  it.each([...new Set([models[0]!.id, models.at(-1)!.id])])('%s is asked for by its own name', async (id) => {
    asked.length = 0
    const engine = createPiEngine({
      agentDir: join(dir, 'pi'), env: { HOME: dir, PATH: '' },
      providers: {
        key: (p) => p === provider ? secret : undefined, custom: () => null,
        apiKeys: () => [{ provider, tail: '7878', models: models.map((m) => ({ ...m })) }],
        launcher: () => ({ launcher: { kind: 'node', path: join(process.cwd(), 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js') }, nodePath: process.execPath }),
        apiKeyFixtureBase: `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      }
    })
    const model = `${provider}/${id}`
    const chat = await engine.startChat({ chatId: 'ZZ-TEST', model, keyModel: model, projectDir: dir, access: 'full' }, () => {})
    try { await chat.send({ text: 'ZZ-TEST' }) } catch { /* the stand-in refuses every request */ } finally { await chat.dispose() }
    expect(asked.length).toBeGreaterThan(0)
    if (provider === 'google') expect(asked[0]!.path).toContain(`/models/${id}:`)
    else expect(asked[0]!.model).toBe(id)
  }, 30_000)
})
