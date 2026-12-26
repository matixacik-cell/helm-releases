/**
 * This Helm's own keys for shared chats, and who it has met in each shared workspace. One file,
 * <userData>/together-chats.json, readable by this user only (0600). Nothing in it ever goes to
 * the window, a log or the network except the two PUBLIC keys.
 *
 * Two key pairs per install: Ed25519 signs (hello and every sealed frame), X25519 agrees on the
 * pair's secret that seals what two Helms say to each other (seal.ts). Who may talk is not kept
 * here: in each workspace, holding its code is the proof (share.ts). The people list only lets an
 * offline friend show, greyed, under the one workspace they were met in.
 */
import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** A raw 32-byte public key, base64url (43 characters). */
export type PublicKeyText = string

const KEY_RE = /^[A-Za-z0-9_-]{43}$/
export const isKeyText = (v: unknown): v is PublicKeyText => typeof v === 'string' && KEY_RE.test(v)
/** Ids and session ids on the wire: short, and safe inside the text that gets signed. */
export const isWireId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(v)

interface SavedKey {
  /** Public. */
  x: string
  /** Private. Never leaves this file and this process. */
  d: string
}

/** Someone met in one shared workspace (proved they hold its code). */
export interface MetRecord {
  workspace: string
  id: string
  name: string
  /** When they were last met (ms). */
  at: number
}

interface Saved {
  v: 2
  keys: { sign: SavedKey; box: SavedKey }
  met: MetRecord[]
}

const jwk = (crv: 'Ed25519' | 'X25519', k: SavedKey, priv: boolean) => ({ kty: 'OKP', crv, x: k.x, ...(priv ? { d: k.d } : {}) })

export function publicSignKey(x: PublicKeyText): KeyObject {
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' })
}
export function publicBoxKey(x: PublicKeyText): KeyObject {
  return createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x }, format: 'jwk' })
}

function newKey(type: 'ed25519' | 'x25519'): SavedKey {
  const pair = type === 'ed25519' ? generateKeyPairSync('ed25519') : generateKeyPairSync('x25519')
  const j = pair.privateKey.export({ format: 'jwk' }) as { x?: string; d?: string }
  return { x: j.x ?? '', d: j.d ?? '' }
}

const okKey = (k: unknown): k is SavedKey => !!k && isKeyText((k as SavedKey).x) && isKeyText((k as SavedKey).d)

function okMet(f: unknown): f is MetRecord {
  const r = f as MetRecord
  return !!r && typeof r.workspace === 'string' && r.workspace.length > 0 && isWireId(r.id) && typeof r.name === 'string' && typeof r.at === 'number'
}

/** The text every signature covers: a JSON array, so no field can run into the next. */
export const canon = (parts: readonly (string | number)[]): Buffer => Buffer.from(JSON.stringify(parts), 'utf8')

export class Identity {
  private saved: Saved
  private readonly signPriv: KeyObject
  private readonly boxPriv: KeyObject

  constructor(private readonly file: string) {
    this.saved = this.load()
    this.signPriv = createPrivateKey({ key: jwk('Ed25519', this.saved.keys.sign, true), format: 'jwk' })
    this.boxPriv = createPrivateKey({ key: jwk('X25519', this.saved.keys.box, true), format: 'jwk' })
  }

  private load(): Saved {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Saved>
      if (okKey(raw.keys?.sign) && okKey(raw.keys?.box)) {
        // A v1 file's "friends" (trusted for every workspace after the three words) are dropped: trust is per workspace now.
        const met = (Array.isArray(raw.met) ? raw.met : []).filter(okMet).map((f) => ({ ...f, name: f.name.slice(0, 60) })).slice(-200)
        return { v: 2, keys: { sign: raw.keys!.sign, box: raw.keys!.box }, met }
      }
    } catch {
      // first run, or an unreadable file: new keys
    }
    const fresh: Saved = { v: 2, keys: { sign: newKey('ed25519'), box: newKey('x25519') }, met: [] }
    this.write(fresh)
    return fresh
  }

  private write(s: Saved): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 })
      try {
        chmodSync(tmp, 0o600)
      } catch {
        // Windows: the profile folder's own permissions apply
      }
      renameSync(tmp, this.file)
    } catch {
      // not fatal: the keys last until Helm quits
    }
  }

  get signPub(): PublicKeyText {
    return this.saved.keys.sign.x
  }
  get boxPub(): PublicKeyText {
    return this.saved.keys.box.x
  }

  sign(data: Buffer): string {
    return edSign(null, data, this.signPriv).toString('base64url')
  }

  /** The secret this Helm and the holder of `theirBox` share (and nobody else can work out). */
  sharedSecret(theirBox: PublicKeyText): Buffer {
    return diffieHellman({ privateKey: this.boxPriv, publicKey: publicBoxKey(theirBox) })
  }

  /* ------------------------------------------------------------------ people met, per workspace */

  met(workspace?: string): readonly MetRecord[] {
    return workspace === undefined ? this.saved.met : this.saved.met.filter((m) => m.workspace === workspace)
  }

  /** Remember (or refresh) someone met in this workspace. Saved only when the name changed or a day passed. */
  remember(workspace: string, id: string, name: string, at: number): void {
    const old = this.saved.met.find((m) => m.workspace === workspace && m.id === id)
    const clean = name.slice(0, 60)
    if (old && old.name === clean && at - old.at < 24 * 3600_000) return
    const rec: MetRecord = { workspace, id, name: clean, at }
    this.saved = { ...this.saved, met: [...this.saved.met.filter((m) => m !== old), rec].slice(-200) }
    this.write(this.saved)
  }

  /** Forget everyone met in a workspace (it stopped being shared). */
  forgetWorkspace(workspace: string): void {
    if (!this.saved.met.some((m) => m.workspace === workspace)) return
    this.saved = { ...this.saved, met: this.saved.met.filter((m) => m.workspace !== workspace) }
    this.write(this.saved)
  }
}

/** Does `sig` over `data` come from the holder of this signing key? */
export function verifySig(sign: PublicKeyText | KeyObject, data: Buffer, sig: unknown): boolean {
  if (typeof sig !== 'string' || sig.length !== 86) return false
  try {
    return edVerify(null, data, typeof sign === 'string' ? publicSignKey(sign) : sign, Buffer.from(sig, 'base64url'))
  } catch {
    return false
  }
}
