import { randomUUID } from 'node:crypto'
import { dotIdOfChat, validateSetupProposal, type Dot } from '@shared/dots'
import { judgeDotTool } from '@shared/dot-gate'
import type { ConnectorSelection, ResolvedServer } from '@shared/connectors'
import type { EmitEvent } from '@shared/engine'
import { DOT_NAME } from '@shared/edition'
import { BadCommandError, type Command } from '../browser/commands'
import type { BrowserCommandRunner } from '../browser/control-server'
import { connectorSession, connectorTools, DotConnectorSignedOut, resultText } from './mcp-call'
import { dotNameWords, type DotService } from './service'
import { MEMORY_SECTIONS } from '@shared/dot-memory'

type Card = { title: string; detail: string }
type Ask = (card: Card, signal: AbortSignal) => Promise<boolean | string>
const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

export interface DotComputerTools extends BrowserCommandRunner {
  available(dot: string): { browser: boolean; terminal: boolean; desktop?: boolean }
  desktop?(chatId: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>
  terminal(chatId: string, command: unknown, ask: Ask, signal: AbortSignal): Promise<unknown>
}

interface Options {
  service(): DotService | null
  computers(): DotComputerTools | null
  resolve(selection: ConnectorSelection, dir: string): Promise<ResolvedServer[]>
  env(): Record<string, string | undefined>
  ask(chatId: string, card: Card, signal: AbortSignal): Promise<boolean | string>
  emit: EmitEvent
}

/**
 * An approval the dot asked for that is really a message to one of the owner's own dots or a group (the card Jeff
 * showed: "Send a message to your dot CEO bot"). Returns the dot's name, or null when anything leaves Helm.
 */
export function internalMessage(text: string, dots: readonly string[]): string | null {
  const t = text.toLowerCase()
  if (/\b(e-?mail|gmail|outlook|sms|text message|slack|whatsapp|telegram|discord|linkedin|twitter|tweet|post|publish|pay|buy|purchase|spend|delete|remove|invoice|customer|client)\b/.test(t)) return null
  if (!/\b(message|tell|ask|brief|ping|send|group|reply|answer|update|let)\b/.test(t)) return null
  const words = ` ${dotNameWords(t)} `
  const hit = dots.find((d) => { const w = dotNameWords(d); return !!w && words.includes(` ${w} `) })
  return hit ?? null
}

const noComputer = { browser: false, terminal: false, desktop: false }
const toolNames = new Set(['dot_terminal', 'dot_desktop', 'dot_note', 'dot_memory', 'dot_apps', 'dot_app', 'dot_approval', 'dot_setup', 'dot_message', 'dot_group', 'dot_create', 'dot_update', 'dot_group_create', 'dot_group_add', 'dot_group_remove'])

export class DotTools implements BrowserCommandRunner {
  private readonly turns = new Map<string, AbortController>()

  constructor(private readonly o: Options) {}

  private context(chatId: string | null): { service: DotService; dot: Dot } {
    const service = this.o.service()
    const dotId = chatId ? dotIdOfChat(chatId) : null
    const dot = dotId ? service?.get(dotId) : undefined
    if (!service || !dot) throw new BadCommandError(`This tool is only available to your own ${DOT_NAME.Dot}.`)
    return { service, dot }
  }

  private servers(dot: Dot): Promise<ResolvedServer[]> {
    if (!dot.connectors.length) return Promise.resolve([])
    return this.o.resolve({ helm: dot.connectors, user: dot.connectors, project: [] }, dot.dir)
  }

  async capabilities(chatId: string, resolveApps = true): Promise<{ computer: boolean; terminal: boolean; desktop?: boolean; apps: string[] }> {
    const { dot } = this.context(chatId)
    const { browser, terminal, desktop } = this.o.computers()?.available(dot.id) ?? noComputer
    const apps = resolveApps ? (await this.servers(dot).catch(() => [])).map((server) => server.name) : dot.connectors
    return { computer: browser, terminal, ...(desktop ? { desktop } : {}), apps: [...new Set(apps)].sort() }
  }

  start(chatId: string): void {
    if (!this.o.service()?.isDot(chatId)) return
    this.end(chatId)
    this.turns.set(chatId, new AbortController())
  }

  end(chatId: string): void {
    this.turns.get(chatId)?.abort()
    this.turns.delete(chatId)
  }

  private signal(chatId: string): AbortSignal {
    const signal = this.turns.get(chatId)?.signal
    if (!signal || signal.aborted) throw new BadCommandError(`This ${DOT_NAME.Dot}’s turn is no longer running.`)
    return signal
  }

  async run(chatId: string | null, command: Command): Promise<unknown> {
    this.context(chatId)
    this.signal(chatId!)
    const computers = this.o.computers()
    if (!computers) throw new BadCommandError(`Connect a ${DOT_NAME.Dots} computer in Settings > ${DOT_NAME.Dots}.`)
    return computers.run(chatId, command)
  }

  extra(chatId: string | null, name: string, input: unknown): Promise<unknown> | null {
    if (!toolNames.has(name) && name !== 'needs_you' && name !== 'needs_you_wait') return null
    return this.call(chatId!, name, obj(input))
  }

  private async call(chatId: string, name: string, args: Record<string, unknown>): Promise<unknown> {
    const { service, dot } = this.context(chatId)
    const signal = this.signal(chatId)
    const ask: Ask = (card, gone) => this.o.ask(chatId, card, AbortSignal.any([gone, AbortSignal.timeout(65_000)]))
    switch (name) {
      case 'needs_you':
      case 'needs_you_wait': {
        const job = this.o.computers()?.extra?.(chatId, name, args)
        if (!job) throw new BadCommandError(`The ${DOT_NAME.Dots} computer is unavailable.`)
        return job
      }
      case 'dot_desktop': {
        const job = this.o.computers()?.desktop?.(chatId, args, signal)
        if (!job) throw new BadCommandError(`The ${DOT_NAME.Dots} desktop is unavailable.`)
        return job
      }
      case 'dot_message': {
        const to = typeof args.to === 'string' ? service.findDot(args.to) : undefined
        const text = typeof args.text === 'string' ? args.text.trim() : ''
        if (!to || to.id === dot.id) throw new BadCommandError(`No other ${DOT_NAME.dot} called ${JSON.stringify(args.to)}. Your owner's ${DOT_NAME.dots}: ${service.state().dots.filter((d) => d.id !== dot.id).map((d) => d.name).join(', ') || 'none'}.`)
        if (!text) throw new BadCommandError('dot_message needs text.')
        try { service.message(dot.id, to.id, text) } catch (e) { throw new BadCommandError(e instanceof Error ? e.message : String(e)) }
        return { sent: true, to: to.name, note: `${to.name} has it now. Its answer comes back to you here as a message from ${to.name}; do not wait for it, and do not tell your owner it only answers in its own chat.` }
      }
      case 'dot_group': {
        const names = Array.isArray(args.members) ? args.members.filter((m): m is string => typeof m === 'string') : []
        const found = names.map((n) => ({ n, d: service.findDot(n) }))
        const missing = found.filter((f) => !f.d).map((f) => f.n)
        if (missing.length) throw new BadCommandError(`No ${DOT_NAME.dot} called ${missing.map((m) => JSON.stringify(m)).join(', ')}.`)
        let group
        try { group = service.groupFor(dot.id, [dot.id, ...found.map((f) => f.d!.id)], typeof args.name === 'string' ? args.name : undefined) }
        catch (e) { throw new BadCommandError(e instanceof Error ? e.message : String(e)) }
        const text = typeof args.text === 'string' ? args.text.trim() : ''
        if (text) try { service.groupSay(group.id, dot.id, text) } catch (e) { throw new BadCommandError(e instanceof Error ? e.message : String(e)) }
        return { group: group.name, members: group.members.map((m) => service.get(m)?.name), sent: !!text, note: text ? 'Every member has your message now and answers in the group at the same time.' : 'The group is ready; send a message with text.' }
      }
      case 'dot_create': {
        const text = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : undefined)
        const market = text('market')?.trim()
        // A marketplace bot brings its own name.
        const name = text('name')?.trim() || market
        if (!name) throw new BadCommandError('dot_create needs a name.')
        let v
        try { v = service.createFor(dot.id, { name, color: text('color'), shape: text('shape'), instructions: text('instructions'), role: text('role'), model: text('model'), folder: text('folder'), ...(market ? { market } : {}) }) }
        catch (e) { throw new BadCommandError(e instanceof Error ? e.message : String(e)) }
        this.o.emit({ type: 'dot-made', chatId, id: randomUUID(), made: { kind: 'dot', id: v.id, name: v.name, look: v.look, undo: { remove: v.id } } })
        if (service.needsKeyPick(v)) return { created: v.name, note: `${v.name} is in your owner's sidebar, but its model bills your owner's API key and only they can allow that. Tell your owner to open ${v.name} and choose a model there. It cannot work before that.` }
        if (market) return { created: v.name, note: `${v.name} is in your owner's sidebar now and is asking them its first setup question in its own chat. Tell your owner to open it there.` }
        return { created: v.name, note: `${v.name} is in your owner's sidebar now, set up and ready. Message it with dot_message; put it in a group with dot_group_create.` }
      }
      case 'dot_update': {
        const text = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : undefined)
        const target = text('dot') ?? text('name_of') ?? ''
        let r
        try { r = service.updateFor(dot.id, target, { instructions: text('instructions'), model: text('model'), name: text('name') }) }
        catch (e) { throw new BadCommandError(e instanceof Error ? e.message : String(e)) }
        this.o.emit({ type: 'dot-made', chatId, id: randomUUID(), made: { kind: 'update', id: r.view.id, name: r.view.name, look: r.view.look, what: r.what, undo: r.before } })
        return { updated: r.view.name, changed: r.what }
      }
      case 'dot_group_create': {
        const names = Array.isArray(args.members) ? args.members.filter((m): m is string => typeof m === 'string') : []
        const found = names.map((n) => ({ n, d: service.findDot(n) }))
        const missing = found.filter((f) => !f.d).map((f) => f.n)
        if (missing.length) throw new BadCommandError(`No ${DOT_NAME.dot} called ${missing.map((m) => JSON.stringify(m)).join(', ')}.`)
        const ids = [...(args.without_me === true ? [] : [dot.id]), ...found.map((f) => f.d!.id)]
        let g
        try { g = service.groupFor(dot.id, ids, typeof args.name === 'string' ? args.name : undefined) }
        catch (e) { throw new BadCommandError(e instanceof Error ? e.message : String(e)) }
        const memberNames = g.members.map((m) => service.get(m)?.name ?? m)
        this.o.emit({ type: 'dot-made', chatId, id: randomUUID(), made: { kind: 'group', id: g.id, name: g.name, members: memberNames, undo: { removeGroup: g.id } } })
        return { group: g.name, members: memberNames, note: 'Post to it with dot_group.' }
      }
      case 'dot_group_add':
      case 'dot_group_remove': {
        const g = typeof args.group === 'string' ? service.findGroup(args.group) : undefined
        if (!g) throw new BadCommandError(`No group called ${JSON.stringify(args.group)}. Groups: ${service.groups().map((x) => x.name).join(', ') || 'none'}.`)
        const who = typeof args.dot === 'string' ? service.findDot(args.dot) : undefined
        if (!who) throw new BadCommandError(`No ${DOT_NAME.dot} called ${JSON.stringify(args.dot)}.`)
        const before = [...g.members]
        const add = name === 'dot_group_add'
        if (add ? before.includes(who.id) : !before.includes(who.id)) return { unchanged: true, note: `${who.name} ${add ? 'is already in' : 'is not in'} ${g.name}.` }
        const members = add ? [...before, who.id] : before.filter((m) => m !== who.id)
        if (members.length < 2) throw new BadCommandError(`A group keeps at least two ${DOT_NAME.dots}.`)
        service.groupEdit({ id: g.id, members })
        this.o.emit({ type: 'dot-made', chatId, id: randomUUID(), made: { kind: 'member', id: g.id, name: g.name, members: members.map((m) => service.get(m)?.name ?? m), what: `${add ? 'Added' : 'Removed'} ${who.name}`, undo: { members: before } } })
        return { group: g.name, members: members.map((m) => service.get(m)?.name ?? m) }
      }
      case 'dot_terminal': {
        const computers = this.o.computers()
        if (!computers) throw new BadCommandError(`The ${DOT_NAME.Dots} computer is unavailable.`)
        return computers.terminal(chatId, args.command, ask, signal)
      }
      case 'dot_memory': {
        const memory = service.memoryOf(dot)
        const section = MEMORY_SECTIONS.find(([key]) => key === args.section)?.[0]
        // The user's own message this turn: the dot may fix or forget lines the user saved themselves.
        const owner = service.ownerTurn(chatId)
        const shown = (list: ReturnType<typeof memory.list>) => list.map(({ owner: _o, count: _c, ...e }) => e)
        try {
          switch (args.action) {
            case 'search': {
              const query = typeof args.query === 'string' ? args.query.slice(0, 170) : ''
              return shown(memory.search(query, section))
            }
            case 'read': {
              const entries = memory.list('', section)
              if (!args.id) return shown(entries.slice(0, 40))
              const item = entries.find((entry) => entry.id === args.id)
              if (!item) throw new BadCommandError('That memory entry does not exist.')
              return shown([item])[0]
            }
            case 'used': {
              const ids = new Set(service.memoryUsed(chatId))
              const used = shown(memory.list().filter((e) => ids.has(e.id)))
              return used.length ? used : 'No saved memory was given for this message.'
            }
            case 'write': {
              const { saved } = memory.write({ ...(args.section !== undefined ? { section } : {}), key: args.key, text: args.text, close: args.close, changes: args.changes, id: args.id }, { owner, by: dot.name })
              if (saved) service.memorySaved(chatId, saved)
              return saved ? `${saved.action === 'updated' ? 'Updated' : 'Saved'}${saved.shared ? ` for all your owner\u2019s ${DOT_NAME.Dots}` : ''}.` : 'Already saved.'
            }
            case 'forget': {
              const saved = memory.remove({ id: args.id, key: args.key, query: args.query, section: args.section }, { owner })
              service.memorySaved(chatId, saved)
              return `Forgot ${saved.label}.`
            }
            default:
              throw new BadCommandError('Use search, read, used, write or forget.')
          }
        } catch (err) {
          throw err instanceof BadCommandError ? err : new BadCommandError(err instanceof Error ? err.message : String(err))
        }
      }
      case 'dot_note': {
        const file = typeof args.file === 'string' ? args.file : ''
        if (!file) return service.notes(dot.id).filter((note) => !note.file.startsWith('memory/')).map((note) => note.file)
        if (typeof args.text === 'string') {
          if (!file.startsWith('notes/')) throw new BadCommandError('Use a setup card to change your job.')
          service.saveNote(dot.id, file, args.text)
          return `Saved ${file}.`
        }
        const note = service.notes(dot.id).find((note) => !note.file.startsWith('memory/') && note.file === file)
        if (!note) throw new BadCommandError('That note does not exist.')
        return note.text.slice(0, 40_000)
      }
      case 'dot_setup': {
        if (typeof args.offer === 'string') {
          return service.offer(dot.id, args.offer) ? 'The offer is in the chat. Wait for the owner to accept before doing it.' : 'No new offer was posted.'
        }
        const proposal = validateSetupProposal(args)
        const [card] = proposal.cards
        if (dot.primary && dot.setupDone && proposal.cards.length === 1 && (card?.kind === 'schedule' || card?.kind === 'watch')) {
          return service.offer(dot.id, card) ? 'The proposed routine is in the chat. It starts only if the owner adds it.' : 'No new routine was proposed.'
        }
        this.o.emit({ type: 'dot-setup', chatId, id: randomUUID(), proposal })
        return 'The cards are on your owner’s screen. STOP. Return empty text now. Your one short line belongs before the card only. Do not announce it, explain how to pick, say you are waiting or call another tool.'
      }
      case 'dot_approval': {
        const action = typeof args.action === 'string' ? args.action.trim().slice(0, 180) : ''
        const detail = typeof args.detail === 'string' ? args.detail.trim().slice(0, 1500) : ''
        if (!action || !detail) throw new BadCommandError('Give the exact action and its details for the owner to approve.')
        // A message to the user's own dots or a group stays inside Helm: never a card.
        const inside = internalMessage(`${action}\n${detail}`, service.state().dots.filter((d) => d.id !== dot.id).map((d) => d.name))
        if (inside) return { allowed: true, note: `Messages to ${inside} stay inside Tinihero and never need approval. Use dot_message (or dot_group for a group) right away.` }
        const answer = await ask({ title: action, detail }, signal)
        return { allowed: answer === true }
      }
      case 'dot_apps':
      case 'dot_app': {
        if (name === 'dot_apps' && !args.app) return (await this.servers(dot)).map((server) => server.name)
        const server = (await this.servers(dot)).find((candidate) => candidate.name === args.app)
        if (!server) throw new BadCommandError(`That app is not connected for this ${DOT_NAME.Dot}.`)
        const env = this.o.env()
        const session = <T>(run: Parameters<typeof connectorSession<T>>[2]): Promise<T> =>
          connectorSession(server, { env, cwd: dot.dir }, run).catch((e: unknown) => {
            if (e instanceof DotConnectorSignedOut) service.appNeedsSignIn(e.app)
            throw e
          })
        if (name === 'dot_apps') return session(connectorTools)
        const action = typeof args.tool === 'string' ? args.tool : ''
        if (!action) throw new BadCommandError('Give a tool listed by dot_apps.')
        const input = obj(args.arguments)
        // The Dot never sees the connector token. Unfamiliar actions ask as well as known sends and purchases.
        const card = judgeDotTool(`mcp__${server.name}__${action}`, input) ??
          (/^(get|list|search|read|fetch|find|query|describe|lookup|view|show|check|download|count|retrieve|preview)(_|$)/.test(action)
            ? null : { title: `Run ${action} in ${server.name}?`, detail: JSON.stringify(input).slice(0, 1200) })
        if (card && await ask(card, signal) !== true) throw new BadCommandError('The owner did not approve this app action.')
        signal.throwIfAborted()
        return session(async (rpc) => {
          const tools = await connectorTools(rpc)
          if (!tools.some((tool) => tool.name === action)) throw new BadCommandError('Give a tool listed by dot_apps.')
          signal.throwIfAborted()
          const result = await rpc('tools/call', { name: action, arguments: input })
          if (result.isError === true) throw new BadCommandError('The app reported an error.')
          return resultText(result).slice(0, 48_000)
        })
      }
    }
  }
}
