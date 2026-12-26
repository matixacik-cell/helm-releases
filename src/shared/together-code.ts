/**
 * Share codes for "Work together". What people send is a SHORT code, `HELM-7K2Q-XM9`: a room on
 * the live channel where the owner's Helm hands over the full code (readCode, makeShortCode).
 * The full one (`HELM-7Q4K-M2XD-...`) travels inside helm:// links and old messages.
 *
 * Pure (no Node, no DOM), so the Join sheet decodes a pasted code instantly and shows
 * what it is before anything happens. Main makes the 128-bit secret
 * (src/main/together/code.ts) and derives the realtime room from it.
 *
 * Layout, then Crockford base32 in groups of 4 after "HELM-":
 *   [1 byte version = 1] [16 bytes secret] [UTF-8 JSON {r, b, i}] [2 bytes CRC-16]
 * `i` = the invite: the part that changes when the owner makes a new code (the secret, and so the room, stays).
 * Older versions also made codes with a kind `k` and its fields (p): read and kept, never made (`ShareCodeInfo.older`).
 * The secret makes the code unguessable (128 bits); the JSON carries the repo URL
 * and branch; the CRC catches a typo before anyone waits on a clone.
 */
import { EDITION } from './edition'

import type { ShareCodeInfo } from './together'

export const CODE_PREFIX = 'HELM'
export const SECRET_BYTES = 16
const VERSION = 1
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export class ShareCodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ShareCodeError'
  }
}

/* ---------------------------------------------------------------- base32 (Crockford) */

export function base32Encode(bytes: Uint8Array): string {
  let out = ''
  let buf = 0
  let bits = 0
  for (const b of bytes) {
    buf = (buf << 8) | b
    bits += 8
    while (bits >= 5) {
      out += ALPHABET[(buf >>> (bits - 5)) & 31]
      bits -= 5
    }
    buf &= (1 << bits) - 1
  }
  if (bits > 0) out += ALPHABET[(buf << (5 - bits)) & 31]
  return out
}

/** Crockford decoding: case-insensitive, O->0, I/L->1; anything else not in the alphabet throws. */
export function base32Decode(text: string): Uint8Array {
  const out: number[] = []
  let buf = 0
  let bits = 0
  for (const raw of text.toUpperCase()) {
    const ch = raw === 'O' ? '0' : raw === 'I' || raw === 'L' ? '1' : raw
    const v = ALPHABET.indexOf(ch)
    if (v < 0) throw new ShareCodeError('That code has a letter Tinihero does not use. Copy it again.')
    buf = (buf << 5) | v
    bits += 5
    if (bits >= 8) {
      out.push((buf >>> (bits - 8)) & 255)
      bits -= 8
    }
    buf &= (1 << bits) - 1
  }
  return Uint8Array.from(out)
}

/* ---------------------------------------------------------------- CRC-16/CCITT-FALSE */

export function crc16(bytes: Uint8Array): number {
  let crc = 0xffff
  for (const b of bytes) {
    crc ^= b << 8
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc
}

/* ---------------------------------------------------------------- repo URLs */

/** github https / ssh URLs become `gh:owner/repo` inside the code (shorter); anything else stays. */
export function packRepo(url: string | null): string | null {
  if (!url) return null
  const m = /^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim())
  return m ? `gh:${m[1]}/${m[2]}` : url.trim()
}

/** `gh:owner/repo` -> https://github.com/owner/repo (https: the friend needs no SSH key). */
export function unpackRepo(packed: string | null): string | null {
  if (!packed) return null
  const m = /^gh:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(packed)
  return m ? `https://github.com/${m[1]}/${m[2]}` : packed
}

/** A repo URL with any user name / password / token removed (never put a token in a code). */
export function stripCredentials(url: string): string {
  return url.trim().replace(/^(https?:\/\/)[^/@\s]+@/i, '$1')
}

/** "https://github.com/a/rescue-animals.git" -> "rescue-animals"; a local path -> its last folder. */
export function repoName(repo: string | null, fallback = 'project'): string {
  if (!repo) return fallback
  const last = repo.replace(/[\\/]+$/, '').split(/[\\/:]/).filter(Boolean).pop() ?? ''
  const clean = last.replace(/\.git$/i, '').replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[.-]+/, '')
  return clean || fallback
}

/* ---------------------------------------------------------------- codes */

/** Make a code. `secret` = 16 random bytes (main: crypto.randomBytes). */
export function encodeShareCode(info: ShareCodeInfo, secret: Uint8Array): string {
  if (secret.length !== SECRET_BYTES) throw new Error('a share code needs a 16-byte secret')
  // Defaults stay out (branch main): a GitHub project's code is ~24 groups, ~33 with the invite.
  const json = JSON.stringify({
    ...info.older,
    ...(info.repo ? { r: packRepo(info.repo) } : {}),
    ...(info.branch && info.branch !== 'main' ? { b: info.branch } : {}),
    ...(info.invite ? { i: info.invite } : {})
  })
  const body = new TextEncoder().encode(json)
  const bytes = new Uint8Array(1 + SECRET_BYTES + body.length + 2)
  bytes[0] = VERSION
  bytes.set(secret, 1)
  bytes.set(body, 1 + SECRET_BYTES)
  const crc = crc16(bytes.subarray(0, bytes.length - 2))
  bytes[bytes.length - 2] = crc >>> 8
  bytes[bytes.length - 1] = crc & 255
  return group(base32Encode(bytes))
}

function group(chars: string): string {
  return [CODE_PREFIX, ...(chars.match(/.{1,4}/g) ?? [])].join('-')
}

/** The code inside whatever the user pasted: a helm:// link, extra spaces, lower case, line breaks. */
export function extractCode(text: string): string {
  const t = text.trim()
  const link = /helm:\/\/join\/([A-Za-z0-9-]+)/i.exec(t)
  const raw = link ? link[1]! : t
  return raw.replace(/[\s-]+/g, '').replace(new RegExp(`^${CODE_PREFIX}`, 'i'), '')
}

export interface DecodedCode {
  /** The canonical code (HELM-XXXX-...): what SharedProject.code holds. */
  code: string
  secret: Uint8Array
  info: ShareCodeInfo
}

/** Decode a pasted code. Throws ShareCodeError with a plain sentence when it is wrong. */
export function decodeShareCode(text: string): DecodedCode {
  const chars = extractCode(text)
  if (!chars) throw new ShareCodeError('Paste the code your friend sent you.')
  if (chars.length < 40) throw new ShareCodeError('That code is too short. Copy the whole code again.')
  // Base32 of N bytes decodes back to exactly N bytes (the last char's spare bits are dropped).
  const b = base32Decode(chars)
  const len = b.length
  const typo = new ShareCodeError('That code has a typo somewhere. Copy it again from your friend’s message.')
  if (len < 1 + SECRET_BYTES + 2 || crc16(b.subarray(0, len - 2)) !== ((b[len - 2]! << 8) | b[len - 1]!)) throw typo
  if (b[0] !== VERSION) throw new ShareCodeError('That code is from a newer Tinihero. Update Tinihero, then try again.')
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(1 + SECRET_BYTES, len - 2))) as Record<string, unknown>
  } catch {
    throw typo
  }
  const older = parsed.k === undefined ? undefined : { k: parsed.k, ...(parsed.p === undefined ? {} : { p: parsed.p }) }
  const repo = typeof parsed.r === 'string' && parsed.r ? unpackRepo(parsed.r) : null
  const branch = typeof parsed.b === 'string' && parsed.b.trim() ? parsed.b.trim() : 'main'
  if (!older && !repo) throw typo
  // `i`, the invite (Work together's auto-add): absent on codes made before it.
  const invite = typeof parsed.i === 'string' && /^[0-9A-Z]{16}$/.test(parsed.i) ? parsed.i : undefined
  return { code: group(base32Encode(b)), secret: b.slice(1, 1 + SECRET_BYTES), info: { repo, branch, ...(invite ? { invite } : {}), ...(older ? { older } : {}) } }
}

/** The code, or null when it does not decode (no throw: the Join sheet's live preview). */
export function tryDecodeShareCode(text: string): { ok: true; decoded: DecodedCode } | { ok: false; message: string } {
  try {
    return { ok: true, decoded: decodeShareCode(text) }
  } catch (err) {
    return { ok: false, message: err instanceof ShareCodeError ? err.message : 'That code does not work.' }
  }
}

export const shareLink = (code: string): string => `${EDITION.protocol}://join/${code}`

/* ---------------------------------------------------------------- short codes */

/** No 0/O or 1/I/L: nothing to mix up when reading one out. */
export const SHORT_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
const SHORT_DATA = 6

/** The check letter: position-weighted (a prime 31 catches any one wrong letter and any two swapped). */
function shortCheck(data: string): string {
  let sum = 0
  for (let i = 0; i < data.length; i++) sum += (i + 1) * SHORT_ALPHABET.indexOf(data[i]!)
  return SHORT_ALPHABET[sum % SHORT_ALPHABET.length]!
}

const shortFormat = (chars: string) => `${CODE_PREFIX}-${chars.slice(0, 4)}-${chars.slice(4)}`

/** A new short code: 6 random letters + the check letter. `random` = main's crypto.randomBytes. */
export function makeShortCode(random: (n: number) => Uint8Array): string {
  let data = ''
  while (data.length < SHORT_DATA) {
    for (const b of random(16)) {
      // 248 = 8 * 31: anything above would favor the first letters.
      if (b < 248 && data.length < SHORT_DATA) data += SHORT_ALPHABET[b % 31]
    }
  }
  return shortFormat(data + shortCheck(data))
}

export type ReadCode = { kind: 'short'; code: string } | { kind: 'long'; decoded: DecodedCode } | { kind: 'bad'; message: string; whole: boolean }

/** What the user typed or pasted: a short code, a full code (or a helm:// link), or what is wrong with it. */
export function readCode(text: string): ReadCode {
  const chars = extractCode(text).toUpperCase()
  const typo = 'That code has a typo somewhere. Copy it again from your friend’s message.'
  if (chars.length === SHORT_DATA + 1) {
    if ([...chars].some((c) => !SHORT_ALPHABET.includes(c)) || shortCheck(chars.slice(0, SHORT_DATA)) !== chars[SHORT_DATA]) return { kind: 'bad', message: typo, whole: true }
    return { kind: 'short', code: shortFormat(chars) }
  }
  if (chars.length < 40) return { kind: 'bad', message: chars.length ? 'That code is too short. Copy the whole code again.' : 'Paste the code your friend sent you.', whole: chars.length > SHORT_DATA + 1 }
  const r = tryDecodeShareCode(text)
  return r.ok ? { kind: 'long', decoded: r.decoded } : { kind: 'bad', message: r.message, whole: true }
}
