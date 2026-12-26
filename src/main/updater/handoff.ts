/**
 * Mac: a Helm.app somewhere else (a backup, a build folder, a download) must
 * never be the Helm that runs instead of Helm's home (home.ts decides what a
 * stray copy does: open the home, or install itself into it).
 *
 * - `openWhenGone`: opens the home by exact path once this copy has quit.
 * - `forgetStrayCopies`: started from the home = tell macOS to forget every
 *   other registered Helm.app (lsregister -u; nothing is deleted), so a Dock
 *   click or `open` can never pick a stray copy. Once per version.
 */
import { DATA_NAME, EDITION } from '@shared/edition'
import { execFile, spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { realish } from './home'

export const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
export const BUNDLE_ID = EDITION.appId

/** The .app names Helm may be installed under: today's, and the one it had before (rename.ts moves it on, when it can). */
export const APP_FILES: readonly string[] = [...new Set([`${EDITION.name}.app`, `${DATA_NAME}.app`])]

/** Where Helm counts as installed (symlinks resolved). HELM_INSTALL_PATHS (comma list) replaces them in tests. */
export function installPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const t = env.HELM_INSTALL_PATHS?.trim()
  const paths = t ? t.split(',').map((s) => s.trim()).filter(Boolean) : ['/Applications', join(homedir(), 'Applications')].flatMap((dir) => APP_FILES.map((f) => join(dir, f)))
  return paths.map(realish)
}

/** The install paths that are free or hold this app: another app of the same name is never a home. */
export function homeCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  return installPaths(env).filter((p) => {
    try {
      lstatSync(p)
    } catch {
      return true
    }
    return bundleId(p) === BUNDLE_ID
  })
}

/** A text value of a .app's Info.plist (XML, as electron-builder writes it), or null. */
function plistText(app: string, key: string): string | null {
  try {
    const xml = readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8')
    return new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(xml)?.[1]?.trim() ?? null
  } catch {
    return null
  }
}

export const bundleVersion = (app: string): string | null => plistText(app, 'CFBundleShortVersionString')
export const bundleId = (app: string): string | null => plistText(app, 'CFBundleIdentifier')

/** Opens `app` once this process (pid) is gone. The caller exits right after. */
export function openWhenGone(app: string, pid = process.pid): void {
  const script = `while kill -0 ${pid} 2>/dev/null; do sleep 0.1; done; ${LSREGISTER} -f "$1" >/dev/null 2>&1; /usr/bin/open -n "$1"`
  spawn('/bin/sh', ['-c', script, 'helm-handoff', app], { detached: true, stdio: 'ignore' }).unref()
}

/** Every `path:` of a registered bundle with Helm's id, from `lsregister -dump`. Pure. */
export function helmPathsInDump(dump: string, bundleId = BUNDLE_ID): string[] {
  const out = new Set<string>()
  let path: string | null = null
  for (const line of dump.split('\n')) {
    if (line.startsWith('-----')) path = null
    const p = /^path:\s+(.+?\.app)(?: \(0x[0-9a-f]+\))?$/.exec(line)
    if (p) path = p[1]!
    const id = /^identifier:\s+(\S+)/.exec(line)
    if (id && path && id[1] === bundleId) out.add(path)
  }
  return [...out]
}

/** The registered Helm copies macOS should forget: everything but the running copy and the install paths. */
export function straysToForget(registered: readonly string[], running: string, keep: readonly string[]): string[] {
  return registered.filter((p) => p !== running && !keep.includes(p) && !p.startsWith(`${running}/`))
}

const execText = (cmd: string, args: string[], maxBuffer = 256 * 1024 * 1024) =>
  new Promise<string>((resolve, reject) => execFile(cmd, args, { maxBuffer, timeout: 60_000 }, (err, out) => (err ? reject(err) : resolve(String(out)))))

/** Background, once per version per profile. Never throws. */
export async function forgetStrayCopies(o: { running: string; version: string; workDir: string; log: (line: string) => void; keep?: readonly string[] }): Promise<void> {
  const marker = join(o.workDir, `ls-forgot-${o.version}`)
  if (existsSync(marker) || !existsSync(LSREGISTER)) return
  try {
    // The link rename.ts leaves at the old path leads to the running copy: forgetting it would forget the app itself.
    const strays = straysToForget(helmPathsInDump(await execText(LSREGISTER, ['-dump'])), o.running, o.keep ?? installPaths()).filter((p) => realish(p) !== o.running)
    for (const p of strays) await execText(LSREGISTER, ['-u', p]).catch(() => undefined)
    if (strays.length) o.log(`macOS forgot ${strays.length} other Tinihero.app ${strays.length === 1 ? 'copy' : 'copies'} (old backups and builds), so only ${o.running} opens`)
    mkdirSync(o.workDir, { recursive: true })
    writeFileSync(marker, String(Date.now()))
  } catch (err) {
    o.log(`could not tidy old Tinihero copies: ${err instanceof Error ? err.message : String(err)}`)
  }
}
