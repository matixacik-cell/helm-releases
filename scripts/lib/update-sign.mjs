/**
 * Signing for the update feed (used by the updater tests: scripts/e2e-update.mjs, scripts/ci/windows-*-check.mjs).
 *
 * Scheme: base64 Ed25519 signature over a file's raw bytes, with the private key named by
 * HELM_SIGNING_KEY (never in the repo, never printed).
 * The app checks it with the public key in src/main/updater/public-key.ts.
 *   - mac:     latest-mac.json { version, file, sha512, size, signature }
 *   - windows: <installer>.sig next to the installer (latest.yml from electron-builder untouched)
 */
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/** Empty = no key here: the tests then sign with a throwaway one. */
export const SIGNING_KEY_PATH = process.env.HELM_SIGNING_KEY || ''

export function loadSigningKey(path = SIGNING_KEY_PATH) {
  const mode = statSync(path).mode & 0o777
  if (mode & 0o077) throw new Error(`${path} must be private (chmod 600), it is ${mode.toString(8)}`)
  return createPrivateKey(readFileSync(path))
}

/** base64 SPKI of the key's public half (must equal UPDATE_PUBLIC_KEY in the app). */
export function publicKeyB64(key) {
  return createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64')
}

export function signFile(file, key) {
  return sign(null, readFileSync(file), key).toString('base64')
}

export function sha512B64(file) {
  return createHash('sha512').update(readFileSync(file)).digest('base64')
}

/** Write latest-mac.json for `zip` into `outDir`. Returns the feed object. */
export function writeMacFeed(zip, version, outDir, key, notes) {
  const feed = {
    version,
    file: basename(zip),
    sha512: sha512B64(zip),
    size: statSync(zip).size,
    signature: signFile(zip, key),
    releaseDate: new Date().toISOString(),
    ...(notes ? { notes } : {})
  }
  writeFileSync(join(outDir, 'latest-mac.json'), JSON.stringify(feed, null, 2) + '\n')
  return feed
}

/** Write <installer>.sig next to the installer (or into outDir). */
export function writeWinSignature(installer, key, outDir) {
  const sigFile = join(outDir ?? join(installer, '..'), `${basename(installer)}.sig`)
  writeFileSync(sigFile, signFile(installer, key) + '\n')
  return sigFile
}
