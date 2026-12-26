/**
 * The dots on the dots computer: what the window's DotsBridge (features/dots/bridge.tsx) and the
 * phone's Bridge (features/phone/Bridge.tsx) do on the user's Mac, done here with the headless chats.
 * A trigger or a message runs in the dot's chat (made on its first one), the user's setup answers are
 * told to the dot once all are in, a dot's chat follows its AI, and the phone's host is answered
 * from the same state.
 */
import { SETUP_KICKOFF } from '@shared/dot-words'
import { DOTS_IPC, dotChatId, dotIdOfChat, validateCreate, dotSourceOf, type DotSource, type DotTurn, type DotView, type DotsState } from '@shared/dots'
import type { BrainId } from '@shared/engine'
import type { DotLook, DotNote } from '@shared/dots'
import { isDotMenuAction, type DotMenuAction } from '@shared/dot-menu'
import type { PhoneDotInfo } from '@shared/phone-link'
import { newDotChat as chatFor } from '../renderer/src/state/store'
import { dotQuestionPosted } from '../renderer/src/lib/dot-messages'
import { pendingSummary } from '../renderer/src/features/dots/setup-summary'
import { setupChoice } from '../renderer/src/features/dots/choices'
import { currentCard, phoneDot, phoneOptions } from '../renderer/src/features/phone/dots'
import type { Chat } from '../renderer/src/types'
import type { DotService } from '../main/dots/service'
import type { HeadlessHelm } from './headless'
import { DOT_NAME } from '@shared/edition'

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export { chatFor }

export class RunnerDots {
  private current: DotsState = { dots: [] }
  /** Words for a dot that is still working: they go once its turn ends (with their divider words). */
  private waiting: { dot: string; text: string; trigger?: string; source?: DotSource }[] = []
  private readonly reported = new Set<string>()
  private service: DotService | null = null

  constructor(
    private readonly helm: HeadlessHelm,
    private readonly changed: () => void
  ) {}

  attach(service: DotService): void {
    this.service = service
    this.current = service.state()
  }

  /** DotService's push (on the user's Mac: to the window). */
  push(channel: string, payload: unknown): void {
    if (channel === DOTS_IPC.changed) {
      this.current = payload as DotsState
      // The AI card (or its settings) changed a dot's AI: its chat follows on the next message.
      for (const v of this.current.dots) this.helm.followAi(dotChatId(v.id), v.brain, v.model)
      this.changed()
    } else if (channel === DOTS_IPC.turn) {
      const t = payload as DotTurn
      this.deliver(t.dotId, t.text, t.label, dotSourceOf(t))
    }
  }

  dots(): DotView[] {
    return this.current.dots
  }

  dot(id: string): DotView | undefined {
    return this.current.dots.find((d) => d.id === id)
  }

  /** Send into a dot's chat (made first if new); waits while it works. */
  deliver(dotId: string, text: string, trigger?: string, source?: DotSource, followUp?: 'queue' | 'steer'): string | null {
    const v = this.dot(dotId)
    if (!v) return `That ${DOT_NAME.dot} is not on this computer any more.`
    const id = dotChatId(v.id)
    const chat = this.helm.chat(id)
    if (followUp && !trigger && !source) {
      if (followUp === 'steer' && chat?.running && !dotQuestionPosted(chat.timeline)) void this.helm.steer(id, text)
      else this.helm.say(id, text, chat ? {} : { create: chatFor(v) })
      return null
    }
    if (chat?.running) {
      this.waiting.push({ dot: dotId, text, ...(trigger ? { trigger } : {}), ...(source ? { source } : {}) })
      return null
    }
    void this.helm.send(id, text, { ...(trigger ? { trigger } : {}), ...(source ? { dotSource: source } : {}), ...(chat ? {} : { create: chatFor(v) }) })
    return null
  }

  /** After every change: waiting words whose dot is free, and setup answers to tell. */
  tick(): void {
    const ready = this.waiting.filter((w) => !this.helm.chat(dotChatId(w.dot))?.running)
    if (ready.length) {
      const first = ready[0]!
      this.waiting.splice(this.waiting.indexOf(first), 1)
      queueMicrotask(() => this.deliver(first.dot, first.text, first.trigger, first.source))
    }
    for (const c of this.helm.dotChats()) {
      const dotId = dotIdOfChat(c.id)
      if (!dotId || c.running) continue
      const summary = pendingSummary(c.timeline)
      if (!summary) continue
      const key = `${c.id}\n${summary.itemIds.join(',')}`
      if (this.reported.has(key)) continue
      this.reported.add(key)
      queueMicrotask(() => {
        for (const id of summary.itemIds) this.helm.dispatch({ type: 'chat/dot-setup-answer', id: c.id, itemId: id, sent: true })
        if (summary.text) this.deliver(dotId, summary.text, summary.label)
      })
    }
  }

  /* ------------------------------------------------------------------ the phone's dot actions */

  /** Each dot has its own computer here (computer/computers.ts): the screens offer Watch. */
  computers = false

  phoneDots(): PhoneDotInfo[] {
    return this.current.dots.map((v) => ({ ...phoneDot(v, this.helm.chat(dotChatId(v.id))), ...(this.computers ? { computer: true } : {}) }))
  }

  /** What a desktop gets (dots-state). */
  state(): DotsState {
    return { ...this.current, ...(this.computers ? { computers: true as const, localComputers: true as const } : {}) }
  }

  dotName(chatId: string): string | undefined {
    const dot = dotIdOfChat(chatId)
    return dot ? (this.dot(dot)?.name ?? '') : undefined
  }

  /** A setup card answered from the phone (features/phone/Bridge.tsx `pick`). */
  async pick(chat: Chat, itemId: string, index: number, answer: { option: number } | { text: string }): Promise<string | null> {
    const dotId = dotIdOfChat(chat.id)
    const v = dotId ? this.dot(dotId) : undefined
    const item = chat.timeline.find((i) => i.kind === 'dot-setup' && i.id === itemId)
    if (!dotId || !v || !item || item.kind !== 'dot-setup') return 'That card is gone.'
    if (currentCard(item) !== index) return 'That card is already answered.'
    const card = item.proposal.cards[index]!
    const say = (a: string, sent = false) => this.helm.dispatch({ type: 'chat/dot-setup-answer', id: chat.id, itemId, index, answer: a, ...(sent ? { sent } : {}) })
    if ('text' in answer) {
      if (card.kind === 'question') {
        say(answer.text, true)
        this.deliver(dotId, answer.text)
      } else say(`say:${answer.text}`)
      return null
    }
    const act = phoneOptions(setupChoice(card, v.name))[answer.option]?.act
    if (!act) return 'There is no such answer.'
    if (act.do === 'say') {
      say(act.text, true)
      this.deliver(dotId, act.text)
    } else if (act.do === 'no') say('no')
    else if (act.do === 'yes') {
      try {
        const r = await this.require().apply({ dotId, card: act.card ?? card })
        say(r.missing ? 'missing' : 'yes')
      } catch (e) {
        return why(e)
      }
    } else return 'Pick that one on your Mac.'
    return null
  }

  /** "Make changes" on an ask: refused, the user's words go to the dot. */
  change(chat: Chat, request: string, text: string): boolean {
    const card = this.helm.chat(chat.id)?.timeline.find((i) => i.kind === 'approval' && i.id === request && i.state === 'waiting')
    const dotId = dotIdOfChat(chat.id)
    if (!card || card.kind !== 'approval' || !dotId) return false
    this.helm.respond(chat.id, request, false)
    this.deliver(dotId, `(Not done: "${card.title}") ${text}`)
    return true
  }

  async notes(dot: string): Promise<DotNote[] | null> {
    return this.dot(dot) ? this.require().notes(dot) : null
  }

  /** A new dot from a phone's Create sheet: made here, its interview started. */
  newDot(name: string, look: DotLook): { dot: string } | { why: string } {
    try {
      const v = this.require().create(validateCreate({ name, look }, DOT_NAME.dot))
      this.deliver(v.id, SETUP_KICKOFF, `${v.name} is setting up`)
      return { dot: v.id }
    } catch (e) {
      return { why: why(e) }
    }
  }

  /** The user's new character (and maybe name) for a dot, from a phone. null = saved; else why not. */
  setLook(dot: string, look: DotLook, name?: string): string | null {
    if (!this.dot(dot)) return `That ${DOT_NAME.dot} is not on this computer any more.`
    try {
      this.require().update({ id: dot, look, ...(name?.trim() ? { name } : {}) })
      return null
    } catch (e) {
      return why(e)
    }
  }

  /** Pin a dot to the top of the Dots home, or unpin it, from a phone. null = saved; else why not. */
  setPinned(dot: string, pinned: boolean): string | null {
    if (!this.dot(dot)) return `That ${DOT_NAME.dot} is not on this computer any more.`
    try {
      this.require().update({ id: dot, pinned })
      return null
    } catch (e) {
      return why(e)
    }
  }

  async menu(dot: string, action: DotMenuAction): Promise<string | null> {
    if (!this.dot(dot)) return action.kind === 'remove' ? null : `That ${DOT_NAME.dot} is not on this computer any more.`
    const id = dotChatId(dot)
    const chat = this.helm.chat(id)
    switch (action.kind) {
      case 'group': this.require().update({ id: dot, group: action.group }); break
      case 'hidden': this.require().update({ id: dot, hidden: action.hidden }); break
      case 'rename': this.require().update({ id: dot, name: action.name }); break
      case 'primary': this.require().update({ id: dot, primary: true }); break
      case 'initiative': await this.require().apply({ dotId: dot, initiative: action.item, action: action.action }); break
      case 'remove': await this.require().remove(dot); break
      case 'unread':
        if (!chat) return 'That conversation is no longer available.'
        this.helm.dispatch({ type: action.unread ? 'chat/mark-unread' : 'chat/mark-done', id })
        break
      case 'react':
        if (!chat?.timeline.some((it) => it.id === action.item && it.kind === 'text' && it.done)) return 'That message is no longer available.'
        this.helm.dispatch({ type: 'chat/dot-react', id, item: action.item, emoji: action.emoji })
        break
    }
    return null
  }

  async saveNote(dot: string, file: string, text: string): Promise<{ notes: DotNote[] } | { why: string }> {
    if (!this.dot(dot)) return { why: `That ${DOT_NAME.dot} is not on this computer any more.` }
    try {
      return { notes: this.require().saveNote(dot, file, text) }
    } catch (e) {
      return { why: why(e) }
    }
  }

  /* ------------------------------------------------------------------ a desktop's calls (shared/dots-link.ts) */

  async call(method: string, args: unknown[], extra: { runNow(id: string): Promise<unknown> }): Promise<unknown> {
    const s = this.require()
    const a = args
    switch (method) {
      case 'list':
        return s.state()
      case 'create':
        return s.create(a[0])
      case 'update':
        return s.update(a[0])
      case 'remove':
        return s.remove(String(a[0]))
      case 'apply':
        return s.apply(a[0])
      case 'setWatch':
        return s.setWatch(String(a[0]), String(a[1]), (a[2] ?? {}) as { enabled?: unknown; every?: unknown })
      case 'removeWatch':
        return s.removeWatch(String(a[0]), String(a[1]))
      case 'notes':
        return s.notes(String(a[0]))
      case 'saveNote':
        return s.saveNote(String(a[0]), String(a[1]), String(a[2] ?? ''))
      case 'groupEdit':
        return s.groupEdit(a[0])
      case 'groupSay':
        return s.groupSay(String(a[0]), 'you', String(a[1] ?? '').slice(0, 8000))
      case 'groupAction':
        return s.groupAction(String(a[0]), a[1])
      case 'say': {
        const r = this.deliver(String(a[0]), String(a[1] ?? ''), typeof a[2] === 'string' ? a[2] : undefined, undefined, a[3] === 'queue' ? 'queue' : 'steer')
        if (r) throw new Error(r)
        return null
      }
      case 'queueItem': {
        const [dot, item, action] = a
        if (typeof dot !== 'string' || !this.dot(dot) || typeof item !== 'string' || (action !== 'send' && action !== 'remove'))
          throw new Error('Invalid queued message action.')
        this.helm.queueItem(dotChatId(dot), item, action)
        return null
      }
      case 'setupAnswer': {
        const [chatId, itemId, index, answer, sent] = a
        this.helm.dispatch({ type: 'chat/dot-setup-answer', id: String(chatId), itemId: String(itemId), ...(typeof index === 'number' ? { index } : {}), ...(typeof answer === 'string' ? { answer } : {}), ...(sent === true ? { sent } : {}) })
        return null
      }
      case 'respond':
        return this.helm.respond(String(a[0]), String(a[1]), a[2] === true)
      case 'stop':
        this.helm.cancel(String(a[0]))
        return null
      case 'markDone':
        this.helm.dispatch({ type: 'chat/mark-done', id: String(a[0]) })
        return null
      case 'chatMenu': {
        const [dot, action] = a
        if (typeof dot !== 'string' || !isDotMenuAction(action) || (action.kind !== 'unread' && action.kind !== 'react'))
          throw new Error(`Invalid ${DOT_NAME.dot} chat action.`)
        return this.menu(dot, action)
      }
      case 'runNow':
        return extra.runNow(String(a[0]))
      default:
        throw new Error('Unknown call.')
    }
  }

  private require(): DotService {
    if (!this.service) throw new Error(`${DOT_NAME.Dots} are not running yet.`)
    return this.service
  }

  /** The AI a dot runs on, for its chat. */
  static ai(v: DotView): { brain: BrainId; model: string } {
    return { brain: v.brain, model: v.model }
  }
}
