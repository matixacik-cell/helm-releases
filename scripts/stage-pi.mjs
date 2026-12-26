#!/usr/bin/env node
/**
 * Stages a SMALL copy of Pi (the DeepSeek / API-key brain engine) into build/pi/
 * so the installers can ship it (electron-builder extraResources -> resources/pi).
 *
 * Pi's npm package is ~430 MB with all its build tools; at run time it only needs
 * its prebuilt bundle (dist/bundle) plus a few outside packages the bundle imports.
 * We copy those and their own dependencies, nothing else (~20 MB).
 *
 * Helm runs it with its own Electron binary as Node (ELECTRON_RUN_AS_NODE=1), so
 * friends need neither Node nor Pi installed.
 *
 *   node scripts/stage-pi.mjs [--out build/pi] [--check]
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const outArg = args.indexOf('--out')
const out = resolve(root, outArg >= 0 ? args[outArg + 1] : 'build/pi')
const pkgDir = join(root, 'node_modules', '@earendil-works', 'pi-coding-agent')
if (!existsSync(join(pkgDir, 'dist', 'bundle', 'cli.js'))) {
  console.error('stage-pi: Pi is not installed in node_modules (run npm install).')
  process.exit(1)
}
const nested = join(pkgDir, 'node_modules')

/** Outside packages the bundle imports or require()s (scan both: `rg -o "from \"pkg\"|require\(\"pkg\"\)" dist/bundle`). */
// jiti: Pi loads extensions (Helm's approval / read-only ones) through it with require().
// Pi 1.x: @earendil-works/chord is bundled now (no longer imported). Left out on purpose: quickjs-wasi
// (only the codemode built-in, which Helm never loads) and kerberos / @aws-sdk/* (optional, Bedrock only).
const ENTRY = ['typebox', '@silvia-odwyer/photon-node', 'jiti']

/** Find a package folder the way Node would from inside pi-coding-agent. */
function locate(name, fromDir) {
  let dir = fromDir
  for (;;) {
    const cand = join(dir, 'node_modules', name)
    if (existsSync(join(cand, 'package.json'))) return cand
    const up = dirname(dir)
    if (up === dir || !up.startsWith(pkgDir)) break
    dir = up
  }
  for (const base of [nested, join(root, 'node_modules')]) {
    const cand = join(base, name)
    if (existsSync(join(cand, 'package.json'))) return cand
  }
  return null
}

const picked = new Map() // abs dir -> rel path under node_modules
function walk(name, fromDir) {
  const dir = locate(name, fromDir)
  if (!dir) {
    console.error(`stage-pi: missing package ${name}`)
    process.exit(1)
  }
  if (picked.has(dir)) return
  const rel = dir.startsWith(nested) ? dir.slice(nested.length + 1) : dir.slice(join(root, 'node_modules').length + 1)
  picked.set(dir, rel)
  const pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  for (const dep of Object.keys(pj.dependencies ?? {})) walk(dep, dir)
}
for (const name of ENTRY) walk(name, pkgDir)

rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'dist'), { recursive: true })
cpSync(join(pkgDir, 'dist', 'bundle'), join(out, 'dist', 'bundle'), { recursive: true })
// Themes and export template only. The optional CLI announcement image is unused in RPC mode.
for (const rel of ['modes/interactive/theme', 'core/export-html']) {
  cpSync(join(pkgDir, 'dist', rel), join(out, 'dist', rel), {
    recursive: true,
    filter: (src) => !/\.(map|d\.ts)$/.test(src) && !/export-html[\\/](index|ansi-to-html|tool-renderer)\.js$/.test(src)
  })
}
const pj = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
writeFileSync(
  join(out, 'package.json'),
  JSON.stringify({ name: pj.name, version: pj.version, type: pj.type, piConfig: pj.piConfig, bin: pj.bin, license: pj.license }, null, 2) + '\n'
)
// The pinned Pi package omits its LICENSE. Include the upstream grant and dependency notices.
cpSync(join(root, 'docs/THIRD_PARTY_NOTICES.md'), join(out, 'THIRD_PARTY_NOTICES.md'))
for (const f of ['LICENSE', 'README.md']) if (existsSync(join(pkgDir, f))) cpSync(join(pkgDir, f), join(out, f))
for (const [dir, rel] of picked) {
  cpSync(dir, join(out, 'node_modules', rel), {
    recursive: true,
    filter: (src) => !/[\\/](test|tests|__tests__|src|docs|examples)$/.test(src) && !/\.(map|d\.ts|d\.mts|md)$/.test(src)
  })
}
console.log(`stage-pi: Pi ${pj.version} -> ${out} (${picked.size} packages: ${[...picked.values()].join(', ')})`)
