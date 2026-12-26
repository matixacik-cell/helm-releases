/**
 * Helm's browser commands (../browser/commands.ts) in the user's own Chrome, through the bridge:
 * the same tool names and answers as the built-in browser, so every brain (Claude, Codex, Pi)
 * drives Chrome with no new prompting. Each chat works in its own tab ("Helm" group in Chrome);
 * a few commands exist only here (tabs, open_tab, switch_tab, run_js: `extra`).
 *
 * Electron-free; tested with a fake bridge (runner.test.ts) and in real headless Chrome
 * (scripts/e2e-chrome-control.mjs).
 */
import { BadCommandError, DEFAULT_WAIT_MS, MAX_WAIT_MS, type Command, type Target } from '../browser/commands'
import type { BrowserCommandRunner } from '../browser/control-server'
import { formatSnapshot, type PageSnapshot, type PageText } from '../browser/snapshot-format'
import { normalizeAddress } from '../browser/url'

export interface ChromeLink {
  readonly connected: boolean
  readonly isStopped: boolean
  request<T = unknown>(op: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<T>
}

interface Page {
  tabId: number
  url: string
  title: string
  loading?: boolean
}

interface AgentResult {
  ok: boolean
  error?: string
  [key: string]: unknown
}

export const NOT_CONNECTED =
  "Tinihero can't reach your Chrome: the Tinihero for Chrome extension is not connected. Ask the user to open Chrome (Settings > Browser in Tinihero shows how to add the extension)."

const SCREENSHOT_MAX_WIDTH = 1280

export class ChromeRunner implements BrowserCommandRunner {
  /** chat -> its tab in Chrome. */
  private readonly tabs = new Map<string, number>()
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(private readonly link: ChromeLink) {}

  async run(chatId: string | null, command: Command): Promise<unknown> {
    return this.queued(chatId ?? 'default', () => this.exec(chatId ?? 'default', command))
  }

  extra(chatId: string | null, name: string, args: unknown): Promise<unknown> | null {
    if (!['tabs', 'open_tab', 'switch_tab', 'run_js'].includes(name)) return null
    const chat = chatId ?? 'default'
    return this.queued(chat, () => this.extraOp(chat, name, (args && typeof args === 'object' ? args : {}) as Record<string, unknown>))
  }

  /** One command at a time per chat, in order (like the built-in browser's tab queue). */
  private queued<T>(chat: string, job: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(chat) ?? Promise.resolve()
    const next = prev.then(job, job)
    this.queues.set(chat, next.catch(() => undefined))
    return next
  }

  private async ask<T>(op: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    if (!this.link.connected) throw new BadCommandError(NOT_CONNECTED)
    try {
      return await this.link.request<T>(op, args, timeoutMs)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new BadCommandError(msg === 'NOT_CONNECTED' ? NOT_CONNECTED : msg)
    }
  }

  /** The chat's tab, still open (null when it has none yet or the user closed it). */
  private async tabOf(chat: string): Promise<number | null> {
    const id = this.tabs.get(chat)
    if (id === undefined) return null
    try {
      await this.ask<Page>('info', { tabId: id })
      return id
    } catch {
      this.tabs.delete(chat)
      return null
    }
  }

  private async needTab(chat: string): Promise<number> {
    const id = await this.tabOf(chat)
    if (id === null) throw new BadCommandError('No page is open in Chrome for this chat yet. Use navigate first (it opens a tab in the "Tinihero" group), or switch_tab to work in one of the user\'s tabs.')
    return id
  }

  private async agent<T extends AgentResult>(tabId: number, call: string, args: unknown[] = []): Promise<T> {
    const r = await this.ask<T | null>('agent', { tabId, call, args })
    if (!r) throw new BadCommandError('Chrome could not read this page (a browser page like chrome:// or the Web Store, which extensions may not touch).')
    return r
  }

  private async resolve(tabId: number, target: Target): Promise<{ ref: string; name: string; role: string }> {
    const r = await this.agent<AgentResult & { ref: string; name: string; role: string }>(tabId, 'resolve', [target])
    if (!r.ok) throw new BadCommandError(r.error ?? 'Element not found')
    return { ref: r.ref, name: r.name, role: r.role }
  }

  private async exec(chat: string, cmd: Command): Promise<unknown> {
    switch (cmd.name) {
      case 'status': {
        const id = await this.tabOf(chat)
        const page = id === null ? null : await this.ask<Page>('info', { tabId: id })
        return { chrome: true, connected: this.link.connected, stopped: this.link.isStopped, ...(page ? { url: page.url, title: page.title, loading: !!page.loading } : { url: '', title: '' }) }
      }
      case 'navigate': {
        let url: string
        try {
          url = normalizeAddress(cmd.url)
        } catch (err) {
          throw new BadCommandError((err as Error).message)
        }
        const id = await this.tabOf(chat)
        const page = id === null ? await this.ask<Page>('open', { url }) : await this.ask<Page>('navigate', { tabId: id, url })
        this.tabs.set(chat, page.tabId)
        return { url: page.url, title: page.title }
      }
      case 'back':
      case 'forward':
      case 'reload': {
        const page = await this.ask<Page>('history', { tabId: await this.needTab(chat), action: cmd.name })
        return { url: page.url, title: page.title }
      }
      case 'snapshot': {
        const snap = await this.agent<PageSnapshot & AgentResult>(await this.needTab(chat), 'snapshot')
        return { ...snap, formatted: formatSnapshot(snap) }
      }
      case 'page_text': {
        const { ok: _ok, ...text } = await this.agent<PageText & AgentResult>(await this.needTab(chat), 'pageText', [cmd.from ?? 0])
        return text
      }
      case 'click': {
        const tabId = await this.needTab(chat)
        const target = await this.resolve(tabId, cmd.target)
        const before = (await this.ask<Page>('info', { tabId })).url
        const pt = await this.agent<AgentResult & { disabled?: boolean }>(tabId, 'point', [target.ref])
        if (!pt.ok) throw new BadCommandError(pt.error ?? 'Could not find that element')
        if (pt.disabled) throw new BadCommandError(`"${target.name}" is disabled right now, so a click does nothing. Take a snapshot to see what the page needs first.`)
        const r = await this.agent(tabId, 'domClick', [target.ref])
        if (!r.ok) throw new BadCommandError(r.error ?? 'Click failed')
        const page = await this.settled(tabId)
        return { clicked: { ref: target.ref, role: target.role, name: target.name }, url: page.url, title: page.title, navigated: page.url !== before }
      }
      case 'type': {
        const tabId = await this.needTab(chat)
        const target = await this.resolve(tabId, cmd.target)
        const before = (await this.ask<Page>('info', { tabId })).url
        const r = await this.ask<AgentResult>('insert', { tabId, ref: target.ref, text: cmd.text })
        if (!r?.ok) throw new BadCommandError(r?.error ?? 'Could not type into that field')
        // A password, card number or one-time code is never read back (page-agent secretElement).
        const value = r.done ? r.value : await this.ask<string | null>('agent', { tabId, call: 'readValue', args: [target.ref] }).catch(() => null)
        if (cmd.submit) await this.ask('key', { tabId, key: 'Enter' })
        const page = await this.settled(tabId)
        return {
          typed: { ref: target.ref, name: target.name },
          value: (r.done || target.role === 'textbox' || target.role === 'searchbox') && typeof value === 'string' ? value : undefined,
          submitted: cmd.submit,
          url: page.url,
          title: page.title,
          navigated: page.url !== before
        }
      }
      case 'press': {
        const tabId = await this.needTab(chat)
        const before = (await this.ask<Page>('info', { tabId })).url
        await this.ask('key', { tabId, key: cmd.key })
        const page = await this.settled(tabId)
        return { pressed: cmd.key, url: page.url, title: page.title, navigated: page.url !== before }
      }
      case 'scroll': {
        const tabId = await this.needTab(chat)
        const ref = cmd.target ? (await this.resolve(tabId, cmd.target)).ref : null
        const r = await this.agent(tabId, 'scroll', [cmd.direction ?? null, cmd.amount ?? 0, ref])
        if (!r.ok) throw new BadCommandError(r.error ?? 'Scroll failed')
        const { ok: _ok, ...rest } = r
        return cmd.screenshot ? { ...rest, ...(await this.ask<Record<string, unknown>>('shot', { tabId, maxWidth: SCREENSHOT_MAX_WIDTH })) } : rest
      }
      case 'screenshot': {
        if (cmd.phone) throw new BadCommandError('A phone-size screenshot is only in Tinihero\'s built-in browser. Take a normal screenshot of the Chrome tab.')
        return this.ask('shot', { tabId: await this.needTab(chat), maxWidth: SCREENSHOT_MAX_WIDTH })
      }
      case 'console':
        return this.ask('console', { tabId: await this.needTab(chat), limit: cmd.limit ?? 50 })
      case 'network_errors':
        return { entries: [], note: 'Failed network requests are not read in Chrome yet: use console, or run_js with performance.getEntriesByType("resource").' }
      case 'wait_for': {
        const tabId = await this.needTab(chat)
        const timeout = Math.min(cmd.timeoutMs || DEFAULT_WAIT_MS, MAX_WAIT_MS)
        const started = Date.now()
        for (;;) {
          const r = cmd.selector
            ? await this.ask<{ ok: boolean; value?: string }>('eval', { tabId, code: `!!document.querySelector(${JSON.stringify(cmd.selector)})` }).then((x) => ({ found: x?.value === 'true' }))
            : await this.agent<AgentResult & { found?: boolean }>(tabId, 'find', [cmd.text ?? ''])
          if (r.found) return { found: true, waitedMs: Date.now() - started }
          if (Date.now() - started > timeout) throw new BadCommandError(`"${cmd.text ?? cmd.selector}" did not show up within ${timeout} ms.`)
          await new Promise((r) => setTimeout(r, 250))
        }
      }
    }
  }

  private async extraOp(chat: string, name: string, a: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case 'tabs': {
        const mine = this.tabs.get(chat)
        const all = await this.ask<(Page & { active: boolean; helm: boolean })[]>('tabs')
        return { tabs: all.map((t) => ({ id: t.tabId, title: t.title, url: t.url, active: t.active, helm: t.helm, ...(t.tabId === mine ? { thisChat: true } : {}) })) }
      }
      case 'open_tab': {
        const url = (() => {
          try {
            return normalizeAddress(String(a.url ?? ''))
          } catch (err) {
            throw new BadCommandError((err as Error).message)
          }
        })()
        const page = await this.ask<Page>('open', { url })
        this.tabs.set(chat, page.tabId)
        return { id: page.tabId, url: page.url, title: page.title }
      }
      case 'switch_tab': {
        const id = Number(a.id)
        if (!Number.isInteger(id)) throw new BadCommandError('switch_tab needs a tab id from tabs.')
        const page = await this.ask<Page>('attach', { tabId: id })
        this.tabs.set(chat, id)
        return { id, url: page.url, title: page.title }
      }
      case 'run_js': {
        const code = String(a.code ?? '')
        if (!code.trim()) throw new BadCommandError('run_js needs code.')
        const r = await this.ask<{ ok: boolean; value?: string; error?: string }>('eval', { tabId: await this.needTab(chat), code })
        if (!r?.ok) throw new BadCommandError(r?.error ?? 'The script failed.')
        return { value: r.value }
      }
    }
    return null
  }

  /** After a click or key: a moment for the page to react, then wait out a load it started. */
  private async settled(tabId: number): Promise<Page> {
    await new Promise((r) => setTimeout(r, 150))
    const started = Date.now()
    for (;;) {
      const page = await this.ask<Page>('info', { tabId })
      if (!page.loading || Date.now() - started > 15_000) return page
      await new Promise((r) => setTimeout(r, 100))
    }
  }

  /** Helm's Stop: every chat starts over in a new tab next time. */
  forget(): void {
    this.tabs.clear()
  }
}
