/**
 * Helm's ONE home: the place it is installed. Updates always go into the home and
 * reopen it by its exact path, never into the folder of whatever copy happens to
 * run (a backup, Downloads, the dmg, a build folder). On 2026-11-11 macOS started
 * an old backup copy and two updates landed in that backup while
 * /Applications/Helm.app stayed old.
 *
 * Mac: `/Applications/Helm.app`, or `~/Applications/Helm.app` when that is where
 * it is installed (HELM_INSTALL_PATHS replaces both in tests).
 * Windows: the folder the installer wrote to the registry (InstallLocation).
 */
import { execFileSync } from 'node:child_process'
import { accessSync, constants, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { compareVersions } from './verify'

/**
 * The path with every symlink resolved, also when its end does not exist yet
 * (a home not installed yet). Running copies report resolved paths
 * (/private/var/…), so a home named through a symlink (/var/…) must be compared resolved.
 */
export function realish(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    const parent = dirname(p)
    return parent === p ? p : join(realish(parent), basename(p))
  }
}

/** Where the home should be. Pure apart from `versionOf` / `canWrite`. */
export function chooseHome(
  running: string | null,
  candidates: readonly string[],
  versionOf: (app: string) => string | null,
  canWrite: (dir: string) => boolean
): string {
  // Installed somewhere already: the newest installed copy (on a tie the running one, else the first).
  let best: { path: string; version: string } | null = null
  for (const path of candidates) {
    const version = versionOf(path)
    if (!version) continue
    const c = best ? compareVersions(version, best.version) : 1
    if (c > 0 || (c === 0 && path === running)) best = { path, version }
  }
  if (best) return best.path
  // Not installed yet: the first place Helm may write to (a non-admin cannot write /Applications).
  return candidates.find((c) => canWrite(dirname(c))) ?? candidates[0] ?? running ?? ''
}

export type HomeDecision =
  /** Running from the home (or not from an .app at all): nothing to do. */
  | { kind: 'home' }
  /** The home has this version or a newer one: open it and quit. */
  | { kind: 'open'; home: string; homeVersion: string }
  /** The home is older: copy this version into it (the old one kept as a zip), reopen the home. */
  | { kind: 'replace'; home: string; homeVersion: string }
  /** Nothing installed yet (first start from the dmg or Downloads): offer "Move to Applications". */
  | { kind: 'offer-move'; home: string }

/** What a copy that starts does about the home. Pure. */
export function homeDecision(running: string | null, myVersion: string, home: string, homeVersion: string | null): HomeDecision {
  if (!running || running === home) return { kind: 'home' }
  if (!homeVersion) return { kind: 'offer-move', home }
  return compareVersions(homeVersion, myVersion) >= 0 ? { kind: 'open', home, homeVersion } : { kind: 'replace', home, homeVersion }
}

/** The one line update.log gets for every decision. */
export function homeLine(running: string | null, myVersion: string, home: string, homeVersion: string | null, action: string): string {
  return `running ${myVersion} from ${running ?? '?'}, home is ${home} (${homeVersion ?? 'not installed'}), ${action}`
}

/** A folder Helm can write into (or create, when it does not exist yet). */
export function canWriteDir(dir: string): boolean {
  for (let d = dir; ; d = dirname(d)) {
    try {
      accessSync(d, constants.W_OK)
      return true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(d) === d) return false
    }
  }
}

/**
 * Windows: electron-builder's NSIS installer keeps its folder in
 * HKCU\Software\<guid> InstallLocation (HKLM for a machine-wide install); <guid> =
 * UUID v5 of the appId (handoff.test.ts checks it against electron-builder's own).
 */
export const WIN_APP_GUID = 'fc01b5b9-51bb-59a6-aa13-3cb0e0664ca7'

/** `reg query` output -> the InstallLocation value. Pure. */
export function parseRegInstallLocation(out: string): string | null {
  return /^\s*InstallLocation\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(out)?.[1] ?? null
}

/** The folder the installer put Helm in, or null (not installed, or not Windows). */
export function windowsInstallDir(): string | null {
  if (process.platform !== 'win32') return null
  for (const hive of ['HKCU', 'HKLM']) {
    try {
      const out = execFileSync('reg', ['query', `${hive}\\Software\\${WIN_APP_GUID}`, '/v', 'InstallLocation'], { encoding: 'utf8', timeout: 10_000, windowsHide: true })
      const dir = parseRegInstallLocation(out)
      if (dir) return dir
    } catch {
      // not in this hive
    }
  }
  return null
}
