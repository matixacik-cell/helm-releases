import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { progressLines } from './core'
import { DownloadError, downloadResumable, partPath } from './download'

const body = Buffer.alloc(100_000, 7)
for (let i = 0; i < body.length; i++) body[i] = i % 251
const sha = createHash('sha512').update(body).digest('base64')

/** A feed server in a function: honours Range, can cut the body off after `cutAt` bytes. */
function server(opts: { cutAt?: number; ignoreRange?: boolean } = {}) {
  const calls: string[] = []
  const f = (async (_url: string, init?: RequestInit) => {
    const range = (init?.headers as Record<string, string> | undefined)?.Range
    calls.push(range ?? 'full')
    const m = /^bytes=(\d+)-$/.exec(range ?? '')
    const from = m && !opts.ignoreRange ? Number(m[1]) : 0
    const slice = body.subarray(from)
    const cut = opts.cutAt
    let at = 0
    const end = cut ?? slice.length
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (at >= end) return cut !== undefined ? c.error(new Error('connection reset')) : c.close()
        const n = Math.min(16_384, end - at)
        c.enqueue(new Uint8Array(slice.subarray(at, at + n)))
        at += n
      }
    })
    return new Response(stream, from > 0 ? { status: 206, headers: { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` } } : { status: 200 })
  }) as unknown as typeof fetch
  return { f, calls }
}

const target = () => {
  const dir = mkdtempSync(join(tmpdir(), 'helm-dl-'))
  return { url: 'http://feed/Helm.zip', dest: join(dir, 'Tinihero.zip'), size: body.length, sha512: sha }
}

describe('update download', () => {
  it('downloads with progress up to the whole size', async () => {
    const t = target()
    const seen: number[] = []
    expect(await downloadResumable(t, { fetchImpl: server().f, onProgress: (r) => seen.push(r) })).toBe('downloaded')
    expect(readFileSync(t.dest).equals(body)).toBe(true)
    expect(seen.at(-1)).toBe(body.length)
    expect(existsSync(partPath(t.dest))).toBe(false)
  })
  it('a broken-off download resumes with a Range request instead of starting over', async () => {
    const t = target()
    await expect(downloadResumable(t, { fetchImpl: server({ cutAt: 40_000 }).f })).rejects.toMatchObject({ kind: 'network' })
    expect(readFileSync(partPath(t.dest)).length).toBe(40_000)
    const s = server()
    const starts: string[] = []
    expect(await downloadResumable(t, { fetchImpl: s.f, onStart: (h) => starts.push(`${h.kind}@${h.from}`) })).toBe('downloaded')
    expect(s.calls).toEqual(['bytes=40000-'])
    expect(starts).toEqual(['resume@40000'])
    expect(readFileSync(t.dest).equals(body)).toBe(true)
  })
  it('a server that ignores Range sends it all again: still a right file', async () => {
    const t = target()
    await downloadResumable(t, { fetchImpl: server({ cutAt: 30_000 }).f }).catch(() => undefined)
    expect(await downloadResumable(t, { fetchImpl: server({ ignoreRange: true }).f })).toBe('downloaded')
    expect(readFileSync(t.dest).equals(body)).toBe(true)
  })
  it('a finished file that still matches is never downloaded again (quit or crash after the download)', async () => {
    const t = target()
    await downloadResumable(t, { fetchImpl: server().f })
    const s = server()
    expect(await downloadResumable(t, { fetchImpl: s.f })).toBe('cached')
    expect(s.calls).toEqual([])
  })
  it('a part of another file is thrown away, not glued on', async () => {
    const t = target()
    writeFileSync(partPath(t.dest), Buffer.alloc(5000, 1))
    writeFileSync(`${t.dest}.part.json`, JSON.stringify({ sha512: 'other', size: t.size }))
    const s = server()
    await downloadResumable(t, { fetchImpl: s.f })
    expect(s.calls).toEqual(['full'])
    expect(readFileSync(t.dest).equals(body)).toBe(true)
  })
  it('a wrong file is refused and deleted (bad hash)', async () => {
    const t = { ...target(), sha512: createHash('sha512').update('other').digest('base64') }
    const err = await downloadResumable(t, { fetchImpl: server().f }).catch((e) => e)
    expect(err).toBeInstanceOf(DownloadError)
    expect(err).toMatchObject({ kind: 'checksum', message: expect.stringMatching(/checksum/) })
    expect(existsSync(t.dest) || existsSync(partPath(t.dest))).toBe(false)
  })
  it('gives up when nothing arrives for the stall time (the part stays for the retry)', async () => {
    const t = target()
    const hang = (async (_u: string, init?: RequestInit) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new Uint8Array(body.subarray(0, 1000)))
            init?.signal?.addEventListener('abort', () => c.error(init.signal!.reason))
          }
        }),
        { status: 200 }
      )) as unknown as typeof fetch
    await expect(downloadResumable(t, { fetchImpl: hang, stallMs: 150 })).rejects.toMatchObject({ kind: 'network', message: expect.stringMatching(/no data/) })
    expect(readFileSync(partPath(t.dest)).length).toBe(1000)
  })
})

describe('update.log progress lines', () => {
  it('one line per 10 %, never 100 % (that is "download done")', () => {
    const lines: string[] = []
    let last = 0
    for (let r = 0; r <= 168_000_000; r += 4_000_000) {
      const p = progressLines(last, r, 168_000_000)
      last = p.tenth
      if (p.line) lines.push(p.line)
    }
    expect(lines).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => expect.stringMatching(new RegExp(`^download ${n}0% \\(\\d+\\.\\d MB of 168\\.0 MB\\)$`))))
  })
  it('a resume starts counting from where it is (no repeated lines)', () => {
    expect(progressLines(4, 50_000_000, 100_000_000)).toEqual({ tenth: 5, line: 'download 50% (50.0 MB of 100.0 MB)' })
    expect(progressLines(5, 51_000_000, 100_000_000).line).toBeNull()
  })
})
