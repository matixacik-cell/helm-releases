#!/usr/bin/env node
/**
 * Tells macOS (LaunchServices) to forget Helm.app copies made by builds and tests,
 * so a Dock click or `open` can never start one of them instead of the installed
 * Helm (2026-11-11: `open /Applications/Helm.app` started a 0.1.4 backup).
 * Nothing is deleted; a forgotten copy is registered again only if someone opens it.
 *
 *   node scripts/ls-forget.mjs                 dist/mac-arm64/Helm.app (after `npm run package`)
 *   node scripts/ls-forget.mjs <app> [<app>…]  these copies
 *   node scripts/ls-forget.mjs --all-strays    every registered Helm.app except /Applications/Helm.app
 *                                              and ~/Applications/Helm.app (Helm does this itself
 *                                              once per version when it runs from Applications)
 *
 * Import: `import { forgetApps, forgetOnExit } from './ls-forget.mjs'`.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const DIST_APP = join(root, 'dist', 'mac-arm64', 'Helm.app')

/** lsregister -u each path (Mac only, best effort). Returns how many it ran for. */
export function forgetApps(paths) {
  if (process.platform !== 'darwin' || !existsSync(LSREGISTER)) return 0
  let n = 0
  for (const p of new Set(paths.filter(Boolean))) {
    // A path that is gone may still be registered: unregistering it is still right.
    spawnSync(LSREGISTER, ['-u', p], { stdio: 'ignore', timeout: 20_000 })
    n++
  }
  return n
}

/** For test scripts that launch a packaged copy: forget it when the script ends, whatever happens. */
export function forgetOnExit(paths = [DIST_APP]) {
  process.once('exit', () => forgetApps(paths))
}

/** Every registered bundle path with Helm's id (from `lsregister -dump`). */
export function registeredHelmApps() {
  if (process.platform !== 'darwin' || !existsSync(LSREGISTER)) return []
  const r = spawnSync(LSREGISTER, ['-dump'], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, timeout: 120_000 })
  const out = new Set()
  let path = null
  for (const line of (r.stdout ?? '').split('\n')) {
    if (line.startsWith('-----')) path = null
    const p = /^path:\s+(.+?\.app)(?: \(0x[0-9a-f]+\))?$/.exec(line)
    if (p) path = p[1]
    const id = /^identifier:\s+(\S+)/.exec(line)
    if (id && path && id[1] === 'com.matixacik.helm') out.add(path)
  }
  return [...out]
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  let paths
  if (args.includes('--all-strays')) {
    // Kept: /Applications/Helm.app and ~/Applications/Helm.app (matched by shape: scripts never read the real home).
    const keep = (p) => p === '/Applications/Helm.app' || /^\/Users\/[^/]+\/Applications\/Helm\.app$/.test(p)
    paths = registeredHelmApps().filter((p) => !keep(p))
  } else paths = args.length ? args.map((a) => resolve(a)) : [DIST_APP]
  const n = forgetApps(paths)
  console.log(`ls-forget: macOS forgot ${n} Helm.app ${n === 1 ? 'copy' : 'copies'}${n ? `:\n  ${paths.join('\n  ')}` : ''}`)
}
