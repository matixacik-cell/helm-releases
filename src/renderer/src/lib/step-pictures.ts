/**
 * A picture taken while the AI works belongs to the step that took it (no picture cards between the messages). Worked
 * out when a chat is drawn, never when it is saved, so an old chat reads the same way. The task monitor's Screen and
 * the viewer keep every picture.
 */
import type { Chat, TimelineItem, ToolStep } from '../types'
import { isTurnStart } from './rewind'
import { foldTurnPictures } from './turn-pictures'
import { isComputerGroup, isSubagent, isSubagentGroup } from './timeline'
import { pictureOf } from '../features/pictures/chat-pictures'

type Tools = Extract<TimelineItem, { kind: 'tools' }>
type Picture = Extract<TimelineItem, { kind: 'screen' | 'roblox-shot' }>
type Console = Extract<TimelineItem, { kind: 'roblox-console' }>

const isPicture = (item: TimelineItem): item is Picture => item.kind === 'screen' || item.kind === 'roblox-shot'
const TAKES_PICTURE = /\bscreenshot\b|^looked at the screen$/i

/** The same chat with each picture inside its step. A chat without pictures comes back as it is. */
export function withStepPictures<C extends Pick<Chat, 'timeline'>>(chat: C): C {
  const timeline = foldTurnPictures(picturesInSteps(consoleSteps(chat.timeline)))
  return timeline === chat.timeline ? chat : { ...chat, timeline }
}

const consoles = new WeakMap<Console, Tools>()

/** Console lines an older version saved: an ordinary finished step, the lines in its detail. */
function consoleSteps(items: readonly TimelineItem[]): TimelineItem[] {
  if (!items.some((item) => item.kind === 'roblox-console')) return items as TimelineItem[]
  return items.map((item) => {
    if (item.kind !== 'roblox-console') return item
    let tools = consoles.get(item)
    if (!tools) {
      const time = { startedAt: item.lines[0]?.at, endedAt: item.lines.at(-1)?.at }
      tools = { kind: 'tools', id: item.id, ...time, steps: [{ id: `console:${item.id}`, kind: 'read', title: 'Read the console', detail: item.lines.map((line) => line.text).join('\n'), status: 'ok', ...time }] }
      consoles.set(item, tools)
    }
    return tools
  })
}

export function picturesInSteps(items: readonly TimelineItem[]): TimelineItem[] {
  if (!items.some(isPicture)) return items as TimelineItem[]
  const owner = new Map<string, Picture[]>()
  const alone = new Set<Picture>()
  let steps: ToolStep[] = []
  for (const item of items) {
    if (isTurnStart(item)) steps = []
    else if (item.kind === 'tools') steps.push(...item.steps)
    else if (isPicture(item)) {
      const step = stepOf(item, steps, owner)
      if (step) owner.set(step.id, [...(owner.get(step.id) ?? []), item])
      else alone.add(item)
    }
  }
  const out: TimelineItem[] = []
  // Steps that only a picture kept apart are one list again.
  let run: Tools[] = []
  let split = false
  const close = () => {
    if (run.length) out.push(drawn(run, owner))
    run = []
    split = false
  }
  for (const item of items) {
    const tools = item.kind === 'tools' ? item : isPicture(item) && alone.has(item) ? ownStep(item) : undefined
    if (tools) {
      if (run.length && !((split || tools !== item) && sameSort(run[0]!, tools))) close()
      run.push(tools)
      split = tools !== item
    } else if (isPicture(item)) split = true
    else {
      close()
      out.push(item)
    }
  }
  close()
  return out
}

/** The step that was running when the picture was taken; a step that says it took one wins a tie. */
function stepOf(picture: Picture, steps: readonly ToolStep[], owner: ReadonlyMap<string, readonly Picture[]>): ToolStep | undefined {
  const at = picture.kind === 'screen' ? picture.shot.at : picture.at
  let best: ToolStep | undefined
  let most = 0
  for (const step of steps) {
    const takes = TAKES_PICTURE.test(step.title)
    if (isSubagent(step) || !(takes || (picture.kind === 'screen' && step.kind === 'computer'))) continue
    const open = step.startedAt !== undefined && step.startedAt <= at && (step.endedAt === undefined || step.endedAt >= at)
    const app = picture.kind === 'screen' && step.title.endsWith(` of ${picture.shot.app}`)
    const score = 1 + (open ? 8 : 0) + (takes ? 4 : 0) + (app ? 2 : 0) + (owner.has(step.id) ? 0 : 1)
    if (score >= most) {
      best = step
      most = score
    }
  }
  return best
}

const sameSort = (a: Tools, b: Tools) => isComputerGroup(a.steps) === isComputerGroup(b.steps) && isSubagentGroup(a.steps) === isSubagentGroup(b.steps)

const own = new WeakMap<Picture, Tools>()

/** No step took it that this chat knows of: the picture is a step of its own. */
function ownStep(item: Picture): Tools {
  let tools = own.get(item)
  if (!tools) {
    const at = item.kind === 'screen' ? item.shot.at : item.at
    const title = item.kind === 'screen' ? `Took a screenshot of ${item.shot.app}` : 'Took a screenshot'
    tools = { kind: 'tools', id: item.id, startedAt: at, endedAt: at, steps: [{ id: `picture:${item.id}`, kind: item.kind === 'screen' ? 'computer' : 'other', title, status: 'ok', startedAt: at, endedAt: at, pictures: [pictureOf(item)] }] }
    own.set(item, tools)
  }
  return tools
}

/** One object per list for as long as its parts are the same ones, so a row does not redraw for nothing. */
const lists = new WeakMap<Tools, { from: readonly object[]; value: Tools }>()

function drawn(run: readonly Tools[], owner: ReadonlyMap<string, readonly Picture[]>): Tools {
  const first = run[0]!
  const pictures = run.flatMap((group) => group.steps.flatMap((step) => owner.get(step.id) ?? []))
  if (run.length === 1 && !pictures.length) return first
  const from = [...run, ...pictures]
  const hit = lists.get(first)
  if (hit && hit.from.length === from.length && hit.from.every((part, i) => part === from[i])) return hit.value
  const { endedAt: _end, ...group } = first
  const end = run.at(-1)!.endedAt
  const value: Tools = {
    ...group,
    ...(end !== undefined ? { endedAt: end } : {}),
    steps: run.flatMap((part) => part.steps.map((step) => {
      const taken = owner.get(step.id)
      return taken ? { ...step, pictures: taken.map(pictureOf) } : step
    }))
  }
  lists.set(first, { from, value })
  return value
}
