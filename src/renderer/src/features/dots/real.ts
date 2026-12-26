import { isDotTrigger } from '@shared/dot-words'
/**
 * Real dots on the approved screens: main's dot (shared/dots.ts) plus its chat (`dot_<id>`, a
 * normal Helm chat in the app store) become the screens' `Dot` (data.ts). Status comes from the
 * chat: a running turn = Working, a waiting approval card = Needs you, setup not done = Setting up.
 */
import { describeSchedule, type Schedule } from '@shared/automations'
import { modelOption } from '@shared/models'
import { WATCH_EVERY_DEFAULT, dotChatId, everyWords, watchWords, type DotNote as RealNote, type DotView } from '@shared/dots'
import type { AvatarLook } from '@shared/avatar'
import type { Chat } from '../../types'
import { DOT_APPS, type Dot, type DotNote, type DotTrigger } from './data'
import { thisComputer } from '../../lib/platform'
import { visiblyRunning } from '../../lib/auto-compact'
import { cleanDotTimeline } from '../../lib/dot-messages'

const when = (ms: number | null | undefined, now: number): string => {
  if (!ms) return ''
  const d = new Date(ms)
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const day = new Date(now)
  if (d.toDateString() === day.toDateString()) return `Today ${time}`
  const tomorrow = new Date(now + 86_400_000)
  if (d.toDateString() === tomorrow.toDateString()) return `Tomorrow ${time}`
  return `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ${time}`
}

/** A connector name -> the app tile it wears (Gmail's mark for "claude_ai_Gmail"), or the name itself. */
export function appIdOf(connector: string): string {
  const n = connector.toLowerCase()
  return DOT_APPS.find((a) => n.includes(a.id) || n.includes(a.name.toLowerCase()))?.id ?? connector
}

export const appName = (id: string): string => DOT_APPS.find((a) => a.id === id)?.name ?? id

/** A waiting approval card in the chat (sending, posting or spending: the send rule). */
export const waitingCard = (chat: Chat | undefined) => chat?.timeline.find((i) => i.kind === 'approval' && i.state === 'waiting') as Extract<Chat['timeline'][number], { kind: 'approval' }> | undefined

function triggersOf(v: DotView, now: number): DotTrigger[] {
  const schedules: DotTrigger[] = v.schedules.map((s) => ({
    id: s.automationId,
    kind: 'schedule',
    title: s.task,
    when: describeSchedule(s.schedule as Schedule),
    on: s.enabled,
    ...(s.enabled && s.next ? { next: when(s.next, now) } : {}),
    ...(s.last ? { last: when(s.last, now) } : {})
  }))
  const watches: DotTrigger[] = v.watches.map((w) => {
    const st = v.watchState[w.id]
    return {
      id: w.id,
      kind: w.kind,
      title: w.task,
      when: watchWords(w),
      detail: st?.problem ? `Last check: ${st.problem}` : w.kind === 'site' ? `Checked ${everyWords(w.every)}` : `${w.target} · checked ${everyWords(w.every)}`,
      on: w.enabled,
      every: w.every ?? WATCH_EVERY_DEFAULT,
      ...(w.timerId ? { restoreTimer: w.timerId } : {}),
      next: 'Watching',
      ...(st?.lastHit ? { last: when(st.lastHit, now) } : {})
    }
  })
  return [...schedules, ...watches]
}

function doingOf(v: DotView, chat: Chat | undefined, triggers: DotTrigger[]): string {
  const card = waitingCard(chat)
  if (card) return card.title
  if (chat && visiblyRunning(chat)) {
    const last = cleanDotTimeline(chat.timeline).findLast((i) => i.kind === 'tools')
    const step = last && last.kind === 'tools' ? last.steps.at(-1) : undefined
    return step?.status === 'running' ? step.title : 'Working'
  }
  if (!v.setupDone) return 'Asking you about its job'
  const next = triggers.filter((t) => t.kind === 'schedule' && t.on && t.next).map((t) => t.next!)[0]
  if (next) return `Next run ${next}`
  if (triggers.some((t) => t.kind !== 'schedule' && t.on)) return 'Watching'
  return 'Waiting for a message'
}

/** Its runs: each trigger divider in its chat (schedules, watchers) and what it said after. */
function runsOf(chat: Chat | undefined, now: number): Dot['runs'] {
  const items = chat ? cleanDotTimeline(chat.timeline) : []
  const runs: Dot['runs'] = []
  items.forEach((it, i) => {
    if (it.kind !== 'user' || !it.trigger || !isDotTrigger(it.text)) return
    const rest = items.slice(i + 1)
    const end = rest.findIndex((x) => x.kind === 'user')
    const turn = end < 0 ? rest : rest.slice(0, end)
    const said = [...turn].reverse().find((x) => x.kind === 'text')
    const failed = turn.some((x) => x.kind === 'error')
    const running = end < 0 && visiblyRunning(chat)
    runs.push({
      id: it.id,
      at: when(it.at, now),
      trigger: it.trigger,
      result: running ? 'Working on it' : said && said.kind === 'text' ? said.text.replace(/[*#`>_]/g, '').split('\n').find((l) => l.trim())?.slice(0, 140) ?? 'Done' : failed ? 'Stopped with a problem' : 'Done',
      took: '',
      ok: !failed
    })
  })
  return runs.reverse().slice(0, 20)
}

export function toDot(v: DotView, chat: Chat | undefined, notes: RealNote[] | undefined, now = Date.now()): Dot {
  const triggers = triggersOf(v, now)
  const waiting = !!waitingCard(chat)
  const alert = v.initiative?.some((item) => !item.dismissed && (item.kind === 'app' || item.kind === 'attention'))
  const status: Dot['status'] = waiting ? 'waiting' : visiblyRunning(chat) ? 'working' : alert ? 'waiting' : !v.setupDone ? 'setup' : 'idle'
  // An old Dot with no model of its own runs on its chat's.
  const ai = v.model || !chat?.model ? v : { brain: chat.brain, model: chat.model }
  return {
    id: v.id,
    name: v.name,
    look: v.look as AvatarLook,
    role: v.role || (v.setupDone ? 'Ready when you are' : 'Just made. Tell it what to do and it sets itself up.'),
    instructions: notes?.find((n) => n.file === 'instructions.md')?.text ?? '',
    brain: ai.brain,
    model: ai.model,
    modelLabel: modelOption(ai.brain, ai.model || undefined).label,
    status,
    doing: doingOf(v, chat, triggers),
    apps: v.connectors.map(appIdOf),
    triggers,
    notes: (notes ?? []).map(
      (n): DotNote => ({
        id: n.file, file: n.file, title: n.title, text: n.text, by: 'dot', updated: when(n.updatedAt, now),
        ...(n.previously ? { previously: n.previously } : {}), ...(n.changes ? { changes: true } : {}), ...(n.by ? { savedBy: n.by } : {})
      })
    ),
    runs: runsOf(chat, now),
    computer: { where: thisComputer(), state: visiblyRunning(chat) ? 'awake' : 'asleep', showing: visiblyRunning(chat) ? 'Working' : 'Asleep' },
    ...(v.primary ? { primary: true } : {}),
    ...(v.initiative ? { initiative: v.initiative } : {}),
    ...(v.pinned ? { pinned: true } : {}),
    ...(v.group ? { group: v.group } : {}),
    ...(v.hidden ? { hidden: true } : {}),
    ...(v.market ? { market: v.market } : {}),
    real: { chatId: dotChatId(v.id), dir: v.dir, setupDone: v.setupDone, connectors: v.connectors, effort: v.effort }
  }
}
