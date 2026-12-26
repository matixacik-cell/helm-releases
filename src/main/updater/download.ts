/**
 * The update download, shared by Mac and Windows:
 *
 * - a finished file that still matches its sha512 is used again (a quit or a
 *   crash after the download never costs a second 168 MB download);
 * - a partial one (`<file>.part`, with `<file>.part.json` naming what it is a
 *   part of) resumes with an HTTP Range request instead of starting over;
 * - progress is reported as bytes; nothing arrives for STALL_MS = give up
 *   (the part stays, the next check resumes it).
 *
 * The signature check stays with the caller.
 */
import { createReadStream, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { createHash } from 'node:crypto'

export interface DownloadTarget {
  url: string
  /** Where the finished file goes. */
  dest: string
  size: number
  /** base64 sha512 of the whole file. */
  sha512: string
}

export interface DownloadOptions {
  fetchImpl?: typeof fetch
  /** Bytes so far, total. Called often; the caller throttles what it shows. */
  onProgress?: (received: number, total: number) => void
  /** How it started: a fresh download, a resume at `from` bytes, or a file already here. */
  onStart?: (how: { kind: 'fresh' | 'resume'; from: number }) => void
  /** No bytes for this long = give up (default 60 s). */
  stallMs?: number
}

export type DownloadResult = 'cached' | 'downloaded'

export class DownloadError extends Error {
  constructor(
    message: string,
    /** 'checksum' = the whole file arrived and is wrong (it is deleted); 'network' = try again later (the part is kept). */
    readonly kind: 'checksum' | 'network'
  ) {
    super(message)
  }
}

const STALL_MS = 60_000

export const partPath = (dest: string) => `${dest}.part`
const metaPath = (dest: string) => `${dest}.part.json`

export function sha512OfFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha512')
    createReadStream(path)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('base64')))
  })
}

const sizeOf = (p: string): number => {
  try {
    return statSync(p).size
  } catch {
    return -1
  }
}

/** The part on disk belongs to this exact file (same sha512 and size), else it is thrown away. */
function partFor(t: DownloadTarget): number {
  const part = partPath(t.dest)
  let meta: { sha512?: string; size?: number } = {}
  try {
    meta = JSON.parse(readFileSync(metaPath(t.dest), 'utf8'))
  } catch {
    // no note: not ours to resume
  }
  const have = sizeOf(part)
  if (have > 0 && have < t.size && meta.sha512 === t.sha512 && meta.size === t.size) return have
  rmSync(part, { force: true })
  writeFileSync(metaPath(t.dest), JSON.stringify({ sha512: t.sha512, size: t.size, url: t.url }))
  return 0
}

/** A finished file that is already here and still right. */
export async function finishedFile(t: DownloadTarget): Promise<boolean> {
  if (sizeOf(t.dest) !== t.size) return false
  try {
    return (await sha512OfFile(t.dest)) === t.sha512
  } catch {
    return false
  }
}

export async function downloadResumable(t: DownloadTarget, o: DownloadOptions = {}): Promise<DownloadResult> {
  if (existsSync(t.dest)) {
    if (await finishedFile(t)) return 'cached'
    rmSync(t.dest, { force: true })
  }
  const f = o.fetchImpl ?? fetch
  let from = partFor(t)
  const ctl = new AbortController()
  const stallMs = o.stallMs ?? STALL_MS
  let stall: NodeJS.Timeout | null = null
  const kick = () => {
    if (stall) clearTimeout(stall)
    stall = setTimeout(() => ctl.abort(new Error(`no data for ${Math.round(stallMs / 1000)} s`)), stallMs)
  }
  kick()
  try {
    let res: Response
    try {
      res = await f(t.url, { redirect: 'follow', signal: ctl.signal, headers: from > 0 ? { Range: `bytes=${from}-` } : {} })
    } catch (err) {
      throw new DownloadError(`The update download could not start: ${errText(err, ctl)}`, 'network')
    }
    if (from > 0 && res.status === 206) {
      // Must continue exactly where the part ends.
      const m = /^bytes (\d+)-/.exec(res.headers.get('content-range') ?? '')
      if (!m || Number(m[1]) !== from) {
        await res.body?.cancel().catch(() => undefined)
        rmSync(partPath(t.dest), { force: true })
        throw new DownloadError('The server resumed at the wrong place; the next try starts over.', 'network')
      }
    } else if (res.status === 200) {
      from = 0
    } else {
      await res.body?.cancel().catch(() => undefined)
      throw new DownloadError(`The update download answered ${res.status}.`, 'network')
    }
    if (!res.body) throw new DownloadError('The update download had no body.', 'network')
    o.onStart?.({ kind: from > 0 ? 'resume' : 'fresh', from })
    const fh = await open(partPath(t.dest), from > 0 ? 'a' : 'w')
    let received = from
    o.onProgress?.(received, t.size)
    try {
      const reader = res.body.getReader()
      for (;;) {
        let chunk: ReadableStreamReadResult<Uint8Array>
        try {
          chunk = await reader.read()
        } catch (err) {
          throw new DownloadError(`The update download stopped at ${mb(received)} of ${mb(t.size)}: ${errText(err, ctl)}`, 'network')
        }
        if (chunk.done) break
        kick()
        await fh.write(chunk.value)
        received += chunk.value.byteLength
        if (received > t.size) {
          await reader.cancel().catch(() => undefined)
          break
        }
        o.onProgress?.(received, t.size)
      }
    } finally {
      await fh.close()
    }
    if (received > t.size) {
      rmSync(partPath(t.dest), { force: true })
      throw new DownloadError('The update download is bigger than the feed says.', 'checksum')
    }
    if (received !== t.size) throw new DownloadError(`The update download ended early at ${mb(received)} of ${mb(t.size)}.`, 'network')
    if ((await sha512OfFile(partPath(t.dest))) !== t.sha512) {
      rmSync(partPath(t.dest), { force: true })
      rmSync(metaPath(t.dest), { force: true })
      throw new DownloadError('The update download does not match its checksum.', 'checksum')
    }
    renameSync(partPath(t.dest), t.dest)
    rmSync(metaPath(t.dest), { force: true })
    return 'downloaded'
  } finally {
    if (stall) clearTimeout(stall)
  }
}

function errText(err: unknown, ctl: AbortController): string {
  if (ctl.signal.aborted && ctl.signal.reason instanceof Error) return ctl.signal.reason.message
  return err instanceof Error ? err.message : String(err)
}

/** "168.0 MB" */
export function mb(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`
}
