/**
 * The pure, Electron-free parts of the updater: Ed25519 signature checks,
 * sha512 of a file, version comparison and the Mac feed file. Unit-tested.
 *
 * Signature scheme (both platforms): base64 Ed25519 signature over the raw
 * bytes of the downloaded file (mac zip, Windows installer). Made with
 * the private key at release time; checked with UPDATE_PUBLIC_KEY.
 */
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'

/** true only when `signatureB64` is a valid Ed25519 signature of `data` by `publicKeyB64` (SPKI DER). */
export function verifySignature(data: Buffer, signatureB64: string | undefined, publicKeyB64: string): boolean {
  if (!signatureB64 || typeof signatureB64 !== 'string') return false
  try {
    const sig = Buffer.from(signatureB64.trim(), 'base64')
    if (sig.length !== 64) return false
    const key = createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' })
    return cryptoVerify(null, data, key, sig)
  } catch {
    return false
  }
}

export async function verifyFileSignature(path: string, signatureB64: string | undefined, publicKeyB64: string): Promise<boolean> {
  try {
    return verifySignature(await readFile(path), signatureB64, publicKeyB64)
  } catch {
    return false
  }
}

/** sha512 of a file, base64 (the format electron-builder writes into latest.yml). */
export function sha512File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha512')
    createReadStream(path)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('base64')))
  })
}

interface Parsed {
  main: number[]
  pre: (string | number)[]
}

function parseVersion(v: string): Parsed | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v ?? '').trim())
  if (!m) return null
  return {
    main: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : []
  }
}

/** Semver order: -1 (a older), 0, 1 (a newer). Unparseable versions count as 0.0.0. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a) ?? { main: [0, 0, 0], pre: [] }
  const pb = parseVersion(b) ?? { main: [0, 0, 0], pre: [] }
  for (let i = 0; i < 3; i++) if (pa.main[i] !== pb.main[i]) return pa.main[i]! > pb.main[i]! ? 1 : -1
  if (!pa.pre.length && !pb.pre.length) return 0
  if (!pa.pre.length) return 1 // 1.0.0 > 1.0.0-beta
  if (!pb.pre.length) return -1
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return x > y ? 1 : -1
    if (typeof x === 'number') return -1
    if (typeof y === 'number') return 1
    return x > y ? 1 : -1
  }
  return 0
}

export function isValidVersion(v: string): boolean {
  return parseVersion(v) !== null
}

/** latest-mac.json, published next to the mac zip. */
export interface MacFeed {
  version: string
  /** File name of the zip, relative to the feed (no folders). */
  file: string
  /** base64 sha512 of the zip. */
  sha512: string
  size: number
  /** base64 Ed25519 signature over the zip bytes. */
  signature: string
  releaseDate?: string
  notes?: string
}

/** Parse + validate the feed file. Throws a plain-English error when it is not usable. */
export function parseMacFeed(json: unknown): MacFeed {
  if (!json || typeof json !== 'object') throw new Error('The update feed is not a JSON object.')
  const o = json as Record<string, unknown>
  const str = (k: string) => (typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string).trim() : undefined)
  const version = str('version')
  const file = str('file')
  const sha512 = str('sha512')
  const signature = str('signature')
  const size = typeof o.size === 'number' && Number.isFinite(o.size) && o.size > 0 ? o.size : undefined
  if (!version || !isValidVersion(version)) throw new Error('The update feed has no valid version.')
  if (!file || /[\\/]|\.\./.test(file) || !/\.zip$/i.test(file)) throw new Error('The update feed names no valid zip file.')
  if (!sha512 || !/^[A-Za-z0-9+/=]{80,100}$/.test(sha512)) throw new Error('The update feed has no sha512.')
  if (!signature) throw new Error('The update is not signed.')
  if (!size) throw new Error('The update feed has no file size.')
  return {
    version,
    file,
    sha512,
    size,
    signature,
    ...(str('releaseDate') ? { releaseDate: str('releaseDate')! } : {}),
    ...(str('notes') ? { notes: str('notes')! } : {})
  }
}

/** Join the feed base URL and a file name. */
export function feedUrl(base: string, file: string): string {
  return `${base.replace(/\/+$/, '')}/${encodeURIComponent(file)}`
}
