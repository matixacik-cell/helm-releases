import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ACCOUNT_LABELS, ACCOUNT_PROVIDERS, resetTime, type AccountProvider, type SubscriptionAccount, type SubscriptionAccountsView, type UsageWindow } from '@shared/subscription-accounts'

type Usage = Pick<SubscriptionAccount, 'fiveHour' | 'weekly' | 'modelWeeks'>
type AccountInfo = Pick<SubscriptionAccount, 'connected' | 'email' | 'plan' | 'models'> & Usage
interface SavedAccounts {
  autoSwitch: boolean
  accounts: SubscriptionAccount[]
  excludedLegacy: AccountProvider[]
}

export function legacyAccountId(provider: AccountProvider): string {
  return `local-${provider}`
}

/** Account order, quota, and identity only. Vendor credentials never pass through this store. */
export class SubscriptionAccountPool {
  private readonly file: string
  private readonly data: SavedAccounts
  private updatedAt?: number
  private readonly active = new Map<string, number>()

  constructor(userData: string, private readonly now = Date.now) {
    this.file = join(userData, 'subscription-accounts.json')
    try {
      const loaded = JSON.parse(readFileSync(this.file, 'utf8')) as SavedAccounts
      this.data = { autoSwitch: loaded.autoSwitch !== false, accounts: loaded.accounts ?? [], excludedLegacy: loaded.excludedLegacy ?? [] }
    } catch {
      this.data = { autoSwitch: true, accounts: [], excludedLegacy: [] }
    }
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp'
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 })
    renameSync(tmp, this.file)
  }

  get autoSwitch(): boolean { return this.data.autoSwitch }

  refreshed(): void { this.updatedAt = this.now() }

  setAutoSwitch(enabled: boolean): void {
    this.data.autoSwitch = enabled
    this.save()
  }

  accounts(provider?: AccountProvider): SubscriptionAccount[] {
    return this.data.accounts.filter((a) => !provider || a.provider === provider)
  }

  find(id: string): SubscriptionAccount | undefined {
    return this.data.accounts.find((a) => a.id === id)
  }

  add(provider: AccountProvider, id: string, info: AccountInfo): void {
    const row = { id, provider, enabled: true, ...info }
    if (id === legacyAccountId(provider)) this.data.accounts.unshift(row)
    else this.data.accounts.push(row)
    this.save()
  }

  legacyExcluded(provider: AccountProvider): boolean {
    return this.data.excludedLegacy.includes(provider)
  }

  allowLegacy(provider: AccountProvider): void {
    if (!this.legacyExcluded(provider)) return
    this.data.excludedLegacy = this.data.excludedLegacy.filter((id) => id !== provider)
    this.save()
  }

  remove(id: string): void {
    const row = this.find(id)
    if (!row) return
    if (this.active.has(id)) throw new Error('This account is working in a chat. Try again when it finishes.')
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id)
    if (id === legacyAccountId(row.provider)) this.data.excludedLegacy.push(row.provider)
    this.save()
  }

  update(id: string, update: Partial<AccountInfo> & { enabled?: boolean; outUntil?: number | null }): void {
    const row = this.find(id)
    if (!row || Object.entries(update).every(([key, value]) => JSON.stringify(row[key as keyof SubscriptionAccount]) === JSON.stringify(value))) return
    Object.assign(row, update)
    this.save()
  }

  move(id: string, before: string | null): void {
    const row = this.find(id)
    const target = before && this.find(before)
    if (!row || id === before || (before && (!target || target.provider !== row.provider))) return
    const list = this.data.accounts.filter((a) => a !== row)
    const last = list.findLastIndex((a) => a.provider === row.provider)
    list.splice(target ? list.indexOf(target) : last < 0 ? list.length : last + 1, 0, row)
    this.data.accounts = list
    this.save()
  }

  use(id: string): () => void {
    this.active.set(id, (this.active.get(id) ?? 0) + 1)
    return () => {
      const n = this.active.get(id) ?? 0
      if (n <= 1) this.active.delete(id)
      else this.active.set(id, n - 1)
    }
  }

  private waitFor(row: SubscriptionAccount, model?: string): number | null | undefined {
    if (row.outUntil === null) return null
    const windows = row.modelWeeks?.filter((w) => w.used >= 100 && model && model.replace(/[^a-z0-9]/gi, '').toLowerCase().includes(w.model.replace(/[^a-z0-9]/gi, '').toLowerCase())) ?? []
    if (windows.some((w) => !w.resetsAt)) return null
    const at = Math.max(row.outUntil ?? 0, ...windows.map((w) => w.resetsAt ?? 0))
    return at > this.now() ? at : undefined
  }

  ready(row: SubscriptionAccount, model?: string): boolean {
    return row.enabled && row.connected && this.waitFor(row, model) === undefined
  }

  eligible(provider: AccountProvider, model?: string): SubscriptionAccount[] {
    const rows = this.accounts(provider).filter((a) => a.enabled && a.connected)
    if (!model) return rows
    return rows.filter((a) => !a.models?.length || a.models.some((m) => m.id === model))
  }

  next(provider: AccountProvider, model?: string, except?: string): SubscriptionAccount | undefined {
    const rows = this.eligible(provider, model)
    return (this.autoSwitch ? rows : rows.slice(0, 1)).find((a) => a.id !== except && this.ready(a, model))
  }

  limited(id: string, explicit?: number, model?: string): void {
    const row = this.find(id)
    if (!row) return
    if (model) {
      const current = row.modelWeeks?.find((w) => w.model.toLowerCase() === model.toLowerCase())
      const resetsAt = explicit ?? current?.resetsAt
      const next = { model, used: 100, ...(resetsAt ? { resetsAt } : {}) }
      const others = row.modelWeeks?.filter((w) => w !== current) ?? []
      this.update(id, { modelWeeks: [...others, next] })
      return
    }
    const windows = [row.fiveHour, row.weekly].filter((w): w is UsageWindow => !!w && w.used >= 100 && (w.resetsAt ?? 0) > this.now())
    // An account that hit both windows must wait for both to clear.
    const reset = Math.max(explicit ?? 0, row.outUntil ?? 0, ...windows.map((w) => w.resetsAt ?? 0))
    this.update(id, { outUntil: reset > this.now() ? reset : null })
  }

  unavailable(provider: AccountProvider, model?: string): string {
    const rows = this.eligible(provider, model)
    const label = ACCOUNT_LABELS[provider]
    if (!rows.length) return `No signed-in ${label} account is enabled for this model. Open Settings > Subscriptions.`
    const resets = (this.autoSwitch ? rows : rows.slice(0, 1)).map((a) => this.waitFor(a, model) ?? 0).filter((at) => at > this.now())
    if (resets.length) return `${this.autoSwitch ? `All eligible ${label} plans are out.` : `The first ${label} plan is out.`} The next reset is ${resetTime(Math.min(...resets))}.`
    return `${this.autoSwitch ? `All eligible ${label} plans are out.` : `The first ${label} plan is out.`} The provider hasn’t given a reset time yet.`
  }

  view(): SubscriptionAccountsView {
    return {
      autoSwitch: this.autoSwitch,
      updatedAt: this.updatedAt,
      accounts: ACCOUNT_PROVIDERS.flatMap((provider) => this.accounts(provider)).map((a) => {
        const view = { ...a, inUse: this.active.has(a.id) }
        const now = this.now()
        if (typeof view.outUntil === 'number' && view.outUntil <= now) delete view.outUntil
        for (const key of ['fiveHour', 'weekly'] as const) {
          const reset = view[key]?.resetsAt
          if (reset && reset <= now) delete view[key]
        }
        if (view.modelWeeks) view.modelWeeks = view.modelWeeks.filter((w) => !w.resetsAt || w.resetsAt > now)
        return view
      })
    }
  }
}

export function newAccountId(): string { return randomUUID() }
