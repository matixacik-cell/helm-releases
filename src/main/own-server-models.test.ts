import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { piModels, piModelSeesImages, type BrainSetup } from '@shared/providers'
import { buildModelsJson } from './engines/pi/config'
import { OwnServerModels } from './own-server-models'

const BASE = 'http://127.0.0.1:9/v1'
const dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-own-server-'))
const file = join(dir, 'own.json')
afterEach(() => { vi.useRealTimers(); rmSync(file, { force: true }) })
const list = (...ids: unknown[]) => Response.json({ object: 'list', data: ids.map((id) => ({ id, object: 'model' })) })

describe('the user\'s own server', () => {
  it('lists every chat model it has, asks only that address, and is asked again after a while', async () => {
    vi.useFakeTimers()
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(list('gemma4:31b', 'nomic-embed-text:latest', 'qwen/qwen3.8-27b', 'gemma4:31b', 7, 'has space'))
    const own = new OwnServerModels(file, request)
    expect(await own.refresh(BASE, undefined)).toBe(true)
    expect(request).toHaveBeenCalledExactlyOnceWith(`${BASE}/models`, expect.objectContaining({ headers: {}, redirect: 'error' }))
    expect(own.ids(BASE)).toEqual(['gemma4:31b', 'qwen/qwen3.8-27b'])
    expect(own.ids('http://127.0.0.1:8/v1')).toEqual([])
    // Just asked: not again. Later: yes, and a server that is off keeps the list, also after a restart.
    expect(await own.refresh(BASE, undefined)).toBe(false)
    expect(request).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    request.mockRejectedValueOnce(new TypeError('off'))
    expect(await own.refresh(BASE, undefined)).toBe(false)
    expect(new OwnServerModels(file, request).ids(BASE)).toEqual(['gemma4:31b', 'qwen/qwen3.8-27b'])
  })

  it('sends a saved key only over HTTPS or to this computer', async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async () => list('zz'))
    const own = new OwnServerModels(file, request)
    expect(await own.refresh('http://192.0.2.9:1234/v1', 'ZZ-TEST-key')).toBe(false)
    expect(request).not.toHaveBeenCalled()
    expect(await own.refresh('https://zz-test.invalid/v1', 'ZZ-TEST-key')).toBe(true)
    expect(request.mock.calls[0]![1]!.headers).toEqual({ authorization: 'Bearer ZZ-TEST-key' })
  })

  it('the typed model stays first with its own name; the menu and the engine get all of them', () => {
    const custom = { baseUrl: BASE, model: 'gpt-oss:20b', label: 'My box', images: true, models: ['gemma4:31b', 'gpt-oss:20b'] }
    const setup: BrainSetup = { claude: { path: null, loggedIn: false, auth: 'login' }, keys: ['custom'], gate: false, custom, pi: true, gitBash: true }
    expect(piModels(setup).map((m) => [m.id, m.label])).toEqual([['helm-custom/gpt-oss:20b', 'My box'], ['helm-custom/gemma4:31b', 'gemma4:31b']])
    const json = buildModelsJson('', { gate: false, custom }) as { providers: Record<string, { models: { id: string; input: string[] }[] }> }
    expect(json.providers['helm-custom']!.models.map((m) => [m.id, m.input.length])).toEqual([['gpt-oss:20b', 2], ['gemma4:31b', 1]])
    expect(['gpt-oss:20b', 'gemma4:31b'].map((id) => piModelSeesImages(`helm-custom/${id}`, { custom }))).toEqual([true, false])
  })
})
