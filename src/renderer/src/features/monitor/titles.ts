/**
 * Plain-English step titles for the task monitor's step list: the shared
 * function both engines use (src/shared/step-titles.ts, from the calm-steps
 * pass). Engines already title their steps with it; steps saved before it
 * landed ("Ran npm test") are re-titled here from their command.
 */
import { commandTitle, computerLiveTitle } from '@shared/step-titles'
import type { ToolStep } from '../../types'

/** The step's plain-English title (a running computer step in the present tense: "Clicking in Notes"). */
export function stepTitle(step: Pick<ToolStep, 'kind' | 'title' | 'detail'> & { status?: ToolStep['status'] }): string {
  if (step.kind === 'bash' && step.detail && /^Ran /.test(step.title)) return commandTitle(step.detail)
  if (step.kind === 'computer' && step.status === 'running') return computerLiveTitle(step.title)
  return step.title
}

/** The exact thing it did (command, path, pattern), shown under the title. */
export function stepDetail(step: Pick<ToolStep, 'kind' | 'title' | 'detail'>): string | undefined {
  const d = step.detail?.trim()
  if (!d) return undefined
  // MCP / unknown tools carry their input as JSON: show its one meaningful value, not braces.
  if (d.startsWith('{')) {
    try {
      const o = JSON.parse(d) as Record<string, unknown>
      const vals = Object.values(o).filter((v): v is string | number => (typeof v === 'string' && v.trim() !== '') || typeof v === 'number')
      if (vals.length === 0) return undefined
      const key = ['url', 'path', 'file_path', 'query', 'command', 'pattern', 'element', 'text'].find((k) => typeof o[k] === 'string' && o[k])
      return key ? String(o[key]) : vals.map(String).join(' · ')
    } catch {
      // not JSON: show it as it is
    }
  }
  return d
}
