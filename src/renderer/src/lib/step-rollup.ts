/**
 * How a running turn's steps are drawn: finished reads,
 * searches and commands roll into one quiet line, code cards and the running step stand alone.
 */
import type { ToolStep } from '../types'
import { skillOfStep } from './skill-names'

export type StepSegment =
  /** Finished steps with no code of their own, in one line. `key` stays the same as the run grows. */
  | { kind: 'roll'; key: string; steps: ToolStep[] }
  /** An edit or write with its code. */
  | { kind: 'code'; step: ToolStep }
  /** Running now, with its timer. */
  | { kind: 'live'; step: ToolStep }
  /** The brain read a skill's SKILL.md: a row of its own ("Used the taste skill"), never in a roll-up. */
  | { kind: 'skill'; step: ToolStep; name: string }

export function stepSegments(steps: readonly ToolStep[]): StepSegment[] {
  const out: StepSegment[] = []
  for (const step of steps) {
    const skill = skillOfStep(step)
    if (skill) out.push({ kind: 'skill', step, name: skill })
    else if (step.code) out.push({ kind: 'code', step })
    else if (step.status === 'running') out.push({ kind: 'live', step })
    else {
      const last = out[out.length - 1]
      if (last?.kind === 'roll') last.steps.push(step)
      else out.push({ kind: 'roll', key: step.id, steps: [step] })
    }
  }
  return out
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** "Read 12 files, ran 3 commands". */
export function rollupLabel(steps: readonly ToolStep[]): string {
  const of = (...kinds: ToolStep['kind'][]) => steps.filter((s) => kinds.includes(s.kind)).length
  const parts: string[] = []
  if (of('read')) parts.push(`read ${count(of('read'), 'file')}`)
  if (of('search')) parts.push(`searched ${count(of('search'), 'time')}`)
  if (of('edit', 'write')) parts.push(`changed ${count(of('edit', 'write'), 'file')}`)
  if (of('bash')) parts.push(`ran ${count(of('bash'), 'command')}`)
  if (of('other', 'computer')) parts.push(`used ${count(of('other', 'computer'), 'tool')}`)
  const failed = steps.filter((s) => s.status === 'failed').length
  if (failed) parts.push(`${failed} failed`)
  const line = parts.join(', ')
  return line.charAt(0).toUpperCase() + line.slice(1)
}
