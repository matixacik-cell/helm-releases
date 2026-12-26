/**
 * Settings > Profile: Helm usage stats, counted from the chats on this Mac
 * (no plans, no credits). A day counts as active when the user sent a message.
 */
import type { Chat } from '../types'
import type { BrainId } from '@shared/engine'
import { fileCount } from '@shared/file-changes'

export interface HelmStats {
  /** Tasks he started. */
  chats: number
  /** Days with at least one message from the user. */
  activeDays: number
  /** Active days in a row, ending today (or yesterday, so the streak survives until tonight). */
  streak: number
  /** Messages per local day ("2026-11-07" -> 3). */
  perDay: Map<string, number>
  /** The most active days in a row, ever. */
  longestStreak: number
  /** Files the AI changed (every file-changes card, Undo or not). */
  filesChanged: number
  /** The model the user sent the most messages to (null = none yet). */
  topModel: { brain: BrainId; model: string | undefined; messages: number } | null
  /** Messages per workspace, most first (projectId null = tasks without a folder). */
  topWorkspaces: { projectId: string | null; messages: number }[]
}

export function dayKey(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function computeStats(chats: readonly Chat[], now = Date.now()): HelmStats {
  const perDay = new Map<string, number>()
  const perModel = new Map<string, { brain: BrainId; model: string | undefined; messages: number }>()
  const perProject = new Map<string | null, number>()
  let filesChanged = 0
  for (const c of chats) {
    for (const i of c.timeline) {
      if (i.kind === 'changes') filesChanged += fileCount(i)
      if (i.kind !== 'user') continue
      const at = i.at ?? c.createdAt
      if (!at) continue
      const k = dayKey(at)
      perDay.set(k, (perDay.get(k) ?? 0) + 1)
      const mk = `${c.brain}|${c.model ?? ''}`
      const m = perModel.get(mk) ?? { brain: c.brain, model: c.model, messages: 0 }
      m.messages++
      perModel.set(mk, m)
      perProject.set(c.projectId, (perProject.get(c.projectId) ?? 0) + 1)
    }
  }
  // Longest run of consecutive active days.
  let longestStreak = 0
  let run = 0
  let prev: number | null = null
  for (const k of [...perDay.keys()].sort()) {
    const [y, mo, d] = k.split('-').map(Number) as [number, number, number]
    const t = Date.UTC(y, mo - 1, d) / 86_400_000
    run = prev !== null && t - prev === 1 ? run + 1 : 1
    longestStreak = Math.max(longestStreak, run)
    prev = t
  }
  let streak = 0
  const day = new Date(now)
  day.setHours(12, 0, 0, 0)
  if (!perDay.has(dayKey(day.getTime()))) day.setDate(day.getDate() - 1)
  while (perDay.has(dayKey(day.getTime()))) {
    streak++
    day.setDate(day.getDate() - 1)
  }
  return {
    chats: chats.length,
    activeDays: perDay.size,
    streak,
    perDay,
    longestStreak: Math.max(longestStreak, streak),
    filesChanged,
    topModel: [...perModel.values()].sort((a, b) => b.messages - a.messages)[0] ?? null,
    topWorkspaces: [...perProject.entries()].map(([projectId, messages]) => ({ projectId, messages })).sort((a, b) => b.messages - a.messages)
  }
}
