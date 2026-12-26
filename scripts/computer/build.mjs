#!/usr/bin/env node
/**
 * Builds the native helper behind the `computer` tool: Tinihero Computer.app into build/computer/ with swiftc per arch
 * (arm64 + x86_64, macOS 13+), lipo, a tiny bundle (own bundle id, LSUIElement), ad-hoc signed. The result is COMMITTED: macOS ties
 * Accessibility / Screen Recording to the helper's code signature, so it must only
 * change when its sources change (then the permissions are asked once more).
 *
 *   npm run computer:build            rebuild only if the sources changed
 *   npm run computer:build -- --force rebuild anyway (the signature changes!)
 *
 * Writes {source.sha256, cdhash.txt, toolchain.txt} next to each app.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ARCHS, HELPERS, MIN_MACOS, SWIFT_FLAGS, sourceHash, swiftSources } from './source-hash.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const force = process.argv.includes('--force')

if (process.platform !== 'darwin') {
  console.log('The computer helper is Mac only: nothing to build here.')
  process.exit(0)
}
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const sdk = run('xcrun', ['--sdk', 'macosx', '--show-sdk-path']).trim()

for (const helper of Object.values(HELPERS)) build(helper)

function build(helper) {
  const outDir = join(root, ...helper.dir)
  const app = join(outDir, helper.app)
  const hash = sourceHash(root, helper)
  const hashFile = join(outDir, 'source.sha256')
  if (!force && existsSync(join(app, 'Contents', 'MacOS', helper.exe)) && existsSync(hashFile) && readFileSync(hashFile, 'utf8').trim() === hash) {
    console.log(`${helper.app} is up to date (${hash.slice(0, 12)}).`)
    return
  }
  const tmp = mkdtempSync(join(tmpdir(), 'helm-computer-build-'))
  try {
    const bins = []
    for (const arch of ARCHS) {
      const out = join(tmp, `${helper.exe}-${arch}`)
      console.log(`swiftc ${arch}…`)
      run('xcrun', ['swiftc', ...SWIFT_FLAGS, '-target', `${arch}-apple-macos${MIN_MACOS}`, '-sdk', sdk, '-o', out, ...swiftSources(root)])
      bins.push(out)
    }
    const bundle = join(tmp, helper.app)
    mkdirSync(join(bundle, 'Contents', 'MacOS'), { recursive: true })
    run('lipo', ['-create', '-output', join(bundle, 'Contents', 'MacOS', helper.exe), ...bins])
    cpSync(join(root, ...helper.plist), join(bundle, 'Contents', 'Info.plist'))
    mkdirSync(join(bundle, 'Contents', 'Resources'), { recursive: true })
    cpSync(join(root, ...helper.icon), join(bundle, 'Contents', 'Resources', 'icon.icns'))
    writeFileSync(join(bundle, 'Contents', 'PkgInfo'), 'APPL????')
    run('codesign', ['--force', '--sign', '-', '--identifier', helper.id, bundle])
    run('codesign', ['--verify', '--strict', '--all-architectures', bundle])
    // codesign prints the details on stderr.
    const both = (cmd) => execFileSync('/bin/sh', ['-c', `${cmd} 2>&1`, 'sh', bundle], { encoding: 'utf8' })
    const cdhash = /CDHash=([0-9a-f]+)/.exec(both('codesign -dvvv "$1"'))?.[1]
    if (!cdhash) throw new Error('No CDHash in the signature.')
    rmSync(app, { recursive: true, force: true })
    mkdirSync(outDir, { recursive: true })
    cpSync(bundle, app, { recursive: true })
    writeFileSync(hashFile, `${hash}\n`)
    writeFileSync(join(outDir, 'cdhash.txt'), `${cdhash}\n`)
    const targets = ARCHS.map(arch => `${arch}-apple-macos${MIN_MACOS}`).join(', ')
    writeFileSync(join(outDir, 'toolchain.txt'), `${both('xcrun swiftc --version').trim()}\nsdk ${run('xcrun', ['--sdk', 'macosx', '--show-sdk-version']).trim()}\ntargets ${targets}\n`)
    console.log(`Built ${app}\n  cdhash ${cdhash}\n  sources ${hash.slice(0, 12)}`)
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
