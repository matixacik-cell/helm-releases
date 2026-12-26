import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { detailKinds, type Detail, type Login, type VaultRequest, type VaultView } from '@shared/logins'
import { looksLikeCardNumber } from '../computer/safety'
import { bundle, site } from './place'
import type { Protector } from './seal'

export interface SavedLogin extends Login { password: string }
export interface Records { logins: SavedLogin[]; details: Detail[] }
const here = process.platform === 'win32' ? 'PC' : 'Mac'
export const locked = 'Tinihero couldn’t open your saved logins on this ' + here + '. Nothing changed.'
export const noStorage = 'Encrypted storage doesn’t work on this ' + here + ', so Tinihero can’t save passwords here. Nothing was saved.'

/** Electron's safeStorage, only for a file an older Helm wrote with it. Its keychain is never asked otherwise. */
export type OldProtector = Pick<Electron.SafeStorage, 'isEncryptionAvailable' | 'decryptString'>
// New files start with this. An old one starts with the length of its key, so with a zero byte.
const MARK = Buffer.from('HLM2')

function open<T>(key: Buffer, raw: Buffer): T {
  const cipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
  cipher.setAuthTag(raw.subarray(12, 28))
  return JSON.parse(Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]).toString())
}

// A fresh authenticated envelope on every write. Only the random file key
// goes to the Secure Enclave (Windows: the TPM). Never a fallback to plain text or .env.
export class EncryptedFile<T> {
  private queue: Promise<unknown> = Promise.resolve()
  constructor(protected file: string, private empty: () => T, private protector?: Protector, private old?: OldProtector) {}

  available() { return this.protector?.available() ?? Promise.resolve(false) }

  read(): Promise<T> { return this.turn(() => this.load()) }

  protected async load(): Promise<T> {
    try {
      if (!this.protector) throw Error()
      if (!existsSync(this.file)) return this.empty()
      const raw = readFileSync(this.file)
      const isNew = raw.subarray(0, 4).equals(MARK)
      const body = isNew ? raw.subarray(4) : raw
      const end = 4 + body.readUInt32BE()
      const wrap = body.subarray(4, end)
      if (isNew) return open<T>(await this.protector.unwrap(wrap), body.subarray(end))
      if (!this.old?.isEncryptionAvailable()) throw Error()
      const records = open<T>(Buffer.from(this.old.decryptString(wrap), 'base64'), body.subarray(end))
      // Opened the old way once. If it cannot be rewritten now, the old file stays and is tried again next time.
      await this.write(records).catch(() => undefined)
      return records
    } catch { throw Error(locked) }
  }

  protected async write(records: T) {
    if (!this.protector) throw Error()
    const key = randomBytes(32)
    const wrap = await this.protector.wrap(key)
    const size = Buffer.alloc(4)
    size.writeUInt32BE(wrap.length)
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const text = JSON.stringify(records)
    const body = Buffer.concat([cipher.update(text), cipher.final()])
    const sealed = Buffer.concat([iv, cipher.getAuthTag(), body])
    // The file the user has is only replaced by one that was proven to open.
    if (JSON.stringify(open(await this.protector.unwrap(wrap), sealed)) !== text) throw Error()
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const tmp = this.file + '.' + randomUUID()
    try {
      writeFileSync(tmp, Buffer.concat([MARK, size, wrap, sealed]), { mode: 0o600, flag: 'wx' })
      renameSync(tmp, this.file)
    } catch (e) { rmSync(tmp, { force: true }); throw e }
  }

  // One change at a time. Each one reads the file the last one wrote.
  protected turn<U>(work: () => Promise<U>): Promise<U> {
    const next = this.queue.then(work, work)
    this.queue = next.catch(() => undefined)
    return next
  }

  replace(data: T): Promise<void> { return this.turn(() => this.write(data)) }
}

export class Vault extends EncryptedFile<Records> {
  constructor(file: string, protector?: Protector, old?: OldProtector) {
    super(file, () => ({ logins: [], details: [] }), protector, old)
  }

  settings(req: VaultRequest, csv?: string): Promise<VaultView> { return this.turn(() => this.change(req, csv)) }

  /** From Helm's own sign-in box. The same account again means a new password for it. */
  save(entry: Pick<Login, 'kind' | 'place' | 'username'>, password: string): Promise<{ id: string } | { error: string }> {
    return this.turn(async () => {
      if (!await this.available()) return { error: noStorage }
      try {
        const data = await this.load()
        const same = data.logins.filter(l => l.kind === entry.kind && l.place === entry.place)
        const known = same.find(l => l.username.toLowerCase() === entry.username.trim().toLowerCase())
        let label = known?.label ?? ''
        for (let n = 2; !known && same.some(l => l.label === label); n++) label = 'Account ' + n
        const row = login({ ...entry, id: known?.id ?? '', label }, password)
        if (!row) return { error: 'Check the account and the password. Card numbers can’t be saved.' }
        data.logins = [...data.logins.filter(l => l.id !== row.id), row]
        await this.write(data)
        return { id: row.id }
      } catch { return { error: locked } }
    })
  }

  private async change(req: VaultRequest, csv?: string): Promise<VaultView> {
    if (!await this.available()) return { logins: [], details: [], storage: 'off', error: noStorage }
    if (req.action === 'reset' && existsSync(this.file)) {
      // Only what cannot be opened here is put aside, and it is never deleted.
      try { await this.load() } catch { renameSync(this.file, this.file + '.unreadable-' + Date.now()) }
    }
    try {
      const data = await this.load()
      let imported: VaultView['imported']
      if (req.action === 'login') {
        const row = login(req.login, req.password)
        if (!row) return view(data, 'Check the site or app, username and password. Leave out card numbers.')
        const others = data.logins.filter(l => l.id !== row.id)
        if (others.some(l => l.kind === row.kind && l.place === row.place &&
          (l.username === row.username || l.label.toLowerCase() === row.label.toLowerCase())))
          return view(data, 'Use a different label and username for each account here.')
        data.logins = [...others, row]
      } else if (req.action === 'detail') {
        const { id, kind, value, label } = req.detail
        if (!detailKinds.includes(kind) || !valid(value) || !valid(label, true) || (kind === 'Other' && !label.trim()) ||
          restricted(label) || /\b(?:password|heslo|passphrase|otp|passcode|token|secret)\b/i.test(label) || !safeDetail(value, kind))
          return view(data, 'Use a personal detail. Leave out passwords, codes, card, bank and ID numbers.')
        const others = data.details.filter(d => d.id !== id)
        if (others.some(d => d.kind === kind && d.label.toLowerCase() === label.trim().toLowerCase()))
          return view(data, 'Give this detail a different label.')
        data.details = [...others, { id: id || randomUUID(), kind, value: value.trim(), label: label.trim() }]
      } else if (req.action === 'delete') {
        data.logins = data.logins.filter(l => l.id !== req.id)
        data.details = data.details.filter(d => d.id !== req.id)
      } else if (req.action === 'import') {
        const rows = parseExport(csv ?? '')
        if (!rows) return view(data, 'Choose a CSV export from Chrome or Apple Passwords.')
        imported = { added: 0, existing: 0, skipped: 0 }
        for (const row of rows) {
          if (!row) { imported.skipped++; continue }
          const same = data.logins.filter(l => l.kind === 'site' && l.place === row.place)
          if (same.some(l => l.username === row.username)) { imported.existing++; continue }
          for (let n = 2; same.some(l => l.label === row.label); n++) row.label = 'Account ' + n
          data.logins.push(row)
          imported.added++
        }
      } else return view(data)
      await this.write(data)
      return { ...view(data), imported }
    } catch { return { logins: [], details: [], storage: 'unreadable', error: locked } }
  }
}

function view(data: Records, error?: string): VaultView {
  return { logins: data.logins.map(({ id, kind, place, username, label }) => ({ id, kind, place, username, label })), details: data.details, error }
}

export function restricted(label: string) {
  if (/\b(?:kart\w*|bezpecnostn\w* kod|bankov\w* ucet)\b/i.test(label.normalize('NFD').replace(/\p{M}/gu, ''))) return true
  return /\b(?:cc|cards?|cardnumber|creditcard|debitcard|ccnum|cvv2?|cvc2?|csc|security ?code|pin|expir\w*|bank|iban|swift|routing|account ?(?:no|number)|bankaccount|sort code|bic|national insurance|tin|ein|ssn|social security|passport|identity|national ?id|tax ?id|id ?number|personal identification|driver.?s? licen[cs]e)\b/i.test(label.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' '))
}
function valid(value: string, label = false) {
  return typeof value === 'string' && (label || !!value.trim()) && value.length <= (label ? 40 : 1024) &&
    !/[\x00-\x1f\x7f]/.test(value) && !looksLikeCardNumber(value)
}
function safeDetail(value: string, kind: Detail['kind']) {
  return !/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){11,30}\b/i.test(value) &&
    !/\b\d{3}-\d{2}-\d{4}\b/.test(value) && (kind === 'Phone' || !/(?:\d[ -]?){9,}/.test(value))
}
function login(input: Login, password: string): SavedLogin | undefined {
  const { id, kind, username, label } = input
  const place = kind === 'site' ? site(input.place.trim()) : kind === 'app' ? bundle(input.place.trim()) : undefined
  if (place && valid(username) && valid(password) && valid(label, true) &&
      username.trim() !== password && label.trim() !== password && place !== password)
    return { id: id || randomUUID(), kind, place, username: username.trim(), label: label.trim(), password }
}

// Parse by header, including Apple's optional Notes and OTPAuth. Never retain
// extra columns. Quotes can contain commas, doubled quotes and newlines.
function parseExport(text: string) {
  const rows: string[][] = []
  let quoted = false, row: string[] = [], cell = ''
  text = text.replace(/^\uFEFF/, '') + '\n'
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++ }
      else quoted = !quoted
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(cell)
      cell = ''
      if (c === '\n') {
        if (row.some(Boolean)) rows.push(row)
        row = []
      }
    } else if (quoted || c !== '\r') cell += c
  }
  const header = rows.shift()?.map(s => s.trim().toLowerCase())
  if (quoted || !header || !['url', 'username', 'password'].every(k => header.includes(k))) return
  return rows.map(fields => {
    const get = (k: string) => fields[header.indexOf(k)] ?? ''
    const place = site(get('url'), true)
    return place && fields.length === header.length ? login({ id: '', kind: 'site', place, username: get('username'), label: '' }, get('password')) : undefined
  })
}
