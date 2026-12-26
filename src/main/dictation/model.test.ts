import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SpeechModelStatus } from '@shared/dictation'
import { ModelManager, type ModelFile } from './model'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const payload = Buffer.alloc(300_000, 7)
const good: ModelFile = { name: 'm.bin', url: 'http://x/m.bin', sha256: createHash('sha256').update(payload).digest('hex'), bytes: payload.length }

interface Seen { range?: string }

/** Answers with the bytes asked for. `options.fail`: throw after that many bytes, once per call in the list. */
function server(options: { body?: Buffer; ignoreRange?: boolean; failAfter?: number[]; status?: number } = {}) {
  const body = options.body ?? payload
  const seen: Seen[] = []
  const failAfter = [...(options.failAfter ?? [])]
  const fetch = async (_url: string, init: { headers: Record<string, string>; signal: AbortSignal }): Promise<Response> => {
    const range = init.headers.Range
    seen.push({ range })
    if (options.status) return new Response('nope', { status: options.status })
    const from = range && !options.ignoreRange ? Number(/bytes=(\d+)-/.exec(range)![1]) : 0
    const rest = body.subarray(from)
    const limit = failAfter.shift()
    let sent = false
    const stream = new ReadableStream<Uint8Array>({
      async pull(c) {
        if (sent) {
          // A real connection fails some time after the last bytes, once they have reached the disk.
          await new Promise((r) => setTimeout(r, 30))
          return limit === undefined ? c.close() : c.error(new Error('connection lost'))
        }
        sent = true
        c.enqueue(new Uint8Array(limit === undefined ? rest : rest.subarray(0, limit)))
      }
    })
    return new Response(stream, { status: from > 0 ? 206 : 200 })
  }
  return { fetch, seen }
}

function make(fetch: ReturnType<typeof server>['fetch'], extra: Partial<ConstructorParameters<typeof ModelManager>[0]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'helm-model-'))
  dirs.push(dir)
  const events: SpeechModelStatus[] = []
  const m = new ModelManager({ dir, model: good, fetch, emit: (s) => events.push(s), retryMs: 1, ...extra })
  return { m, dir, events, file: join(dir, 'm.bin'), part: join(dir, 'm.bin.partial') }
}

describe('the speech model download', () => {
  it('starts missing, then lands verified and ready', async () => {
    const s = server()
    const { m, events, file, part } = make(s.fetch)
    expect(m.status.state).toBe('missing')
    expect(m.path).toBeNull()
    await m.download()
    expect(m.status).toEqual({ state: 'ready', received: payload.length, total: payload.length })
    expect(m.path).toBe(file)
    expect(existsSync(part)).toBe(false)
    expect(readFileSync(file).equals(payload)).toBe(true)
    expect(events.map((e) => e.state)).toContain('verifying')
    expect(s.seen[0]!.range).toBeUndefined()
  })

  it('refuses a file with the wrong checksum and leaves nothing behind', async () => {
    const { m, file, part } = make(server({ body: Buffer.alloc(payload.length, 9) }).fetch)
    await m.download()
    expect(m.status).toMatchObject({ state: 'failed', error: 'checksum' })
    expect(m.path).toBeNull()
    expect(existsSync(file)).toBe(false)
    expect(existsSync(part)).toBe(false)
  })

  it('picks up where a dropped connection stopped, without starting over', async () => {
    const s = server({ failAfter: [100_000] })
    const { m } = make(s.fetch)
    await m.download()
    expect(m.status.state).toBe('ready')
    expect(s.seen.map((x) => x.range)).toEqual([undefined, 'bytes=100000-'])
  })

  it('gives up after a few tries and says the network failed, keeping what it has', async () => {
    const s = server({ failAfter: [1000, 1000, 1000] })
    const { m, part } = make(s.fetch)
    await m.download()
    expect(m.status).toMatchObject({ state: 'failed', error: 'network' })
    expect(statSync(part).size).toBe(3000)
    expect(m.status.received).toBe(3000)
    // Trying again finishes the job from there.
    const later = server()
    const again = new ModelManager({ dir: part.replace(/[\\/]m\.bin\.partial$/, ''), model: good, fetch: later.fetch, emit: () => undefined })
    await again.download()
    expect(again.status.state).toBe('ready')
    expect(later.seen[0]!.range).toBe('bytes=3000-')
  })

  it('a cancel stops it, keeps the partial, and the next start resumes', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const fetch = async (_u: string, init: { headers: Record<string, string>; signal: AbortSignal }): Promise<Response> => {
      const stream = new ReadableStream<Uint8Array>({
        async start(c) {
          c.enqueue(new Uint8Array(payload.subarray(0, 50_000)))
          init.signal.addEventListener('abort', () => c.error(new Error('aborted')))
          await gate
        }
      })
      return new Response(stream, { status: 200 })
    }
    const { m, part, dir } = make(fetch)
    const done = m.download()
    while (!existsSync(part) || statSync(part).size < 50_000) await new Promise((r) => setTimeout(r, 5))
    m.cancel()
    await done
    release()
    expect(m.status.state).toBe('missing')
    expect(m.status.received).toBe(50_000)
    expect(statSync(part).size).toBe(50_000)
    const s = server()
    const again = new ModelManager({ dir, model: good, fetch: s.fetch, emit: () => undefined })
    await again.download()
    expect(again.status.state).toBe('ready')
    expect(s.seen[0]!.range).toBe('bytes=50000-')
  })

  it('starts clean when the server ignores the resume request', async () => {
    const s = server({ ignoreRange: true })
    const { m, part } = make(s.fetch)
    writeFileSync(part, Buffer.alloc(1000, 1))
    await m.download()
    expect(m.status.state).toBe('ready')
    expect(readFileSync(m.path!).equals(payload)).toBe(true)
  })

  it('an HTTP error is a failure, never a file', async () => {
    const { m, file } = make(server({ status: 500 }).fetch)
    await m.download()
    expect(m.status).toMatchObject({ state: 'failed', error: 'network' })
    expect(existsSync(file)).toBe(false)
  })

  it('does not start when the disk has no room', async () => {
    const s = server()
    const { m } = make(s.fetch, { freeBytes: async () => 1000 })
    await m.download()
    expect(m.status).toMatchObject({ state: 'failed', error: 'disk' })
    expect(s.seen).toHaveLength(0)
  })

  it('a file without its stamp is not trusted', async () => {
    const s = server()
    const { m, file } = make(s.fetch)
    writeFileSync(file, payload)
    expect(m.status.state).toBe('missing')
    await m.download()
    expect(m.status.state).toBe('ready')
    expect(s.seen).toHaveLength(1)
  })

  it('a ready model survives a restart and Remove clears it', async () => {
    const s = server()
    const { m, dir, file } = make(s.fetch)
    await m.download()
    const reopened = new ModelManager({ dir, model: good, fetch: s.fetch, emit: () => undefined })
    expect(reopened.status.state).toBe('ready')
    await reopened.download()
    expect(s.seen).toHaveLength(1)
    await reopened.remove()
    expect(existsSync(file)).toBe(false)
    expect(reopened.status).toMatchObject({ state: 'missing', received: 0 })
  })

  it('a broken file that passed earlier gets a fresh start', async () => {
    const s = server()
    const { m, file } = make(s.fetch)
    await m.download()
    await m.invalidate()
    expect(m.status).toMatchObject({ state: 'failed', error: 'checksum' })
    expect(existsSync(file)).toBe(false)
    await m.download()
    expect(m.status.state).toBe('ready')
    expect(s.seen).toHaveLength(2)
  })

  it('two starts share one download', async () => {
    const s = server()
    const { m } = make(s.fetch)
    await Promise.all([m.download(), m.download()])
    expect(s.seen).toHaveLength(1)
  })

  it('the partial grew past the real size: throw it away and fetch it all', async () => {
    const s = server()
    const { m, part } = make(s.fetch)
    writeFileSync(part, Buffer.alloc(payload.length + 5, 1))
    await m.download()
    expect(m.status.state).toBe('ready')
    expect(s.seen[0]!.range).toBeUndefined()
  })
})
