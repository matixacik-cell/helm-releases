/**
 * The AI's automation proposal -> what the card shows and what Create saves.
 * Pure (unit-tested): the chat's brain/model/effort, the proposal's folder (else
 * the chat's workspace; a no-folder chat = no folder, Helm makes one per run).
 */
import { guessIcon, type AutomationInput, type AutomationProposal } from '@shared/automations'
import { normalizeChoice, type ModelChoice } from '@shared/models'
import type { BrainId } from '@shared/engine'
import type { Chat, Project } from '../../types'

export interface ProposalContext {
  brain: BrainId
  model: string
  effort: string
  workspace: string | null
}

/** Where and on what the proposal would run, from the chat it came from. */
export function proposalContext(chat: Pick<Chat, 'brain' | 'model' | 'effort' | 'projectId'>, projects: readonly Project[], defaults: Record<BrainId, ModelChoice>): ProposalContext {
  const choice = normalizeChoice(chat.brain, chat.model ? { model: chat.model, ...(chat.effort ? { effort: chat.effort } : {}) } : defaults[chat.brain])
  const project = chat.projectId ? projects.find((p) => p.id === chat.projectId) : undefined
  return { brain: chat.brain, model: choice.model, effort: choice.effort, workspace: project?.path ?? null }
}

/** The automation Create saves (Edit first opens the editor with the same). */
export function proposalInput(p: AutomationProposal, ctx: ProposalContext): AutomationInput {
  return {
    name: p.name,
    prompt: p.prompt,
    schedule: p.schedule,
    workspace: p.folder ?? ctx.workspace,
    brain: ctx.brain,
    model: ctx.model,
    effort: ctx.effort,
    access: 'full',
    notify: { finished: true, needsYou: true },
    icon: guessIcon(p.name, p.prompt)
  }
}

/** One line of a prompt preview: a markdown heading becomes a quiet label (never its # marks). */
export type PreviewLine = { kind: 'label' | 'line'; text: string }

/**
 * The start of a prompt for anywhere outside the editor (the proposal card):
 * "## Goal" -> label "Goal", other lines as plain text (bold/code marks dropped),
 * blank lines and sections with nothing under them skipped. `max` = how many entries.
 */
export function promptPreview(prompt: string, max = 6): PreviewLine[] {
  const out: PreviewLine[] = []
  for (const raw of prompt.replace(/\r/g, '').split('\n')) {
    const l = raw.trim()
    if (!l) continue
    const h = /^#{1,6}\s*(.*?)\s*#*$/.exec(l)
    if (h) {
      const text = (h[1] ?? '').replace(/[*_`]/g, '').trim()
      if (!text) continue
      // A label with nothing under it gives way to the next one.
      if (out.at(-1)?.kind === 'label') out.pop()
      out.push({ kind: 'label', text })
    } else {
      out.push({ kind: 'line', text: l.replace(/\*\*|__|`/g, '') })
    }
    if (out.length > max) break
  }
  const shown = out.slice(0, max)
  // Never end on a label with no line under it.
  while (shown.at(-1)?.kind === 'label') shown.pop()
  return shown
}
