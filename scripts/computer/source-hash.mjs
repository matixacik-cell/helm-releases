// The fingerprint of the computer helper's sources (Swift files + Info.plist + build flags).
// build.mjs writes it next to the built app; a unit test checks the committed app
// was built from the sources in the repo (src/main/computer/helper-bundle.test.ts).
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const NATIVE_DIR = ['src', 'main', 'computer', 'native']
/**
 * The name, id and icon are part of the helper signature.
 */
export const HELPERS = {
  helm: {
    dir: ['build', 'computer'],
    plist: ['scripts', 'computer', 'Info.plist'],
    icon: ['build', 'helpers', 'tinihero.icns'],
    id: 'com.matixacik.helm.tinihero.computer',
    app: 'Tinihero Computer.app',
    exe: 'tinihero-computer'
  }
}
export const MIN_MACOS = '13.0'
export const ARCHS = ['arm64', 'x86_64']
/** Pinned compiler flags (the toolchain version is recorded in build/computer/toolchain.txt). */
export const SWIFT_FLAGS = ['-O', '-swift-version', '5', '-module-name', 'HelmComputer', '-Xlinker', '-dead_strip']

export function swiftSources(root) {
  const dir = join(root, ...NATIVE_DIR)
  return readdirSync(dir)
    .filter((f) => f.endsWith('.swift'))
    .sort()
    .map((f) => join(dir, f))
}

export function sourceHash(root, helper = HELPERS.helm) {
  const h = createHash('sha256')
  for (const f of swiftSources(root)) {
    h.update(f.slice(root.length).replace(/\\/g, '/'))
    h.update('\0')
    h.update(readFileSync(f))
  }
  h.update(readFileSync(join(root, ...helper.plist)))
  h.update(readFileSync(join(root, ...helper.icon)))
  h.update(JSON.stringify({ SWIFT_FLAGS, MIN_MACOS, ARCHS, BUNDLE_ID: helper.id }))
  return h.digest('hex')
}
