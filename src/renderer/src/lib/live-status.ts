/**
 * The live line's words: what a running chat is doing right now. One place, used by the
 * chat's bottom line and the Dynamic Island. Never a bare "Thinking".
 */
import { clipWords, liveTitle } from '@shared/step-titles'
import { stepTitle } from '../features/monitor/titles'
import { plainMarkdown } from './find-in-chat'
import { skillOfStep, skillRowTitle } from './skill-names'
import { isSubagent, isTurnStart } from './timeline'
import type { TurnWait } from '@shared/engine'
import { formatElapsed } from './time'
import type { Chat, TimelineItem, ToolStep } from '../types'

export const DOING_MAX = 64
export const COMPACTING_LABEL = 'Compacting…'
const SAID_MAX = 140

/** The items of the latest turn (from its user message on). */
export function lastTurnItems(c: Chat): TimelineItem[] {
  for (let i = c.timeline.length - 1; i >= 0; i--) if (isTurnStart(c.timeline[i] as TimelineItem)) return c.timeline.slice(i)
  return c.timeline
}

const lowerFirst = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s)

/** The step that just finished, as what Helm is doing with it now. */
function afterStep(s: ToolStep): string {
  if (isSubagent(s)) return 'Reading the subagent’s report'
  const skill = skillOfStep(s)
  if (skill) return `Following the ${skill} skill`
  const title = stepTitle(s)
  const named = title.replace(/^(Read|Edited|Wrote|Created) /, '')
  if (s.kind === 'read') return `Going over ${named}`
  if (s.kind === 'edit' || s.kind === 'write') return `Checking the change to ${s.code?.file ?? named}`
  return `Looking at the result of ${lowerFirst(liveTitle(title))}`
}

/** What a running chat is doing, in order: running step, streaming text, plan item, the step just finished. */
export function liveDoing(c: Chat, besideSteps = false): string {
  if (c.compacting) return c.autoCompact ? 'Compacting earlier messages' : 'Compressing the conversation'
  // Real work that shows no words yet: a long file being written, the model thinking.
  const writing = c.activity?.writing
  if (writing) return clipWords(writingText(writing), DOING_MAX)
  if (c.activity?.thinkingSince !== undefined) return 'Thinking'
  const turn = lastTurnItems(c)
  let finished: ToolStep | undefined
  let streaming = false
  let spoke = false
  for (let i = turn.length - 1; i >= 0; i--) {
    const it = turn[i] as TimelineItem
    if (it.kind === 'tools') {
      for (let j = it.steps.length - 1; j >= 0; j--) {
        const s = it.steps[j] as ToolStep
        if (s.status === 'running') {
          if (besideSteps && isSubagent(s)) return ''
          const skill = skillOfStep(s)
          return clipWords(skill ? skillRowTitle(skill, true) : liveTitle(stepTitle(s)), DOING_MAX)
        }
        finished ??= s
      }
    } else if (it.kind === 'text' && it.text.trim()) {
      if (!it.done) streaming = true
      spoke = true
    }
  }
  if (streaming) return 'Writing the answer'
  const planned = c.monitor?.plan?.filter((p) => p.status === 'in_progress').at(-1)
  if (planned?.text) return clipWords(planned.text, DOING_MAX)
  if (finished) return clipWords(afterStep(finished), DOING_MAX)
  return spoke ? 'Working out the next step' : 'Reading your message'
}

/** "Writing Hero.tsx (340 lines so far)": a tool call the model is still writing. */
export function writingText(w: { tool: string; file?: string; lines: number }): string {
  return writingLabel(w) + writingProgress(w.lines)
}

export function writingLabel(w: { tool: string; file?: string }): string {
  const name = w.file ? (w.file.split(/[\\/]/).pop() ?? w.file) : undefined
  return name ? `Writing ${name}` : `Writing a ${w.tool.replace(/^mcp__.+?__/, '').toLowerCase()} step`
}

export function writingProgress(lines: number): string {
  return lines > 1 ? ` (${lines.toLocaleString('en-US')} lines so far)` : ''
}

/** Who the quiet line names: the user's Claude by name, every other provider as "the AI service". */
export function quietWho(brain: Chat['brain']): string {
  return brain === 'claude' ? 'Claude' : 'the AI service'
}

/**
 * The live line while a turn has been quiet (main's silence clock): how long, and on what. Never a
 * changing funny word: the freeze the user saw looked like building because the line kept looking busy.
 */
export function quietText(w: TurnWait, who: string, now: number): string {
  const quiet = formatElapsed(Math.max(0, now - w.since))
  if (w.on === 'tool') return `Still running: ${w.tool ?? 'a step'} · ${quiet}`
  if (w.on === 'thinking') return `${who.charAt(0).toUpperCase()}${who.slice(1)} is thinking, no words yet · ${quiet}`
  return `No word from ${who} for ${quiet}${quietTail(w)}`
}

/** The same without the running clock (the island's hover card changes only when this does). */
export function quietShort(w: TurnWait, who: string): string {
  if (w.on === 'tool') return `Still running: ${w.tool ?? 'a step'}`
  if (w.on === 'thinking') return `${who.charAt(0).toUpperCase()}${who.slice(1)} is thinking, no words yet`
  return `No word from ${who}${quietTail(w)}`
}

function quietTail(w: TurnWait): string {
  const tries = w.attempt !== undefined ? ` · trying again (${w.attempt}${w.of !== undefined ? ` of ${w.of}` : ''})` : ''
  return `${tries}${w.restarted ? ' · Tinihero asked again' : ''}`
}

/** The last thing Helm finished saying this turn: one line, or undefined. A half-streamed sentence never shows. */
export function lastSaid(c: Chat): string | undefined {
  const turn = lastTurnItems(c)
  for (let i = turn.length - 1; i >= 0; i--) {
    const it = turn[i] as TimelineItem
    if (it.kind !== 'text' || !it.done) continue
    const line = plainMarkdown(it.text)
      .split('\n')
      .find((l) => l.trim())
    if (line) return clipWords(line, SAID_MAX)
  }
  return undefined
}

/** One seed per turn: the chat and the island pick the same funny word from it. */
export function turnSeed(c: Chat): string {
  const start = lastTurnItems(c)[0]
  return start ? `${c.id}:${start.id}` : c.id
}

export function turnStartedAt(c: Chat): number {
  const start = lastTurnItems(c)[0]
  return (start?.kind === 'user' ? start.at : undefined) ?? c.updatedAt
}
