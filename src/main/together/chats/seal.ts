/**
 * Sealing what two checked Helms say to each other. The realtime room is public to anyone who
 * knows its name, so every message about a chat is:
 *
 * - encrypted (AES-256-GCM) with a key only these two Helms can work out: X25519 between their
 *   two box keys, then HKDF with the room, both ids, the direction and BOTH Helms' session ids;
 * - signed (Ed25519) by the sender, over the header and the ciphertext;
 * - numbered: a frame is taken once, and only with a number above the last one from that sender.
 *
 * A session id is new every time a Helm starts, and the receiver's id is part of the key and the
 * header. So a frame recorded yesterday, or one meant for someone else, opens nothing today.
 *
 * A message is JSON, compressed, then cut into frames small enough for the realtime server.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, type KeyObject } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { canon, isWireId, verifySig } from './identity'

/** Ciphertext bytes per frame (about 40 KB once it is base64 inside JSON). */
export const FRAME_BYTES = 30_000
/** A message is at most this many frames (about 1.9 MB compressed). */
export const MAX_PARTS = 64
/** What one message may unpack to. */
export const MAX_MESSAGE_BYTES = 6 * 1024 * 1024
const PART_WAIT_MS = 30_000
const MAX_OPEN_MESSAGES = 8

export interface Frame {
  t: 'm'
  /** From (person id) and to. */
  f: string
  to: string
  /** The sender's session id and the receiver's, as the sender knows it. */
  s: string
  r: string
  /** The frame's number in this session, counting up from 1. */
  n: number
  /** Part of a longer message: [message id, index, how many]. */
  p?: [string, number, number]
  /** Ciphertext + tag, base64url. */
  c: string
  /** The sender's signature, base64url. */
  g: string
}

/** The key for one direction of one pair of sessions. */
export function sessionKey(shared: Buffer, room: string, from: string, to: string, fromSid: string, toSid: string): Buffer {
  return Buffer.from(hkdfSync('sha256', shared, canon(['helm-cs-salt', fromSid, toSid]), canon(['helm-cs-v1', room, from, to]), 32))
}

const header = (room: string, f: Pick<Frame, 'f' | 'to' | 's' | 'r' | 'n' | 'p'>): Buffer => canon(['helm-cs-frame', room, f.f, f.to, f.s, f.r, f.n, f.p ? f.p[0] : '', f.p ? f.p[1] : 0, f.p ? f.p[2] : 0])

function nonceOf(n: number): Buffer {
  const b = Buffer.alloc(12)
  b.writeBigUInt64BE(BigInt(n), 4)
  return b
}

export interface SendSession {
  room: string
  from: string
  to: string
  fromSid: string
  toSid: string
  key: Buffer
  /** The last number used. */
  n: number
}

/** Seal one message into frames. `sign` signs with the sender's own key. */
export function sealMessage(sess: SendSession, message: unknown, sign: (data: Buffer) => string, frameBytes = FRAME_BYTES): Frame[] | null {
  const json = Buffer.from(JSON.stringify(message), 'utf8')
  if (json.length > MAX_MESSAGE_BYTES) return null
  const packed = deflateRawSync(json)
  const total = Math.max(1, Math.ceil(packed.length / frameBytes))
  if (total > MAX_PARTS) return null
  const mid = total > 1 ? randomBytes(9).toString('base64url') : ''
  const frames: Frame[] = []
  for (let i = 0; i < total; i++) {
    const n = ++sess.n
    const head = { f: sess.from, to: sess.to, s: sess.fromSid, r: sess.toSid, n, ...(total > 1 ? { p: [mid, i, total] as [string, number, number] } : {}) }
    const aad = header(sess.room, head)
    const cipher = createCipheriv('aes-256-gcm', sess.key, nonceOf(n))
    cipher.setAAD(aad)
    const body = Buffer.concat([cipher.update(packed.subarray(i * frameBytes, (i + 1) * frameBytes)), cipher.final(), cipher.getAuthTag()])
    frames.push({ t: 'm', ...head, c: body.toString('base64url'), g: sign(Buffer.concat([aad, body])) })
  }
  return frames
}

export interface OpenSession {
  room: string
  /** The sender. */
  from: string
  /** Me. */
  to: string
  fromSid: string
  toSid: string
  key: Buffer
  /** The sender's signing key (the one this person confirmed). */
  signKey: KeyObject
  /** The highest frame number taken so far. */
  last: number
  parts: Map<string, { of: number; got: (Buffer | undefined)[]; bytes: number; at: number }>
}

export type OpenResult = { ok: true; message?: unknown } | { ok: false; why: 'shape' | 'not-for-me' | 'session' | 'signature' | 'replay' | 'decrypt' | 'parts' | 'unpack' }

/** Is this a frame at all (types and sizes)? */
export function isFrame(v: unknown): v is Frame {
  const f = v as Frame
  if (!f || f.t !== 'm' || !isWireId(f.f) || !isWireId(f.to) || !isWireId(f.s) || !isWireId(f.r)) return false
  if (!Number.isSafeInteger(f.n) || f.n < 1 || typeof f.c !== 'string' || f.c.length > 2 * FRAME_BYTES || typeof f.g !== 'string') return false
  if (f.p !== undefined) {
    const p = f.p
    if (!Array.isArray(p) || p.length !== 3 || !isWireId(p[0]) || !Number.isSafeInteger(p[1]) || !Number.isSafeInteger(p[2]) || p[2] < 2 || p[2] > MAX_PARTS || p[1] < 0 || p[1] >= p[2]) return false
  }
  return true
}

/**
 * Take one frame. Checked in this order: it is for me and for THIS session of mine, it is signed
 * by the friend, its number is new, it decrypts. Only then is the number used up. A message in
 * several frames comes back once its last frame arrived.
 */
export function openFrame(sess: OpenSession, frame: Frame, now: number): OpenResult {
  if (!isFrame(frame)) return { ok: false, why: 'shape' }
  if (frame.to !== sess.to || frame.f !== sess.from) return { ok: false, why: 'not-for-me' }
  if (frame.r !== sess.toSid || frame.s !== sess.fromSid) return { ok: false, why: 'session' }
  const aad = header(sess.room, frame)
  const body = Buffer.from(frame.c, 'base64url')
  if (body.length < 16 || !verifySig(sess.signKey, Buffer.concat([aad, body]), frame.g)) return { ok: false, why: 'signature' }
  if (frame.n <= sess.last) return { ok: false, why: 'replay' }
  let chunk: Buffer
  try {
    const d = createDecipheriv('aes-256-gcm', sess.key, nonceOf(frame.n))
    d.setAAD(aad)
    d.setAuthTag(body.subarray(body.length - 16))
    chunk = Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()])
  } catch {
    return { ok: false, why: 'decrypt' }
  }
  sess.last = frame.n
  let packed = chunk
  if (frame.p) {
    const [mid, i, of] = frame.p
    for (const [k, v] of sess.parts) if (now - v.at > PART_WAIT_MS) sess.parts.delete(k)
    let m = sess.parts.get(mid)
    if (!m) {
      if (sess.parts.size >= MAX_OPEN_MESSAGES) sess.parts.delete(sess.parts.keys().next().value as string)
      m = { of, got: new Array<Buffer | undefined>(of).fill(undefined), bytes: 0, at: now }
      sess.parts.set(mid, m)
    }
    if (m.of !== of || m.got[i]) return { ok: false, why: 'parts' }
    m.got[i] = chunk
    m.bytes += chunk.length
    if (m.got.some((x) => !x)) return { ok: true }
    sess.parts.delete(mid)
    packed = Buffer.concat(m.got as Buffer[])
  }
  try {
    return { ok: true, message: JSON.parse(inflateRawSync(packed, { maxOutputLength: MAX_MESSAGE_BYTES }).toString('utf8')) as unknown }
  } catch {
    return { ok: false, why: 'unpack' }
  }
}
