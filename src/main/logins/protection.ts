import type { AppInfo } from '../computer/safety'
import { visiblePages, samePage, type Page, type Reader } from './pages'

export type Entry = { id: string; value: string; kind: string }
type Scope = Pick<Page, 'web' | 'address'> & Pick<Reader, 'app' | 'helper'> & { fields: Map<string, Entry> }

function redact(text: string, value: string, kind: string) {
  const replacement = '[filled: ' + kind + ']'
  const escaped = JSON.stringify(value).slice(1, -1)
  if (escaped !== value) text = text.replaceAll(escaped, replacement)
  return text.replaceAll(value, replacement)
}

export class FillProtection {
  private passwords = new Set<string>()
  private scopes = new Set<Scope>()

  protected remember({ app, helper }: Reader, { web, address }: Page, entries: Entry[]) {
    const scope = { app, helper, web, address, fields: new Map(entries.map(e => [e.id, e])) }
    this.scopes.add(scope)
    for (const entry of entries) if (entry.kind === 'password') this.passwords.add(entry.value)
  }

  private matches(scope: Scope, app: AppInfo) {
    return scope.app.bundleId === app.bundleId && (!app.pid || app.pid === scope.app.pid)
  }

  // Refresh from a private read. A short model tree can omit the filled fields.
  // An unreadable or partial page is not evidence that the fields disappeared.
  async protectShot(app?: AppInfo | null) {
    const seen = new Map<number, Page[]>()
    for (const scope of this.scopes) {
      if (app && !this.matches(scope, app)) continue
      const pid = scope.app.pid!
      try {
        const current = seen.get(pid) ?? await visiblePages({ ...scope, signal: new AbortController().signal })
        seen.set(pid, current)
        if (scope.web && current.some(p => p.web === scope.web && !p.address)) continue
        const page = current.find(p => samePage(p, scope))
        if (page) {
          for (const id of scope.fields.keys()) {
            const field = page.fields.find(f => f.id === id)
            if (field ? field.secure || field.value : page.truncated) continue
            scope.fields.delete(id)
          }
          if (scope.fields.size) continue
        } else if (current.some(p => p.truncated)) continue
        this.scopes.delete(scope)
      } catch (e) {
        if (e instanceof Error && e.message === 'Process ' + pid + ' is not running. Use apps to find the app again.')
          this.scopes.delete(scope)
      }
    }
    return [...this.scopes].some(s => !app || this.matches(s, app))
  }

  mask(text: string, app?: AppInfo) {
    for (const password of this.passwords) text = redact(text, password, 'password')
    if (!app) return text
    for (const scope of this.scopes) {
      if (!this.matches(scope, app)) continue
      text = text.replace(/^( *)(e\d+) (textfield|textarea|password|datefield|combobox)\b[^\n]*/gm,
        (line, indent, id, role) => scope.fields.has(id)
          ? indent + id + ' ' + role + ' [filled: ' + scope.fields.get(id)!.kind + ']' : line)
      for (const { value, kind } of scope.fields.values()) if (kind !== 'password') text = redact(text, value, kind)
    }
    return text
  }
}
