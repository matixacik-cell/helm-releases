#!/usr/bin/env node
/**
 * Builds the on-device speech helper behind the composer's mic: Tinihero Dictation.app into build/dictation/ with swiftc arm64 (macOS 13+; newer engines behind availability checks), a tiny
 * bundle (own bundle id, LSUIElement), ad-hoc signed. The result is COMMITTED: macOS ties the
 * Microphone permission to the code signature, so it must change only when the sources change.
 *
 *   npm run dictation:build            rebuild only if the sources changed
 *   npm run dictation:build -- --force rebuild anyway (the signature may change!)
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
/** The name, id and icon are part of the helper signature. */
export const HELPERS = {
  helm: {
    dir: ['build', 'dictation'],
    plist: ['scripts', 'dictation', 'Info.plist'],
    icon: ['build', 'helpers', 'tinihero.icns'],
    id: 'com.matixacik.helm.tinihero.dictation',
    app: 'Tinihero Dictation.app',
    exe: 'tinihero-dictation'
  }
}
const TARGET = 'arm64-apple-macos13.0'
const FLAGS = ['-O', '-swift-version', '5', '-module-name', 'HelmDictation', '-Xlinker', '-dead_strip', '-Xlinker', '-weak_framework', '-Xlinker', 'FoundationModels']
const dir = join(root, 'src', 'main', 'dictation', 'native')
const sources = readdirSync(dir).filter((f) => f.endsWith('.swift')).sort().map((f) => join(dir, f))

export function sourceHash(helper = HELPERS.helm) {
  const h = createHash('sha256')
  for (const f of sources) {
    h.update(f.slice(root.length).replace(/\\/g, '/'))
    h.update('\0')
    h.update(readFileSync(f))
  }
  h.update(readFileSync(join(root, ...helper.plist)))
  h.update(readFileSync(join(root, ...helper.icon)))
  h.update(JSON.stringify({ FLAGS, TARGET, BUNDLE_ID: helper.id }))
  return h.digest('hex')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.platform === 'darwin') for (const helper of Object.values(HELPERS)) build(helper)
  else console.log('The dictation helper is Mac only: nothing to build here.')
}

function build(helper) {
  const outDir = join(root, ...helper.dir)
  const app = join(outDir, helper.app)
  const hash = sourceHash(helper)
  const hashFile = join(outDir, 'source.sha256')
  if (!process.argv.includes('--force') && existsSync(join(app, 'Contents', 'MacOS', helper.exe)) && existsSync(hashFile) && readFileSync(hashFile, 'utf8').trim() === hash) {
    console.log(`${helper.app} is up to date (${hash.slice(0, 12)}).`)
    return
  }
  const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const sdk = run('xcrun', ['--sdk', 'macosx', '--show-sdk-path']).trim()
  const tmp = mkdtempSync(join(tmpdir(), 'helm-dictation-build-'))
  try {
    const bundle = join(tmp, helper.app)
    mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true })
    mkdirSync(join(bundle, 'Contents', 'Resources'), { recursive: true })
    run('xcrun', ['swiftc', ...FLAGS, '-target', TARGET, '-sdk', sdk, '-o', join(bundle, 'Contents', 'MacOS', helper.exe), ...sources])
    cpSync(join(root, ...helper.plist), join(bundle, 'Contents', 'Info.plist'))
    cpSync(join(root, ...helper.icon), join(bundle, 'Contents', 'Resources', 'icon.icns'))
    writeFileSync(join(bundle, 'Contents', 'PkgInfo'), 'APPL????')
    run('codesign', ['--force', '--sign', '-', '--identifier', helper.id, bundle])
    run('codesign', ['--verify', '--strict', bundle])
    const out = execFileSync('/bin/sh', ['-c', 'codesign -dvvv "$1" 2>&1', 'sh', bundle], { encoding: 'utf8' })
    const cdhash = /CDHash=([0-9a-f]+)/.exec(out)?.[1]
    if (!cdhash) throw new Error('No CDHash in the signature.')
    rmSync(app, { recursive: true, force: true })
    mkdirSync(outDir, { recursive: true })
    cpSync(bundle, app, { recursive: true })
    writeFileSync(hashFile, `${hash}\n`)
    writeFileSync(join(outDir, 'cdhash.txt'), `${cdhash}\n`)
    console.log(`Built ${app}\n  cdhash ${cdhash}\n  sources ${hash.slice(0, 12)}`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
