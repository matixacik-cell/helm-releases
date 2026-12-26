/**
 * Paired phones and the pairing code (Settings > Phone). Kept in `<userData>/phone-link.json`
 * (0600): each phone's id, name, when it paired and the SHA-256 of its token, never the token.
 * A pairing code is 6 digits, lives 10 minutes, works once, and dies after 5 wrong tries.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { PAIR_CODE_MS, PAIR_MAX_TRIES, type PairAnswer } from '@shared/phone-link'

export interface StoredDevice {
  id: string
  name: string
  pairedAt: number
  lastSeen?: number
  /** sha256(token), hex. */
  hash: string
}

interface FileShape {
  v: 1
  port?: number
  devices: StoredDevice[]
}

const sha = (s: string): string => createHash('sha256').update(s).digest('hex')
const MAX_DEVICES = 10

export class PhoneDevices {
  private data: FileShape = { v: 1, devices: [] }
  private code: { value: string; expiresAt: number; tries: number } | null = null

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now
  ) {
    try {
      if (existsSync(file)) {
        const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<FileShape>
        const devices = Array.isArray(raw.devices) ? raw.devices.filter((d): d is StoredDevice => typeof d?.id === 'string' && typeof d.hash === 'string' && /^[0-9a-f]{64}$/.test(d.hash)) : []
        this.data = {
          v: 1,
          devices,
          ...(typeof raw.port === 'number' ? { port: raw.port } : {})
        }
      }
    } catch {
      // A broken file pairs nothing: every phone pairs again.
    }
  }

  private save(data = this.data): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, this.file)
  }

  list(): readonly StoredDevice[] {
    return this.data.devices
  }

  get port(): number | undefined {
    return this.data.port
  }

  set port(p: number | undefined) {
    if (p === this.data.port) return
    this.data = { ...this.data, ...(p ? { port: p } : {}) }
    if (!p) delete this.data.port
    this.save()
  }

  /** A fresh code (the old one stops working). */
  newCode(): { code: string; expiresAt: number } {
    const value = String(randomInt(0, 1_000_000)).padStart(6, '0')
    const expiresAt = this.now() + PAIR_CODE_MS
    this.code = { value, expiresAt, tries: 0 }
    return { code: value, expiresAt }
  }

  cancelCode(): void {
    this.code = null
  }

  hasCode(): boolean {
    return !!this.code && this.code.expiresAt > this.now()
  }

  /** A phone sent `code`: a new device and its token, once. */
  pair(code: string, name: string): PairAnswer & { ok: boolean } {
    const c = this.code
    if (!c || c.expiresAt <= this.now()) {
      this.code = null
      return { ok: false, why: 'no-code' }
    }
    const a = Buffer.from(code.padEnd(6).slice(0, 6))
    const b = Buffer.from(c.value)
    if (!/^\d{6}$/.test(code) || !timingSafeEqual(a, b)) {
      c.tries++
      if (c.tries >= PAIR_MAX_TRIES) {
        this.code = null
        return { ok: false, why: 'too-many' }
      }
      return { ok: false, why: 'wrong-code' }
    }
    this.code = null
    return this.add(name)
  }

  /** The code or the runner's approval request has already authenticated this device. */
  add(name: string): Extract<PairAnswer, { ok: true }> {
    const token = randomBytes(32).toString('base64url')
    const id = `ph_${randomBytes(6).toString('hex')}`
    const clean =
      name
        .replace(/[\u0000-\u001f]/g, '')
        .trim()
        .slice(0, 60) || 'iPhone'
    const devices = [...this.data.devices, { id, name: clean, pairedAt: this.now(), hash: sha(token) }]
    // Oldest go first past the cap.
    const next = { ...this.data, devices: devices.slice(-MAX_DEVICES) }
    this.save(next)
    this.data = next
    return { ok: true, token, device: id, mac: '' }
  }

  /** The device a token belongs to (constant-time over every stored hash). */
  check(token: string): StoredDevice | null {
    const h = Buffer.from(sha(token), 'hex')
    let found: StoredDevice | null = null
    for (const d of this.data.devices) {
      if (timingSafeEqual(h, Buffer.from(d.hash, 'hex'))) found = d
    }
    return found
  }

  seen(id: string): void {
    const d = this.data.devices.find((x) => x.id === id)
    if (!d) return
    d.lastSeen = this.now()
    this.save()
  }

  remove(id: string): boolean {
    const before = this.data.devices.length
    this.data = {
      ...this.data,
      devices: this.data.devices.filter((d) => d.id !== id)
    }
    if (this.data.devices.length === before) return false
    this.save()
    return true
  }
}
