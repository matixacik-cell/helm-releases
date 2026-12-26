/**
 * One Helm chat on an ACP subscription (Google AI via Antigravity CLI, GitHub Copilot via
 * Copilot CLI, Kimi via Kimi Code CLI): one ACP child per chat (`agy acp`, `copilot --acp`,
 * `kimi acp`), one ACP session in it.
 *
 * Access: the program asks before risky steps (`session/request_permission`). Bypass permissions =
 * Helm answers Allow itself; Ask for approval = Helm's card; Plan mode = the program's "plan"
 * mode when available, and every permission is answered No. Never fall back after enabling automatic edits.
 * The program's own mode is set to match when it lists one (Antigravity: "accept-edits" /
 * "default" / "plan"), so it does not stop for things Helm would allow anyway.
 *
 * The model: `session/set_model` (Copilot), or the session's `model` config option
 * (`session/set_config_option`, Antigravity's model picker); Helm's effort goes to its
 * "Thinking level" option, its mode to its "Mode" option.
 *
 * Computer use: the session gets Helm's helm-computer MCP server (session/new and session/load).
 * ComputerService asks the user itself (Settings, Ask for approval, the safety rules), so the
 * program's own permission for that one tool is answered Allow, except in plan mode.
 */
import { accountContext, type SubscriptionAttempt } from '../../subscriptions/account-chat'
import { googleLimit, object, quotaTime } from '../../subscriptions/account-usage'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { ChatBusyError, REPLY_GUIDE, type EmitEvent, type EngineChat, type StartChatOptions, type TurnEndReason, type UserMessage } from '@shared/engine'
import { effortName } from '@shared/models'
import { effortLine, effortNote, type ToldEffort } from '@shared/served-model'
import { planOf } from '@shared/providers'
import { STARTER_NOTE } from '@shared/starter-note'
import { subscriptionInfo } from '@shared/subscriptions'
import { toolGuideNote } from '@shared/tool-guide'
import { acpComputerServers } from '../../computer/engine-glue'
import { ACP_DEFS, acpConfigOption, acpEffortChoice, acpModelOption, openAcp, type AcpDef, type AcpProgram } from '../../subscriptions/acp'
import { googleProblem } from '../../subscriptions/google-errors'
import type { RpcChild } from '../../subscriptions/jsonrpc'
import { ACP_LIMIT, AcpMapper, acpKind, acpPlainError, acpTitle, isHelmComputerTool } from './acp-mapper'
import { ProgramMissingError, whenProgramThere } from '../program-wait'

export interface AcpLaunch {
  def: AcpDef
  program: AcpProgram
  env: Record<string, string>
  nodeRunner: string
}

const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }

export const ACP_PLAN_PREFIX =
  'Plan mode: do not change any file and do not run commands that change anything. Read what you need, then answer with a short step-by-step plan in markdown. The user approves it before any work starts.\n\n'

type Option = { optionId?: string; kind?: string }

/** Kimi's own ids: leaving its plan mode (its "Revise" would only make it plan again), and passing on a question. */
const PLAN_EXIT = 'plan_reject_and_exit'
const isQuestionSkip = (o: Option) => /^q\d+_skip$/.test(o.optionId ?? '')

/** The plan inside Kimi's review request: its text, without the line about where it saved the file. */
function planText(content: unknown): string | undefined {
  const parts = (Array.isArray(content) ? content : []).map((c) => object(object(c).content).text).filter((t): t is string => typeof t === 'string')
  return parts.join('\n\n').replace(/^Plan saved to: .*\n+/, '').trim() || undefined
}

export class AcpChat implements EngineChat {
  readonly chatId: string
  private rpc: RpcChild | undefined
  private starting: Promise<void> | undefined
  private session: string | undefined
  private readonly mapper: AcpMapper
  private turn: { done: (r: TurnEndReason) => void; plan: boolean } | undefined
  private pending = new Map<string, { resolve: (allow: boolean) => void }>()
  private modes: string[] = []
  private automatic = false
  /** The session's mode as a config option (agy), set that way instead of session/set_mode. */
  private modeOption: string | undefined
  private loading = false
  /** The plan a program handed over for review instead of writing it as its answer (Kimi). */
  private reviewedPlan: string | undefined
  private notice: string | undefined
  private firstPrompt = true
  /** The level this session really runs at, until the AI has been told. */
  private effort: ToldEffort | undefined
  private needsAccountContext = false
  private readonly label: string
  private readonly sub: string | undefined
  private readonly model: string | undefined
  private stopping = false

  constructor(
    private readonly opts: StartChatOptions,
    private readonly emit: EmitEvent,
    private readonly launch: () => AcpLaunch | null,
    private readonly subscription?: SubscriptionAttempt
  ) {
    this.chatId = opts.chatId
    this.mapper = new AcpMapper(opts.chatId)
    const sub = opts.model?.split('/')[0]
    this.sub = sub
    this.label = subscriptionInfo(sub)?.label ?? 'The AI'
    this.model = opts.model?.slice((sub?.length ?? 0) + 1) || undefined
    this.session = opts.resumeSessionId
  }

  get sessionId(): string | undefined {
    return this.session
  }

  childPid(): number | undefined {
    return this.rpc?.pid
  }

  // Live can start the vendor program without creating a conversation
  // or sending a prompt. A real turn takes the open connection, if ready.
  private warming?: Promise<RpcChild | undefined>

  warm(): void {
    if (this.starting || this.warming || this.rpc || this.stopping) return
    this.warming = this.open().then(rpc => {
      if (rpc.alive) this.opts.helperReady?.()
      return rpc
    }).catch(() => undefined)
  }

  private ensure(): Promise<void> {
    if (!this.starting)
      this.starting = this.start().catch((e) => {
        this.starting = undefined
        // The next try opens a program of its own.
        this.rpc?.kill()
        this.rpc = undefined
        throw e
      })
    return this.starting
  }

  private async start(): Promise<void> {
    this.stopping = false
    // An update may be swapping the program right now: look again, quietly, for a few seconds (Stop ends it).
    const ready = await this.warming
    this.warming = undefined
    if (this.stopping) {
      ready?.kill()
      throw new Error('Chat closed')
    }
    const rpc = ready?.alive ? ready : (await whenProgramThere(() => this.open(), { still: () => !this.stopping }))!
    if (this.stopping) {
      rpc.kill()
      throw new Error('Chat closed')
    }
    this.rpc = rpc
    const cwd = this.opts.projectDir
    let res: { sessionId?: string; modes?: { availableModes?: { id?: string }[] }; configOptions?: unknown } | undefined
    // ACP cannot cut a conversation: edit-and-resend / Branch start a fresh session (said once).
    const resume = this.opts.resumeAt ? undefined : this.session
    if (this.opts.resumeAt) this.notice = `${this.label} can't branch a conversation, so this one starts fresh.`
    if (resume) {
      this.loading = true
      try {
        res = await rpc.request('session/load', { sessionId: resume, cwd, mcpServers: this.mcpServers() }, 120_000)
        res = { ...(res ?? {}), sessionId: resume }
      } catch {
        if (this.subscription?.strictResume) this.needsAccountContext = true
        else this.notice = `Couldn't find the earlier ${this.label} conversation, so this one starts fresh.`
        res = undefined
      } finally {
        this.loading = false
      }
    }
    if (!res) {
      res = await rpc.request('session/new', { cwd, mcpServers: this.mcpServers() }, 120_000)
      this.firstPrompt = true
      this.automatic = false
    } else this.firstPrompt = false
    const id = res?.sessionId
    if (!id) throw new Error(`${this.label} did not open a conversation.`)
    this.modes = (res?.modes?.availableModes ?? []).map((m) => String(m.id ?? '')).filter(Boolean)
    if (id !== this.session || this.opts.resumeAt) this.emit({ type: 'session', chatId: this.chatId, sessionId: id })
    this.session = id
    this.subscription?.opened?.()
    if (this.model) res = (await this.pickModel(rpc, id, res)) ?? res
    const effort = acpEffortChoice(res, this.opts.effort)
    const set = !!effort && await rpc.request('session/set_config_option', { sessionId: id, ...effort }, 20_000).then(() => true, () => false)
    this.effort = { level: set ? effortName('cli', effort!.value, this.opts.model) ?? null : null }
    const mode = acpConfigOption(res, 'mode')
    this.modeOption = mode?.id
    if (mode?.choices.length) this.modes = mode.choices.flatMap(c => typeof c.value === 'string' ? [c.value] : [])
  }

  /** Find the program afresh and start its ACP server (a ProgramMissingError when it is not there). */
  private async open(): Promise<RpcChild> {
    const missing = `${this.label} is not connected: its program is not installed. Settings > Subscriptions > ${this.label}.`
    const l = this.launch()
    if (!l) throw new ProgramMissingError(missing)
    let opening = true
    let mine: RpcChild | undefined
    try {
      const { rpc } = await openAcp(l.def, l.program, l.env, l.nodeRunner, {
        ...(existsSync(this.opts.projectDir) ? { cwd: this.opts.projectDir } : {}),
        onNotification: (m, p) => this.onNotification(m, p),
        onRequest: (m, p) => this.onRequest(m, p),
        // A program that never started is the next look's business, not the turn's end.
        onExit: (_c, tail, gone) => ((opening && gone) || (mine && this.rpc !== mine) ? undefined : this.onExit(tail))
      })
      mine = rpc
      return rpc
    } catch (e) {
      throw e instanceof ProgramMissingError ? new ProgramMissingError(missing) : e
    } finally {
      opening = false
    }
  }

  /** The chat's model: the session's `model` config option when it has one, else `session/set_model`. */
  private async pickModel(rpc: RpcChild, sessionId: string, res: { configOptions?: unknown } | undefined): Promise<{ configOptions?: unknown } | undefined> {
    const opt = acpModelOption(res)
    const prefix = this.sub === 'kimi' ? ACP_DEFS.kimi.modelPrefix : undefined
    if (prefix) {
      // This program can hold other makers' API keys too: on anything but the membership, the chat does not start.
      if (!opt || !this.model?.startsWith(prefix) || !opt.choices.some((c) => c.value === this.model)) throw new Error('Unknown model')
      return rpc.request<{ configOptions?: unknown }>('session/set_config_option', { sessionId, configId: opt.id, value: this.model }, 20_000)
    }
    if (opt) {
      if (opt.choices.some((c) => c.value === this.model)) await rpc.request('session/set_config_option', { sessionId, configId: opt.id, value: this.model }, 20_000).catch(() => undefined)
      return undefined
    }
    await rpc.request('session/set_model', { sessionId, modelId: this.model }, 20_000).catch(() => undefined)
    return undefined
  }

  /** The program's error in plain words (Google's own words have their own lines). */
  private plain(message: string): string {
    return (this.sub === 'gemini' ? googleProblem(message) : undefined) ?? acpPlainError(this.label, message)
  }

  /** The program's own mode that matches Helm's access (only modes it lists). */
  private async setMode(plan: boolean): Promise<void> {
    const readOnly = plan || !!this.opts.pilotOnly || !!this.opts.reader
    const automatic = !readOnly && this.opts.access === 'full'
    const want = readOnly ? ['plan'] : automatic ? ['yolo', 'autopilot', 'allow-all', 'accept-edits'] : ['default', 'agent']
    // Some programs use a URL for a mode. Always send back the exact ID they listed.
    const mode = want.map(w => this.modes.find(id => id.split(/[#/]/).at(-1)?.toLowerCase() === w)).find(Boolean)
    const unavailable = () => new Error(`${this.label} couldn’t switch to ${readOnly ? 'Plan mode' : 'Ask for approval'}, so Tinihero didn’t send the message.`)
    if (!mode) {
      // Without a matching mode, onRequest still denies in Plan and asks in Ask. An automatic
      // session might never call onRequest, so it must first confirm a switch out of that mode.
      if (!automatic && this.automatic) throw unavailable()
      return
    }
    if (!this.rpc || !this.session) {
      if (!automatic) throw unavailable()
      return
    }
    // A timed-out automatic switch might have taken effect.
    if (automatic) this.automatic = true
    let confirmed = false
    try {
      if (this.modeOption) {
        const res = await this.rpc.request('session/set_config_option', { sessionId: this.session, configId: this.modeOption, value: mode }, 20_000)
        confirmed = acpConfigOption(res, 'mode')?.currentValue === mode
      } else {
        const res = await this.rpc.request('session/set_mode', { sessionId: this.session, modeId: mode }, 20_000)
        // The older set_mode method acknowledges success with an empty result object.
        confirmed = !!res && typeof res === 'object' && !Array.isArray(res)
      }
    } catch {
      // A refused or timed-out change is not confirmation.
    }
    // Bypass can always answer Allow itself, even without the program's automatic mode.
    if (!confirmed && !automatic) throw unavailable()
    this.automatic = automatic
  }

  private onExit(tail: string): void {
    this.rpc = undefined
    this.starting = undefined
    this.denyAll()
    if (this.turn && !this.stopping) {
      const last = tail.trim().split(/\r?\n/).filter(Boolean).at(-1)
      this.emit({ type: 'error', chatId: this.chatId, message: last ? this.plain(last) : `${this.label} stopped unexpectedly. Send your message again to restart it.` })
      this.turn.done('error')
    }
  }

  private onNotification(method: string, params: Record<string, unknown>): void {
    if (method !== 'session/update' || this.loading) return
    if (params.sessionId && this.session && params.sessionId !== this.session) return
    const update = (params.update ?? {}) as Record<string, unknown>
    if (this.turn && update.sessionUpdate === 'agent_thought_chunk') this.emit({ type: 'activity', chatId: this.chatId, activity: { kind: 'timing', mark: 'thinking', open: true } })
    for (const e of this.mapper.map(update)) this.emit(e)
  }

  private async onRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method !== 'session/request_permission') throw new Error(`Tinihero does not support ${method}.`)
    const options = (Array.isArray(params.options) ? params.options : []) as Option[]
    const pick = (kinds: string[]) => kinds.map((k) => options.find((o) => o.kind === k)).find(Boolean)?.optionId
    const answer = (allow: boolean) => {
      const id = allow ? pick(['allow_once', 'allow_always']) : pick(['reject_once', 'reject_always'])
      return id ? { outcome: { outcome: 'selected', optionId: id } } : { outcome: { outcome: 'cancelled' } }
    }
    const tool = (params.toolCall ?? {}) as Record<string, unknown>
    // Kimi asks for its finished plan to be approved. In plan mode Tinihero's own Plan card does that.
    if (options.some((o) => o.optionId === PLAN_EXIT) && (this.turn?.plan || this.opts.pilotOnly || this.opts.reader)) {
      this.reviewedPlan = planText(tool.content)
      return { outcome: { outcome: 'selected', optionId: PLAN_EXIT } }
    }
    // A question with choices comes as a permission too. Nobody picks an answer for him: it is passed on, and Kimi goes by what he wrote.
    const skip = options.find(isQuestionSkip)
    if (skip) return { outcome: { outcome: 'selected', optionId: skip.optionId } }
    if (this.turn?.plan || this.opts.pilotOnly || this.opts.reader) return answer(false)
    // The computer tool asks through ComputerService (risky steps): no second card here.
    if (this.opts.access === 'full' || (this.computerOn() && isHelmComputerTool(tool))) return answer(true)
    const requestId = `acp-${randomUUID()}`
    const t = acpTitle(tool)
    const allow = await new Promise<boolean>((resolve) => {
      this.pending.set(requestId, { resolve })
      this.emit({
        type: 'approval-request',
        chatId: this.chatId,
        requestId,
        kind: acpKind(tool.kind),
        title: t.title,
        ...(t.detail ? { detail: t.detail } : {}),
        ...(typeof tool.toolCallId === 'string' ? { toolId: tool.toolCallId } : {})
      })
    })
    return answer(allow)
  }

  private denyAll(): void {
    for (const [requestId, p] of this.pending) {
      p.resolve(false)
      this.emit({ type: 'approval-done', chatId: this.chatId, requestId, allowed: false })
    }
    this.pending.clear()
  }

  private prompt(message: UserMessage, plan: boolean): Record<string, unknown>[] {
    const files = message.attachments ?? []
    const blocks: Record<string, unknown>[] = []
    let text = message.text
    const others: string[] = []
    for (const f of files) {
      const mime = IMAGE_MIME[extname(f).toLowerCase()]
      if (mime) {
        try {
          blocks.push({ type: 'image', mimeType: mime, data: readFileSync(f).toString('base64') })
          continue
        } catch {
          // fall back to naming it
        }
      }
      others.push(f)
    }
    if (others.length) text += `\n\nAttached files:\n${others.map((f) => `- ${f}`).join('\n')}`
    if (plan) text = ACP_PLAN_PREFIX + text
    // ACP has no system prompt: Helm's notes ride along with the first message of a session.
    if (this.firstPrompt) {
      const notes = [
        this.opts.instructions ?? STARTER_NOTE,
        toolGuideNote({
          brain: 'codex',
          shell: !this.opts.pilotOnly && !this.opts.reader,
          edit: !this.opts.pilotOnly && !this.opts.reader,
          web: true,
          browser: false,
          computer: this.computerOn(),
          overlays: ['darwin', 'win32'].includes(process.platform) && !this.opts.pilotOnly,
          ...(this.opts.computerOff ? { computerOff: this.opts.computerOff } : {})
        }).replace(/ \((apply_patch|shell|web_search)\)/g, ''),
        REPLY_GUIDE,
        ...(this.effort ? [effortNote(this.effort)] : [])
      ].join('\n\n')
      text = `<helm-instructions>\n${notes}\n</helm-instructions>\n\n${text}`
      this.firstPrompt = false
    } else if (this.effort) text = `(Note from Tinihero: ${effortLine(this.effort)})\n\n${text}`
    this.effort = undefined
    return [{ type: 'text', text }, ...blocks]
  }

  /** Computer use is on for this chat (Settings on, this computer can, not a chat that only reads). */
  private computerOn(): boolean {
    return !!this.opts.computer && !this.opts.reader
  }

  /** The session's MCP servers: Helm's computer server when computer use is on, else none. */
  private mcpServers(): ReturnType<typeof acpComputerServers> {
    return this.computerOn() ? acpComputerServers(this.opts.computer, this.chatId) : []
  }

  async send(message: UserMessage): Promise<void> {
    if (this.turn) throw new ChatBusyError(this.chatId)
    const plan = !!message.plan
    let finish!: (r: TurnEndReason) => void
    const done = new Promise<TurnEndReason>((r) => (finish = r))
    const turn = { done: finish, plan }
    this.turn = turn
    this.reviewedPlan = undefined
    this.mapper.beginTurn()
    void (async () => {
      try {
        await this.ensure()
        if (this.notice) {
          this.emit({ type: 'error', chatId: this.chatId, message: this.notice })
          this.notice = undefined
        }
        await this.setMode(plan)
        let input = message
        if (this.needsAccountContext) {
          this.needsAccountContext = false
          const original = this.subscription?.original ?? message
          input = accountContext(original) ?? original
        }
        this.emit({ type: 'activity', chatId: this.chatId, activity: { kind: 'timing', mark: 'request' } })
        const res = await this.rpc!.request<{ stopReason?: string }>('session/prompt', { sessionId: this.session, prompt: this.prompt(input, plan) })
        for (const e of this.mapper.endTurn()) this.emit(e)
        const stop = res?.stopReason
        if (stop === 'refusal') this.emit({ type: 'error', chatId: this.chatId, message: `${this.label} declined to answer that.` })
        if (stop === 'max_tokens') this.emit({ type: 'error', chatId: this.chatId, message: `${this.label} ran out of room in this conversation. Start a new task to continue.` })
        const said = this.mapper.lastMessage
        if (plan && stop !== 'cancelled' && this.reviewedPlan) this.emit({ type: 'plan', chatId: this.chatId, text: this.reviewedPlan })
        else if (plan && stop !== 'cancelled' && said) this.emit({ type: 'plan', chatId: this.chatId, text: said.text, messageId: said.id })
        turn.done(stop === 'cancelled' ? 'cancelled' : stop === 'refusal' ? 'error' : 'complete')
      } catch (e) {
        for (const ev of this.mapper.endTurn()) this.emit(ev)
        // The user's Stop ended the wait for a missing program: the turn already ended as cancelled, no error on top.
        if (this.turn === turn && this.stopping && e instanceof ProgramMissingError) turn.done('cancelled')
        else if (this.turn === turn) {
          if (this.subscription && googleLimit(e)) this.subscription.limit(quotaTime(object(object(e).data).resetsAt))
          else {
            const raw = e instanceof Error ? e.message : String(e)
            // A maker that also sells an API key: his to choose now, one click (ChatView).
            this.emit({ type: 'error', chatId: this.chatId, message: this.plain(raw), ...(planOf(this.opts.model) && ACP_LIMIT.test(raw) ? { planLimit: true as const } : {}) })
          }
          turn.done('error')
        }
      }
    })()
    const reason = await done
    this.turn = undefined
    this.emit({ type: 'turn-done', chatId: this.chatId, reason })
  }

  async respond(requestId: string, allow: boolean): Promise<void> {
    const p = this.pending.get(requestId)
    if (!p) return
    this.pending.delete(requestId)
    p.resolve(allow)
    this.emit({ type: 'approval-done', chatId: this.chatId, requestId, allowed: allow })
  }

  async denyPending(): Promise<number> {
    const n = this.pending.size
    this.denyAll()
    return n
  }

  async compact(): Promise<void> {
    if (this.turn) throw new ChatBusyError(this.chatId)
    this.emit({ type: 'error', chatId: this.chatId, message: `Compress is not available on ${this.label} yet.` })
    this.emit({ type: 'turn-done', chatId: this.chatId, reason: 'complete' })
  }

  async cancel(): Promise<void> {
    const t = this.turn
    if (!t) return
    this.denyAll()
    if (this.rpc?.alive && this.session) this.rpc.notify('session/cancel', { sessionId: this.session })
    // The prompt answers "cancelled"; if the program does not, stop it.
    await Promise.race([
      new Promise((r) => setTimeout(r, 8_000)),
      new Promise<void>((r) => {
        const check = setInterval(() => {
          if (this.turn !== t) {
            clearInterval(check)
            r()
          }
        }, 50)
      })
    ])
    if (this.turn === t) {
      this.stopping = true
      this.rpc?.kill()
      t.done('cancelled')
    }
  }

  async dispose(): Promise<void> {
    this.stopping = true
    this.denyAll()
    this.turn?.done('cancelled')
    const rpc = this.rpc ?? await this.warming
    this.warming = undefined
    rpc?.kill()
    this.rpc = undefined
    if (this.subscription && rpc) await rpc.exited
  }
}
