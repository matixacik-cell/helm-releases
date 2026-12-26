/**
 * The Dynamic Island's view of Helm's tasks (src/shared/island.ts): the main
 * window folds its chats into a small snapshot (one row per active or recently
 * finished task, its calm step line, the approvals and plans waiting on the user).
 * Pure, so it is unit-tested; the bridge (bridge.tsx) sends it when it changes.
 */
import { RECENT_MS, type IslandApproval, type IslandLive, type IslandRow, type IslandRowStatus, type IslandSnapshot } from '@shared/island'
import { parsePlan, planHeadline } from '@shared/plan'
import { goalStatusLine } from '@shared/goal'
import type { AppState } from '../../state/store'
import { lastResult } from '../../lib/last-result'
import { formatDuration } from '../../lib/time'
import { isTurnStart } from '../../lib/timeline'
import { lastSaid, lastTurnItems, liveDoing, quietShort, quietWho, turnSeed, turnStartedAt } from '../../lib/live-status'
import type { Chat, TimelineItem } from '../../types'

type Approval = Extract<TimelineItem, { kind: 'approval' }>
type PlanItem = Extract<TimelineItem, { kind: 'plan' }>

/** Approvals waiting in a chat (only a running turn can wait on one, so idle chats are not scanned). */
const waitingIn = (c: Chat): Approval[] => (c.running ? lastTurn(c).filter((i): i is Approval => i.kind === 'approval' && i.state === 'waiting') : [])

const lastTurn = lastTurnItems

/** The newest open plan, when the chat is not running (Approve / Revise wait on the user). */
function openPlan(c: Chat): PlanItem | undefined {
  if (c.running) return undefined
  for (let i = c.timeline.length - 1; i >= 0; i--) {
    const it = c.timeline[i]!
    if (it.kind === 'plan') return it.state === 'open' ? it : undefined
    if (isTurnStart(it)) return undefined
  }
  return undefined
}

/** Helm is using the computer for this running chat: its latest step is a computer step. */
export function usingComputer(c: Chat): boolean {
  if (!c.running) return false
  const turn = lastTurn(c)
  for (let i = turn.length - 1; i >= 0; i--) {
    const it = turn[i]!
    if (it.kind === 'tools' && it.steps.length > 0) return it.steps[it.steps.length - 1]!.kind === 'computer'
    if (it.kind === 'text' && it.text.trim()) return false
  }
  return false
}

/** What a running chat is doing right now (the same words as the chat's live line). */
export const liveStep = liveDoing

/** The hover card's live line. It changes only when the step does, so nothing is sent per second or per token. */
function liveOf(c: Chat): IslandLive {
  const said = lastSaid(c)
  const goal = c.goal?.status === 'running' ? goalStatusLine(c.goal) : undefined
  // A quiet turn says so on the island too, never a busy-looking step.
  const doing = c.waiting ? quietShort(c.waiting, quietWho(c.brain)) : liveDoing(c)
  return { seed: turnSeed(c), startedAt: turnStartedAt(c), doing, ...(said ? { said } : {}), ...(goal ? { goal } : {}) }
}

/** How the latest turn ended. */
function endState(c: Chat): { status: IslandRowStatus; step: string } {
  const turn = lastTurn(c)
  const err = turn.find((i): i is Extract<TimelineItem, { kind: 'error' }> => i.kind === 'error')
  if (err) return { status: 'error', step: err.message.split('\n')[0]!.slice(0, 120) }
  if (turn.some((i) => i.kind === 'stopped')) return { status: 'stopped', step: 'You stopped it' }
  const r = lastResult(c)
  const parts = [r.workedMs !== undefined ? `Worked for ${formatDuration(r.workedMs)}` : 'Finished']
  if (r.files > 0) parts.push(`${r.files} ${r.files === 1 ? 'file' : 'files'} changed`)
  return { status: 'done', step: parts.join(' · ') }
}

/** The island's snapshot of every task worth showing (main sorts and trims, src/shared/island.ts cardRows). */
export function islandSnapshot(state: AppState, now = Date.now()): IslandSnapshot {
  const rows: IslandRow[] = []
  const all = Object.values(state.chats)
  for (const c of all) {
    if (c.archivedAt !== undefined) continue
    const approvals: IslandApproval[] = waitingIn(c).map((a) => approvalOf(c, a))
    const plan = openPlan(c)
    const recent = now - c.updatedAt < RECENT_MS && c.timeline.length > 0
    if (!c.running && approvals.length === 0 && !plan && !c.needsYou && !recent) continue
    const p = c.projectId ? state.projects.find((x) => x.id === c.projectId) : undefined
    const base = {
      id: c.id,
      title: c.title,
      ...(p ? { project: { name: p.name, color: p.color, ...(p.icon ? { icon: p.icon } : {}) } } : {}),
      approvals,
      unread: c.needsYou && !c.running,
      at: c.updatedAt
    }
    if (approvals.length > 0) rows.push({ ...base, status: 'waiting', step: approvals.length > 1 ? `${approvals.length} steps wait for your OK` : 'Waiting for your OK' })
    else if (plan) rows.push({ ...base, status: 'waiting', step: 'Waiting for your OK on the plan', plan: { planId: plan.id, headline: planHeadline(parsePlan(plan.text)) } })
    else if (c.running) rows.push({ ...base, status: 'working', step: c.goal?.status === 'running' ? `${goalStatusLine(c.goal)} · ${liveStep(c)}` : liveStep(c), live: liveOf(c), ...(usingComputer(c) ? { computer: true } : {}) })
    // Between a goal's quiet turns it is still working (no "Done" flash).
    else if (c.goal?.status === 'running') rows.push({ ...base, status: 'working', step: `${goalStatusLine(c.goal)} · Continuing` })
    else if (c.goal?.status === 'paused') rows.push({ ...base, status: 'stopped', step: goalStatusLine(c.goal) })
    else if (c.goal?.status === 'reached' && endState(c).status === 'done') rows.push({ ...base, status: 'done', step: goalStatusLine(c.goal) })
    else rows.push({ ...base, ...endState(c) })
  }
  return { rows }
}

function approvalOf(asker: Chat, a: Approval): IslandApproval {
  return {
    chatId: asker.id,
    requestId: a.id,
    kind: a.toolKind,
    title: a.title,
    ...(a.detail && a.detail !== a.title ? { detail: a.detail.slice(0, 400) } : {}),
    brain: asker.brain
  }
}
