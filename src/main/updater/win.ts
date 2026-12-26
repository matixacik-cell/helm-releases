/**
 * Windows updater: the NSIS installer named in <feed>/latest.yml (written by
 * electron-builder), downloaded by Helm itself (core.ts: resumable, progress,
 * a finished verified installer is never downloaded twice), checked against
 * latest.yml's sha512 AND our Ed25519 signature (`<installer>.sig` next to it
 * in the feed). Installing (Restart, or closing Helm) re-checks the signature
 * and runs the installer silently with the arguments electron-updater used
 * (`--updated /S`, `--force-run` to reopen); index.ts first stops everything
 * Helm started.
 */
import { spawn } from 'node:child_process'
import { FeedUpdater, KnownFailure, fetchFeedFile, type FeedEntry, type UpdaterOptions } from './core'
import { feedUrl, isValidVersion } from './verify'

/**
 * The parts of electron-builder's latest.yml Helm needs. Its shape is fixed:
 *   version: 0.1.12
 *   files:
 *     - url: Helm-Setup-0.1.12.exe
 *       sha512: <base64>
 *       size: 123
 *   path: Helm-Setup-0.1.12.exe
 *   sha512: <base64>
 */
export function parseWinFeed(text: string): Omit<FeedEntry, 'signature'> {
  const top = (k: string) => new RegExp(`^${k}:\\s*['"]?([^'"\\n]+?)['"]?\\s*$`, 'm').exec(text)?.[1]?.trim()
  const firstFile = /^files:\s*\n\s*-\s+url:\s*['"]?([^'"\n]+?)['"]?\s*\n((?:\s{2,}\w+:.*\n?)*)/m.exec(text)
  const inFile = (k: string) => (firstFile ? new RegExp(`^\\s+${k}:\\s*['"]?([^'"\\n]+?)['"]?\\s*$`, 'm').exec(firstFile[2] ?? '')?.[1]?.trim() : undefined)
  const version = top('version')
  const file = firstFile?.[1]?.trim() ?? top('path')
  const sha512 = inFile('sha512') ?? top('sha512')
  const size = Number(inFile('size'))
  if (!version || !isValidVersion(version)) throw new Error('The update feed has no valid version.')
  if (!file || /[\\/]|\.\./.test(file) || !/\.exe$/i.test(file)) throw new Error('The update feed names no valid installer.')
  if (!sha512 || !/^[A-Za-z0-9+/=]{80,100}$/.test(sha512)) throw new Error('The update feed has no sha512.')
  if (!Number.isFinite(size) || size <= 0) throw new Error('The update feed has no file size.')
  return { version, file, sha512, size }
}

export class WinUpdater extends FeedUpdater {
  constructor(o: UpdaterOptions) {
    super(o)
  }

  protected async readFeed(f: typeof fetch): Promise<FeedEntry | null> {
    const res = await fetchFeedFile(f, this.o.feedBase, 'latest.yml')
    if (!res) {
      this.o.log('check: no update feed yet')
      return null
    }
    const entry = parseWinFeed(await res.text())
    // Signed or nothing: no signature = no 100 MB download.
    const sig = await f(feedUrl(this.o.feedBase, `${entry.file}.sig`), { cache: 'no-store', redirect: 'follow' }).catch(() => null)
    if (!sig?.ok) {
      if (sig && sig.status !== 404) throw new Error(`The update signature answered ${sig.status}.`)
      if (!sig) throw new Error('The update signature could not be fetched.')
      throw new KnownFailure('signature', `No signature for ${entry.file} in the feed. Refused.`)
    }
    return { ...entry, signature: (await sig.text()).trim() }
  }

  /** Starts the silent installer. The caller has already stopped everything else and quits right after. */
  launch(relaunch: boolean): boolean {
    const s = this.staged
    if (!s) return false
    try {
      const args = ['--updated', '/S', ...(relaunch ? ['--force-run'] : [])]
      // A GUI installer: detached like electron-updater did, so it outlives Helm.
      const child = spawn(s.file, args, { detached: true, stdio: 'ignore' })
      child.on('error', (err) => this.o.log(`installer error: ${err.message}`))
      child.unref()
      this.o.log(`installer started: ${s.file} ${args.join(' ')}`)
      return child.pid !== undefined
    } catch (err) {
      this.o.log(`installer could not start: ${err instanceof Error ? err.message : String(err)}`)
      return false
    }
  }
}
