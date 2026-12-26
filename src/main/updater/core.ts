/**
 * The update flow both platforms share: read the feed, download in the
 * background (resumable, with progress), check the checksum and Helm's
 * Ed25519 signature, then "ready". Every step is one line in update.log, so
 * a failure can be read back without asking anyone what they saw.
 *
 * Subclasses: MacUpdater (zip + swap script), WinUpdater (NSIS installer).
 */
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { UpdateState } from '@shared/ipc'
import type { UpdateFailure } from '@shared/update-failure'
import { DownloadError, downloadResumable, mb, partPath } from './download'
import { compareVersions, feedUrl, verifyFileSignature } from './verify'

export interface FeedEntry {
  version: string
  /** File name in the feed (no folders). */
  file: string
  sha512: string
  size: number
  /** base64 Ed25519 signature over the file's bytes. */
  signature: string
}

export interface UpdaterOptions {
  feedBase: string
  publicKey: string
  currentVersion: string
  /** <userData>/updates */
  workDir: string
  setState: (s: UpdateState) => void
  /** One line in update.log. */
  log: (line: string) => void
  fetchImpl?: typeof fetch
  /** Total time to fetch the update metadata. Tests make it short. */
  feedTimeoutMs?: number
  /** First retry after a failed download (doubles each time, at most 15 min). Tests make it short. */
  retryMs?: number
  /** No bytes for this long = the download failed (it resumes on the retry). */
  stallMs?: number
}

/** A failure that knows what kind it is (anything else counts as the step it happened in). */
export class KnownFailure extends Error {
  constructor(
    readonly failure: UpdateFailure,
    message: string
  ) {
    super(message)
  }
}

const FEED_TIMEOUT_MS = 15_000

/** The 10 %, 20 %, ... lines: the next tenth to log after `pct`. */
export function progressLines(lastTenth: number, received: number, total: number): { tenth: number; line: string | null } {
  const tenth = total > 0 ? Math.floor((received / total) * 10) : 0
  if (tenth <= lastTenth || tenth >= 10) return { tenth: Math.max(lastTenth, Math.min(tenth, 9)), line: null }
  return { tenth, line: `download ${tenth * 10}% (${mb(received)} of ${mb(total)})` }
}

export abstract class FeedUpdater {
  private checking: Promise<void> | null = null
  /** The verified file, waiting to be installed. */
  protected staged: { file: string; feed: FeedEntry } | null = null
  protected step: UpdateFailure = 'check'
  private quietUpToDate = ''
  private retry: NodeJS.Timeout | null = null
  private retries = 0
  /** What the progress card shows while downloading (main reads it on quit for the log). */
  progress: { version: string; received: number; total: number } | null = null

  constructor(protected readonly o: UpdaterOptions) {}

  get readyVersion(): string | null {
    return this.staged?.feed.version ?? null
  }

  /** The newest entry in the feed, or null when there is no feed yet. Throws on a broken one. */
  protected abstract readFeed(f: typeof fetch): Promise<FeedEntry | null>
  /** Before downloading: can this copy update itself at all? (Mac: where it is.) */
  protected preflight(): void {}
  /** After the signature passed (Mac: unpack once to prove the zip is whole). */
  protected async afterVerify(_file: string, _feed: FeedEntry): Promise<void> {}
  /** Just before installing, after the signature re-check (Mac: unpack fresh). */
  protected async prepare(_file: string, _feed: FeedEntry): Promise<void> {}
  /** Starts the installer. The caller quits right after. */
  abstract launch(relaunch: boolean): boolean

  stop(): void {
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
  }

  check(): Promise<void> {
    if (this.checking) return this.checking
    if (this.staged) return Promise.resolve()
    this.checking = this.runCheck()
    return this.checking
  }

  private async runCheck(): Promise<void> {
    this.step = 'check'
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    try {
      await this.checkInner()
      this.retries = 0
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      const failure = err instanceof KnownFailure ? err.failure : this.step
      this.o.setState({ state: 'error', failure, detail, ...(this.progress ? { version: this.progress.version } : {}) })
      // A download that broke off (network, stall) tries again soon and resumes where it stopped.
      if (failure === 'download' && !(err instanceof DownloadError && err.kind === 'checksum')) this.scheduleRetry()
    } finally {
      this.checking = null
      this.progress = null
    }
  }

  private scheduleRetry(): void {
    const first = this.o.retryMs ?? 30_000
    const wait = Math.min(first * 2 ** this.retries, 15 * 60_000)
    this.retries++
    this.o.log(`download: trying again in ${Math.round(wait / 1000)} s (it resumes where it stopped)`)
    this.retry = setTimeout(() => void this.check(), wait)
    this.retry.unref?.()
  }

  private async checkInner(): Promise<void> {
    const f = this.o.fetchImpl ?? fetch
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), this.o.feedTimeoutMs ?? FEED_TIMEOUT_MS)
    timer.unref?.()
    let feed: FeedEntry | null
    try {
      feed = await this.readFeed((input, init) => f(input, { ...init, signal: abort.signal }))
    } catch (e) {
      if (abort.signal.aborted) throw new KnownFailure('check', 'The update server took too long to answer.')
      throw e
    } finally {
      clearTimeout(timer)
    }
    if (!feed) return
    if (compareVersions(feed.version, this.o.currentVersion) <= 0) {
      const line = `check: up to date (${this.o.currentVersion}, feed ${feed.version})`
      if (line !== this.quietUpToDate) this.o.log(line)
      this.quietUpToDate = line
      this.cleanWorkDir(null)
      this.o.setState({ state: 'idle' })
      return
    }
    this.quietUpToDate = ''
    this.o.log(`check: found ${feed.version} (this is ${this.o.currentVersion}), ${feed.file}, ${mb(feed.size)}`)
    this.preflight()

    this.step = 'download'
    mkdirSync(this.o.workDir, { recursive: true })
    this.cleanWorkDir(feed.file)
    const file = join(this.o.workDir, feed.file)
    this.progress = { version: feed.version, received: 0, total: feed.size }
    this.o.setState({ state: 'downloading', version: feed.version, received: 0, total: feed.size })
    const t0 = Date.now()
    let lastTenth = 0
    let lastSent = 0
    let lastPct = -1
    const result = await downloadResumable(
      { url: feedUrl(this.o.feedBase, feed.file), dest: file, size: feed.size, sha512: feed.sha512 },
      {
        fetchImpl: f,
        stallMs: this.o.stallMs,
        onStart: ({ kind, from }) => {
          lastTenth = Math.floor((from / feed.size) * 10)
          this.o.log(kind === 'resume' ? `download resumes at ${mb(from)} of ${mb(feed.size)}` : `download start: ${feed.file}, ${mb(feed.size)}`)
        },
        onProgress: (received, total) => {
          this.progress = { version: feed.version, received, total }
          const p = progressLines(lastTenth, received, total)
          lastTenth = p.tenth
          if (p.line) this.o.log(p.line)
          // The card: every whole percent, at most 5 times a second.
          const pct = Math.floor((received / total) * 100)
          const now = Date.now()
          if (pct !== lastPct && now - lastSent >= 200) {
            lastPct = pct
            lastSent = now
            this.o.setState({ state: 'downloading', version: feed.version, received, total })
          }
        }
      }
    )
    if (result === 'cached') this.o.log(`download: ${feed.file} is already here and still matches its checksum (not downloaded again)`)
    else this.o.log(`download done: ${mb(feed.size)} in ${Math.round((Date.now() - t0) / 1000)} s, checksum ok`)
    this.o.setState({ state: 'downloading', version: feed.version, received: feed.size, total: feed.size, verifying: true })

    this.step = 'signature'
    if (!(await verifyFileSignature(file, feed.signature, this.o.publicKey))) {
      rmSync(file, { force: true })
      this.o.log('verify failed: the file is not signed by Tinihero (deleted)')
      throw new KnownFailure('signature', 'The update is not signed by Tinihero. Refused.')
    }
    this.o.log("verify ok: checksum and Tinihero's signature match")
    this.step = 'download'
    await this.afterVerify(file, feed)
    this.staged = { file, feed }
    this.o.log(`staged ${feed.version}: waiting for Restart to update (or for Tinihero to close)`)
    this.o.setState({ state: 'ready', version: feed.version })
  }

  /** Old downloads and unpacked copies; keeps `keep` (and its part) and the logs. */
  protected cleanWorkDir(keep: string | null): void {
    let names: string[] = []
    try {
      names = readdirSync(this.o.workDir)
    } catch {
      return
    }
    const kept = keep ? new Set([keep, partPath(keep), `${keep}.part.json`]) : new Set<string>()
    for (const n of names) {
      if (kept.has(n)) continue
      if (/\.(zip|exe)(\.part(\.json)?)?$/i.test(n) || n.startsWith('staged-')) rmSync(join(this.o.workDir, n), { recursive: true, force: true })
    }
  }

  /** Just before installing: the file must still be the one that was signed. */
  async verifyForInstall(): Promise<boolean> {
    const s = this.staged
    if (!s) return false
    try {
      if (!(await verifyFileSignature(s.file, s.feed.signature, this.o.publicKey))) throw new KnownFailure('changed', `The update file changed after it was checked. Refused: ${s.file}`)
      await this.prepare(s.file, s.feed)
      this.o.log(`install check ok: ${s.feed.version} still carries Tinihero's signature`)
      return true
    } catch (err) {
      this.staged = null
      const detail = err instanceof Error ? err.message : String(err)
      this.o.setState({ state: 'error', failure: err instanceof KnownFailure ? err.failure : 'install', detail, version: s.feed.version })
      return false
    }
  }
}

/** Read a JSON or text feed file; null on 404. */
export async function fetchFeedFile(f: typeof fetch, base: string, name: string): Promise<Response | null> {
  let res: Response
  try {
    res = await f(feedUrl(base, name), { cache: 'no-store', redirect: 'follow' })
  } catch (err) {
    throw new Error(`The update server could not be reached: ${err instanceof Error ? err.message : String(err)}`)
  }
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`The update feed answered ${res.status}.`)
  return res
}
