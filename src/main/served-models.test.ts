import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ServedModels, probeServedModel } from './served-models'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const scratch = () => { const d = mkdtempSync(join(tmpdir(), 'helm-served-')); dirs.push(d); return d }

describe('ServedModels', () => {
  it('remembers what a name really answered as, across runs, and says when it learned something new', () => {
    const file = join(scratch(), 'served-models.json')
    let changes = 0
    const a = new ServedModels(file, () => changes++)
    a.set('helm-custom/bleeding_edge', 'DeepSeek-V4.1-Flash')
    a.set('helm-custom/bleeding_edge', 'DeepSeek-V4.1-Flash')
    a.set('openai/gpt-5.5', 'gpt-5.5')
    expect(changes).toBe(1)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ 'helm-custom/bleeding_edge': 'DeepSeek-V4.1-Flash' })
    expect(new ServedModels(file).get('helm-custom/bleeding_edge')).toBe('DeepSeek-V4.1-Flash')
    expect(new ServedModels(join(scratch(), 'none.json')).all()).toEqual({})
  })

  it('asks a server GET /models with its key; any failure is simply "not known"', async () => {
    const seen: { url: string; auth?: string | undefined }[] = []
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: (init?.headers as Record<string, string>)?.authorization })
      return new Response(JSON.stringify({ data: [{ id: 'bleeding_edge', root: 'DeepSeek-V4.1-Flash' }] }), { status: 200 })
    }) as typeof fetch
    expect(await probeServedModel({ baseUrl: 'https://llm.example.test/v1/', key: 'k-test', id: 'bleeding_edge', fetchImpl })).toBe('DeepSeek-V4.1-Flash')
    expect(seen).toEqual([{ url: 'https://llm.example.test/v1/models', auth: 'Bearer k-test' }])
    const refused = (async () => new Response('{"error":{"message":"missing API key"}}', { status: 401 })) as typeof fetch
    expect(await probeServedModel({ baseUrl: 'https://x.test/v1', id: 'a', fetchImpl: refused })).toBeUndefined()
    const broken = (async () => { throw new Error('offline') }) as typeof fetch
    expect(await probeServedModel({ baseUrl: 'https://x.test/v1', id: 'a', fetchImpl: broken })).toBeUndefined()
  })
})
