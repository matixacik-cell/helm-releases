/**
 * The free (ad hoc) seal over the packed Mac app. Electron ships its app, helpers and frameworks with only the
 * linker's signature: the program is signed, the files around it are not, so macOS calls a downloaded copy damaged,
 * with no "Open Anyway". after-pack.cjs seals the finished app.
 * No certificate, no notarising: the first open still needs System Settings.
 */
const { execFileSync } = require('node:child_process')
const { closeSync, existsSync, openSync, readdirSync, readSync } = require('node:fs')
const { basename, dirname, join } = require('node:path')

/** The two helper apps whose code identity carries macOS permissions: committed, never signed again. */
const MAC_HELPERS = [
        { app: 'Tinihero Computer.app', exe: 'tinihero-computer', pinned: join('build', 'computer', 'cdhash.txt') },
        { app: 'Tinihero Dictation.app', exe: 'tinihero-dictation', pinned: join('build', 'dictation', 'cdhash.txt') }
      ]
const KEEP = new Set(MAC_HELPERS.map((h) => h.app))
const MACH_O = new Set(['cffaedfe', 'cefaedfe', 'cafebabe', 'cafebabf'])

const codesign = (args) => execFileSync('/usr/bin/codesign', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

function isMachO(file) {
  const fd = openSync(file, 'r')
  try {
    const head = Buffer.alloc(4)
    return readSync(fd, head, 0, 4, 0) === 4 && MACH_O.has(head.toString('hex'))
  } finally {
    closeSync(fd)
  }
}

/** A bundle's own program is signed with its bundle (codesign treats its path as the bundle). */
function isBundleProgram(file) {
  const dir = dirname(file)
  if (basename(dir) === 'MacOS' && basename(dirname(dir)) === 'Contents') return true
  return basename(dirname(dirname(dir))) === `${basename(file)}.framework`
}

/** Everything in the app that carries a signature, inside out, without the two helper apps. Links are not followed. */
function signedParts(app) {
  const parts = []
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name)
      if (e.isDirectory()) {
        if (KEEP.has(e.name)) continue
        walk(path)
        if (/\.(app|framework)$/.test(e.name)) parts.push(path)
      } else if (e.isFile() && !isBundleProgram(path) && isMachO(path)) parts.push(path)
    }
  }
  walk(app)
  return [...parts, app]
}

/**
 * Why the app's seal is broken, or null when `codesign --verify --deep --strict` accepts it. The helper apps are
 * asked on their own: --deep does not look into apps under Resources, and a damaged one keeps its cdhash.
 */
function sealProblem(app) {
  if (!existsSync(app)) return `there is no app at ${app}`
  const helpers = MAC_HELPERS.map((h) => join(app, 'Contents', 'Resources', h.app)).filter((h) => existsSync(h))
  for (const part of [...helpers, app]) {
    try {
      codesign(['--verify', '--deep', '--strict', part])
    } catch (err) {
      const why = String(err.stderr || err.message).trim().replaceAll(`${part}: `, '').replace(/\s*\n\s*/g, '; ')
      return `${basename(part)} is not validly sealed, so macOS would call a download damaged: ${why}`
    }
  }
  return null
}

/** Signs, inside out, each part that does not verify, then the app itself. Throws when the result does not verify. */
function sealApp(app) {
  const signed = []
  for (const part of signedParts(app)) {
    if (part !== app) {
      try {
        codesign(['--verify', '--strict', part])
        continue
      } catch {
        // Not signed, or no seal over its files: signed below.
      }
    }
    codesign(['--force', '--sign', '-', '--timestamp=none', part])
    signed.push(part)
  }
  const problem = sealProblem(app)
  if (problem) throw new Error(problem)
  return signed
}

module.exports = { MAC_HELPERS, sealApp, sealProblem, signedParts }
