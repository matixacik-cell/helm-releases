/**
 * Dots, wired into Electron: IPC (`helm:dots:*`) and the real watcher tools (an HTTP GET for
 * sites, the user's own `gh` for GitHub, the dot's mail connector for email). See service.ts.
 */
import type { IpcMain } from 'electron'
import { DOTS_IPC } from '@shared/dots'
import type { DotsCall } from '@shared/dots-link'
import type { ConnectorSelection, ResolvedServer } from '@shared/connectors'
import type { EmitEvent } from '@shared/engine'
import { runGh } from '../together/github-publish'
import { callConnectorTool } from './mcp-call'
import { DotService, matchConnector, type DotAutomations } from './service'
import { DOT_NAME } from '@shared/edition'

export { DotService } from './service'

export interface StartDotsOptions {
  ipcMain: IpcMain
  dataDir: string
  root(): string
  push(channel: string, payload: unknown): void
  automations(): DotAutomations | null
  connectorNames(): Promise<string[]>
  resolve(sel: ConnectorSelection, dir: string): Promise<ResolvedServer[]>
  /** The clean environment connectors run with. */
  env(): Record<string, string | undefined>
  home: string
  log?(line: string): void
  envVars?: Record<string, string | undefined>
  /** While the user's dots run on the dots computer: a call goes there (remote.ts; null = here). */
  route?(method: DotsCall, args: unknown[]): Promise<unknown> | null
  /** The window's hello, when something else answers it (remote.ts). */
  hello?(): void
  /** Each dot has its own computer (the dot runner). */
  computer?: boolean
  owner?: () => string
  reconnect?(app: string, dot: string): Promise<void>
  /** A chat event from the dots (the "Saved to memory" line). */
  emit?: EmitEvent
  /** This Pi model is billed to one of the owner's API keys. */
  billsKey?(model: string): boolean
}

/** The search tool of a mail connector (Gmail's own, or any with a search/list of messages). */
export function pickSearchTool(tools: { name: string }[], readOnly?: true): string | null {
  const names = tools.map((t) => t.name)
  const order = [
    /^search_threads$/, /^search_(emails|messages|mail)$/,
    ...(readOnly ? [/^(list|search)_?(threads|messages|emails)$/] : [/^(list|search)_?(threads|messages|emails)/, /search/])
  ]
  for (const re of order) {
    const hit = names.find((n) => re.test(n))
    if (hit) return hit
  }
  return null
}

/** The service and its real watcher tools, started (the dot runner uses this with no window: src/runner). */
export function createDots(o: Omit<StartDotsOptions, 'ipcMain'>): DotService {
  const env = o.envVars ?? process.env
  const poll = Number(env.HELM_DOTS_POLL_MS)
  const service = new DotService({
    dataDir: o.dataDir,
    root: o.root,
    push: o.push,
    automations: o.automations,
    connectorNames: o.connectorNames,
    ...(Number.isFinite(poll) && poll > 0 ? { pollMs: poll } : {}),
    ...(o.log ? { log: o.log } : {}),
    ...(o.computer ? { computer: true } : {}),
    ...(o.owner ? { owner: o.owner } : {}),
    ...(o.reconnect ? { reconnect: o.reconnect } : {}),
    ...(o.emit ? { emit: o.emit } : {}),
    ...(o.billsKey ? { billsKey: o.billsKey } : {}),
    watch: {
      get: async (url, timeoutMs) => {
        const ctl = new AbortController()
        const t = setTimeout(() => ctl.abort(), timeoutMs)
        try {
          const res = await fetch(url, { method: 'GET', redirect: 'follow', signal: ctl.signal, headers: { 'user-agent': 'Tinihero site check' } })
          void res.body?.cancel().catch(() => undefined)
          return res.status
        } catch {
          return null
        } finally {
          clearTimeout(t)
        }
      },
      gh: async (args) => {
        const r = await runGh(o.home, args)
        if (r.ok) return r.stdout
        if (r.stderr.includes('HELM_GH_MISSING')) throw new Error('GitHub’s gh tool is not on this computer.')
        if (/auth login|not logged/i.test(r.stderr)) throw new Error('gh is signed out: run gh auth login.')
        if (/HTTP 404|Not Found/i.test(r.stderr)) throw new Error('GitHub cannot find that repo (or this account cannot see it).')
        throw new Error('GitHub could not be reached.')
      },
      searchMail: async (connectors, query, readOnly) => {
        const names = await o.connectorNames().catch(() => [] as string[])
        const mine = connectors.filter((c) => names.includes(c))
        const mail = matchConnector('gmail', mine) ?? matchConnector('email', mine)
        if (!mail) throw new Error(`This ${DOT_NAME.dot} has no mail connector: add Gmail to it.`)
        const [server] = await o.resolve({ helm: [mail], user: [mail], project: [] }, o.home)
        if (!server) throw new Error('Its mail connector is signed out or missing (Extensions > Connectors).')
        const r = await callConnectorTool(
          server,
          (tools) => {
            const name = pickSearchTool(tools, readOnly)
            return name ? { name, args: { query, q: query, maxResults: 20 } } : null
          },
          { env: o.env(), cwd: o.home }
        )
        if (r.isError) throw new Error('The mail search answered with an error.')
        return r.text
      }
    }
  })
  service.start()
  return service
}

export function startDots(o: StartDotsOptions): DotService {
  const service = createDots(o)
  const I = DOTS_IPC
  const via = <T>(method: DotsCall, args: unknown[], here: () => T): T | Promise<unknown> => o.route?.(method, args) ?? here()
  o.ipcMain.handle(I.list, () => via('list', [], () => service.state()))
  o.ipcMain.handle(I.create, (_e, input: unknown) => via('create', [input], () => service.create(input)))
  o.ipcMain.handle(I.update, (_e, input: unknown) => via('update', [input], () => service.update(input)))
  o.ipcMain.handle(I.remove, (_e, id: unknown) => via('remove', [String(id)], () => service.remove(String(id))))
  o.ipcMain.handle(I.apply, (_e, input: unknown) => via('apply', [input], () => service.apply(input)))
  o.ipcMain.handle(I.setWatch, (_e, r: { dotId: string; watchId: string; change: { enabled?: unknown; every?: unknown } }) =>
    via('setWatch', [String(r?.dotId), String(r?.watchId), r?.change ?? {}], () => service.setWatch(String(r?.dotId), String(r?.watchId), r?.change ?? {}))
  )
  o.ipcMain.handle(I.removeWatch, (_e, r: { dotId: string; watchId: string }) => via('removeWatch', [String(r?.dotId), String(r?.watchId)], () => service.removeWatch(String(r?.dotId), String(r?.watchId))))
  o.ipcMain.handle(I.notes, (_e, dotId: unknown) => via('notes', [String(dotId)], () => service.notes(String(dotId))))
  o.ipcMain.handle(I.saveNote, (_e, r: { dotId: string; file: string; text: string }) =>
    via('saveNote', [String(r?.dotId), String(r?.file), String(r?.text ?? '')], () => service.saveNote(String(r?.dotId), String(r?.file), String(r?.text ?? '')))
  )
  // Groups: where the dots run (this Mac or the dots computer), every member at once.
  o.ipcMain.handle(I.groupSay, (_e, r: { groupId: string; text: string }) =>
    via('groupSay', [String(r?.groupId), String(r?.text ?? '').slice(0, 8000)], () => service.groupSay(String(r?.groupId), 'you', String(r?.text ?? '').slice(0, 8000))))
  o.ipcMain.handle(I.groupAction, (_e, r: { groupId: string; action: unknown }) =>
    via('groupAction', [String(r?.groupId), r?.action], () => service.groupAction(String(r?.groupId), r?.action)))
  o.ipcMain.handle(I.groupEdit, (_e, input: unknown) => via('groupEdit', [input], () => service.groupEdit(input)))
  o.ipcMain.on(I.hello, () => (o.hello ? o.hello() : service.hello()))
  return service
}
