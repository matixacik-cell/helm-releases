/** Dot sidebar actions and reactions shared by the desktop and phone links. */
import type { DotInitiativeAction } from './dots'
export const DOT_REACTIONS = ['👍', '❤️', '😂', '🎉', '🙏', '👀'] as const
export type DotReaction = (typeof DOT_REACTIONS)[number]

export function isDotReaction(value: unknown): value is DotReaction {
  return (DOT_REACTIONS as readonly unknown[]).includes(value)
}

export type DotMenuAction =
  | { kind: 'group'; group: string }
  | { kind: 'hidden'; hidden: boolean }
  | { kind: 'rename'; name: string }
  | { kind: 'unread'; unread: boolean }
  | { kind: 'remove' }
  | { kind: 'primary' }
  | { kind: 'initiative'; item: string; action: DotInitiativeAction }
  | { kind: 'react'; item: string; emoji: DotReaction | null }

export function isDotMenuAction(value: unknown): value is DotMenuAction {
  if (!value || typeof value !== 'object') return false
  const a = value as Record<string, unknown>
  switch (a.kind) {
    case 'group': return typeof a.group === 'string' && a.group.length <= 40
    case 'hidden': return typeof a.hidden === 'boolean'
    case 'rename': return typeof a.name === 'string' && a.name.length <= 32 && a.name.trim().length > 0
    case 'unread': return typeof a.unread === 'boolean'
    case 'primary':
    case 'remove': return true
    case 'initiative': return typeof a.item === 'string' && /^[a-f0-9]{20}$/.test(a.item) && ['accept', 'dismiss', 'reconnect', 'restore'].some((action) => action === a.action)
    case 'react': return typeof a.item === 'string' && a.item.length > 0 && a.item.length <= 200 && (a.emoji === null || isDotReaction(a.emoji))
    default: return false
  }
}
