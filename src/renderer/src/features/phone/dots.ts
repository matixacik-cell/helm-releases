import { isDotTrigger } from '@shared/dot-words'
import { visibleItems } from '../../lib/chat-window'
import { cleanDotTimeline } from '../../lib/dot-messages'
/**
 * The user's dots on the phone, the pure part: a dot (main's DotView + its chat `dot_<id>`) as the phone
 * draws it, a dot's setup cards as lettered questions, and which answer the phone's pick means.
 * The words and statuses are the desktop's own (features/dots/real.ts, choices.ts), so both
 * screens say the same thing.
 */
import { describeSchedule, type Schedule } from '@shared/automations'
import { WATCH_EVERY_DEFAULT, dotChatId, watchWords, type DotView } from '@shared/dots'
import type { PhoneDotAsk, PhoneDotInfo, PhoneDotRun, PhoneDotTrigger, PhoneSetupCard, PhoneSetupItem } from '@shared/phone-link'
import { initiativeView } from '@shared/dot-initiative'
import type { Chat, TimelineItem } from '../../types'
import { setupChoice, setupSummaryLine, type Choice, type ChoiceOption } from '../dots/choices'
import { toDot } from '../dots/real'
import { droppedCallNotice } from './calls'

type SetupItem = Extract<TimelineItem, { kind: 'dot-setup' }>
type Approval = Extract<TimelineItem, { kind: 'approval' }>

const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}…` : s)

/** The answers the phone shows: all but "Choose another AI" (Helm's model picker lives on the Mac). */
export function phoneOptions(choice: Choice): ChoiceOption[] {
  return choice.options.filter((o) => o.act.do !== 'pick-model')
}

/** The card waiting for the user in a set (-1 = all answered). */
export const currentCard = (item: SetupItem): number => item.proposal.cards.findIndex((_, i) => item.answers?.[i] === undefined)

export function phoneSetupItem(item: SetupItem, dotName: string): PhoneSetupItem {
  const cards = item.proposal.cards.map((card, i): PhoneSetupCard => {
    const choice = setupChoice(card, dotName)
    const answer = item.answers?.[i]
    return {
      title: clip(choice.title, 300),
      ...(choice.preview ? { preview: clip(choice.preview, 4000) } : {}),
      options: phoneOptions(choice).map((o) => clip(o.label, 120)),
      other: choice.other,
      ...(choice.multi ? { multi: true } : {}),
      ...(answer !== undefined ? { answered: clip(setupSummaryLine(card, answer), 300), pick: clip(answer, 300) } : {})
    }
  })
  return { kind: 'setup', id: item.id, cards, current: currentCard(item) }
}

/** What an ask is about, from its words (the same reading as the desktop's approvalChoice). */
export function askKind(title: string): PhoneDotAsk['kind'] {
  const t = title.toLowerCase()
  return /email/.test(t) ? 'email' : /message/.test(t) ? 'message' : /post|publish|comment/.test(t) ? 'post' : /spend|pay/.test(t) ? 'spend' : 'other'
}

/** Its asks: every approval card of its chat, newest first (the time of the message that led to it). */
function asksOf(chat: Chat | undefined): PhoneDotAsk[] {
  if (!chat) return []
  const out: PhoneDotAsk[] = []
  let at = chat.createdAt
  for (const it of chat.timeline) {
    if (it.kind === 'user' && it.at !== undefined) at = it.at
    if (it.kind !== 'approval' || it.takeover) continue
    const a = it as Approval
    out.push({
      id: a.id,
      kind: askKind(a.title),
      title: clip(a.title, 300),
      detail: clip(a.detail ?? '', 4000),
      at,
      state: a.state === 'waiting' ? 'waiting' : a.state === 'allowed' ? 'allowed' : 'denied'
    })
  }
  return out.reverse().slice(0, 30)
}

/** Its runs: each trigger divider in its chat (schedules, watchers) and what it said after. */
function runsOf(chat: Chat | undefined, kindOf: (label: string) => string): PhoneDotRun[] {
  const items = chat ? cleanDotTimeline(chat.timeline) : []
  const runs: PhoneDotRun[] = []
  items.forEach((it, i) => {
    if (it.kind !== 'user' || !it.trigger || !isDotTrigger(it.text)) return
    const rest = items.slice(i + 1)
    const end = rest.findIndex((x) => x.kind === 'user')
    const turn = end < 0 ? rest : rest.slice(0, end)
    const said = [...turn].reverse().find((x) => x.kind === 'text')
    const failed = turn.some((x) => x.kind === 'error')
    const running = end < 0 && !!chat?.running
    const words =
      said && said.kind === 'text'
        ? (said.text
            .replace(/[*#`>_]/g, '')
            .split('\n')
            .find((l) => l.trim())
            ?.slice(0, 200) ?? 'Done')
        : failed
          ? 'Stopped with a problem'
          : 'Done'
    runs.push({ id: it.id, at: it.at ?? chat!.updatedAt, kind: kindOf(it.trigger), trigger: clip(it.trigger, 200), result: running ? 'Working on it' : words, ok: !failed })
  })
  return runs.reverse().slice(0, 20)
}

export function phoneDot(v: DotView, chat: Chat | undefined, now = Date.now()): PhoneDotInfo {
  const d = toDot(v, chat, undefined, now)
  const callFollowup = droppedCallNotice(chat)
  const schedules: PhoneDotTrigger[] = v.schedules.map((s) => ({
    id: s.automationId,
    kind: 'schedule',
    title: clip(s.task, 200),
    when: describeSchedule(s.schedule as Schedule),
    on: s.enabled,
    ...(s.enabled && s.next ? { next: s.next } : {}),
    ...(s.last ? { last: s.last } : {})
  }))
  const watches: PhoneDotTrigger[] = v.watches.map((w) => {
    const st = v.watchState[w.id]
    return {
      id: w.id,
      kind: w.kind,
      title: clip(w.task, 200),
      when: clip(watchWords(w), 200),
      ...(st?.problem ? { detail: clip(`Last check: ${st.problem}`, 200) } : {}),
      on: w.enabled,
      every: w.every ?? WATCH_EVERY_DEFAULT,
      ...(st?.lastHit ? { last: st.lastHit } : {})
    }
  })
  // A run's kind: the watcher whose words it carries, else a schedule.
  const kindOf = (label: string): string => v.watches.find((w) => label.includes(w.target.replace(/^https?:\/\//, '').replace(/\/$/, '')))?.kind ?? (/email/i.test(label) ? 'email' : 'schedule')
  return {
    id: v.id,
    name: v.name,
    look: { color: v.look.color, shape: v.look.shape, ...(v.look.extra ? { extra: v.look.extra } : {}), ...(v.look.body ? { body: v.look.body } : {}) },
    role: v.role,
    status: d.status,
    doing: clip(d.doing, 200),
    model: d.modelLabel,
    chat: dotChatId(v.id),
    setupDone: v.setupDone,
    ...(v.primary ? { primary: true } : {}),
    ...(v.initiative?.length ? { initiative: v.initiative.flatMap((card) =>
      initiativeView(card, !!v.primary, card.kind === 'moved' && v.watches.some((w) => w.id === card.watch)) ?? []) } : {}),
    ...(v.pinned ? { pinned: true } : {}),
    ...(v.group ? { group: v.group } : {}),
    ...(v.hidden ? { hidden: true } : {}),
    ...(chat?.needsYou ? { unread: true } : {}),
    apps: d.apps,
    triggers: [...schedules, ...watches],
    runs: runsOf(chat, kindOf),
    asks: asksOf(chat),
    ...handoffOf(chat),
    ...lastOf(chat),
    ...(callFollowup ? { callFollowup } : {})
  }
}

/** A hand-off waiting for the user: the dot needs the user in its computer (Take control). */
function handoffOf(chat: Chat | undefined): { handoff?: PhoneDotInfo['handoff'] } {
  const card = chat?.timeline.find((i): i is Approval => i.kind === 'approval' && !!i.takeover && i.state === 'waiting')
  return card ? { handoff: { id: card.id, title: clip(card.title, 300) } } : {}
}

/** The newest words in a dot's chat for the phone's list: an open question first, else its last reply or the user's
* message. */
export function lastOf(chat: Chat | undefined): { last?: PhoneDotInfo['last'] } {
  if (!chat) return {}
  let at = chat.createdAt
  let last: PhoneDotInfo['last']
  cleanDotTimeline(visibleItems(chat)).forEach((it) => {
    if (it.kind === 'user' && it.at !== undefined) at = it.at
    if (it.kind === 'user' && !it.goalTurn) last = { text: clip(oneLine(it.text), 140), at }
    else if (it.kind === 'text' && it.text.trim()) last = { text: clip(oneLine(it.text), 140), at }
    else if (it.kind === 'dot-setup') {
      const open = currentCard(it)
      if (open >= 0) last = { text: clip(oneLine(setupChoice(it.proposal.cards[open]!, chat.title).title), 140), at, question: true }
    }
  })
  return last ? { last } : {}
}

const oneLine = (s: string): string => s.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim()

