import { createHash } from 'node:crypto'
import { validateSetupCard, type DotInitiative, type DotWatch } from '@shared/dots'

export function initiativeId(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 20)
}

export function reportWatch(task: string): Pick<DotWatch, 'kind' | 'target' | 'github'> | undefined {
  // Only templates whose entire meaning is a read-only report can move without approval.
  const git = /^report new (?:pull requests|prs) in ([\w.-]+\/[\w.-]+)\.?$/i.exec(task.trim())
  if (git?.[1]) return { kind: 'github', target: git[1], github: { issues: false, prs: true } }
  const mail = /^report new (?:emails?|mail) from ([@\w.-]+(?:\s*,\s*[@\w.-]+)*)$/i.exec(task.trim())
  if (mail?.[1]) {
    try {
      const card = validateSetupCard({ kind: 'watch', watch: 'email', target: mail[1], task })
      if (card.kind === 'watch') return { kind: 'email', target: card.target }
    } catch { /* Leave a timer with an unrecognized target in place. */ }
  }
  return undefined
}

export function addInitiative(cards: DotInitiative[] | undefined, card: DotInitiative): DotInitiative[] | undefined {
  if (cards?.some((existing) => existing.id === card.id)) return undefined
  return [...(cards ?? []).slice(-31), card]
}
