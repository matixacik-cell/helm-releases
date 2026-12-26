/**
 * Share codes on the main side: the random secret (128 bits from the OS) and the
 * realtime room it opens. Encoding/decoding itself is pure: src/shared/together-code.ts.
 */
import { createHash, hkdfSync, randomBytes } from 'node:crypto'
import type { ShareCodeInfo } from '@shared/together'
import { base32Encode, decodeShareCode, encodeShareCode, makeShortCode, SECRET_BYTES, shareLink } from '@shared/together-code'

/** A new code + its helm:// link. `random` is a test seam. */
export function makeShare(info: ShareCodeInfo, random: (n: number) => Uint8Array = (n) => randomBytes(n)): { code: string; link: string } {
  const code = encodeShareCode({ ...info, invite: newInvite(random) }, random(SECRET_BYTES))
  return { code, link: shareLink(code) }
}

/** The part of a code that New code replaces: 80 random bits. */
function newInvite(random: (n: number) => Uint8Array): string {
  return base32Encode(random(10))
}

/**
 * A different code for the same project: the same secret, so the same room and nobody already in it
 * is cut off, with a new invite, so the old code stops adding new people.
 */
export function renewShare(code: string, random: (n: number) => Uint8Array = (n) => randomBytes(n)): { code: string; link: string } {
  const { secret, info } = decodeShareCode(code)
  const next = encodeShareCode({ ...info, invite: newInvite(random) }, secret)
  return { code: next, link: shareLink(next) }
}

/**
 * The realtime room for a code: `helm-` + 32 hex chars of SHA-256(secret). Derived from
 * the secret only, so any spelling of the same code (lower case, no dashes, a link)
 * meets in the same room, and the room name alone does not give the code away.
 */
export function roomName(code: string): string {
  const { secret } = decodeShareCode(code)
  return `helm-${createHash('sha256').update(secret).digest('hex').slice(0, 32)}`
}

/** A new short code (OS randomness). */
export const newShortCode = (random: (n: number) => Uint8Array = (n) => randomBytes(n)): string => makeShortCode(random)

/** The room where a short code's owner hands over the project. The name does not give the code away. */
export function shortRoom(short: string): string {
  return `helm-short-${createHash('sha256').update(`helm-short:${short}`).digest('hex').slice(0, 32)}`
}

/**
 * The key that proves, in shared chats, that a Helm holds this code (together/chats/share.ts).
 * Made from the code's secret, which never travels: the room name is a hash of it, and this key
 * is a different one-way function of it, so neither gives the other or the code away.
 */
export function roomProofKey(code: string): Buffer {
  const { secret } = decodeShareCode(code)
  return Buffer.from(hkdfSync('sha256', secret, 'helm-cs-proof-salt', 'helm-cs-proof-v2', 32))
}
