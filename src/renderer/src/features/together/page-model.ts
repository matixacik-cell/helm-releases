/**
 * The Together page's plain words, pure so the tests read them: the You card's status,
 * each workspace's readiness line, and when "How it works" shows.
 */
import type { ChannelStatus, WorkspaceReadiness } from '@shared/together'
import { packRepo } from '@shared/together-code'
import { repoLabel } from '../../components/together/store'

export type DotTone = 'ok' | 'warn' | 'off'

export function channelWords(s: ChannelStatus | null): { text: string; tone: DotTone } {
  if (s === 'online') return { text: 'Online', tone: 'ok' }
  if (s === 'offline') return { text: 'Offline: check your internet', tone: 'warn' }
  if (s === 'not-set-up') return { text: 'Not set up', tone: 'off' }
  return { text: 'Checking…', tone: 'off' }
}

export interface ReadinessLine {
  text: string
  /** What to do about it (shown after the text, quieter). */
  detail?: string
  tone: 'quiet' | 'warn'
  canShare: boolean
}

export function readinessLine(r: WorkspaceReadiness | undefined): ReadinessLine {
  if (!r) return { text: 'Checking…', tone: 'quiet', canShare: false }
  if (r.problem === 'git-missing') return { text: 'Needs Git', detail: 'Install Git, then come back here.', tone: 'warn', canShare: false }
  if (r.problem === 'gone') return { text: 'That folder is gone', detail: 'Remove it from Tinihero or put it back.', tone: 'warn', canShare: false }
  if (r.problem === 'no-git') return { text: 'Needs a GitHub repo', detail: 'Tinihero can make a private one for you.', tone: 'warn', canShare: false }
  if (r.problem === 'no-remote') return { text: 'Needs a GitHub repo', detail: 'Tinihero can make a private one for you.', tone: 'warn', canShare: false }
  if (r.problem === 'no-branch') return { text: 'Not on a branch', detail: 'Switch to a branch first: Tinihero shares one branch.', tone: 'warn', canShare: false }
  const packed = packRepo(r.repo)
  const text = packed?.startsWith('gh:') ? `On GitHub: ${packed.slice(3)}` : `On its own git server: ${repoLabel(r.repo).name}`
  return { text, tone: 'quiet', canShare: true }
}

/** "HELM-04FK-0GAJ-..." -> "HELM-04FK" (the row shows it; Copy copies the whole code). */
export function codeTag(code: string): string {
  return code.split('-').slice(0, 2).join('-')
}

/** The quiet 3-step line under the description, only until something is shared. */
export const showSteps = (sharedCount: number): boolean => sharedCount === 0

export const HOW_STEPS = [
  { title: 'Share a project', text: 'You get a code like HELM-7K2Q…' },
  { title: 'Send the code', text: 'Your friend pastes it into their Tinihero under Join with a code.' },
  { title: 'Work live', text: 'You see each other and what each Tinihero is doing. Tinihero keeps the code in sync about every 30 s.' }
] as const

export const WORKSPACE_LIMIT = 6

/** The sidebar's order, capped; a shared workspace always stays in the list. */
export function visibleWorkspaces<T extends { path: string }>(all: readonly T[], shared: ReadonlySet<string>, expanded: boolean): T[] {
  if (expanded) return [...all]
  return all.filter((p, i) => i < WORKSPACE_LIMIT || shared.has(p.path))
}

/** The row's button says this instead of Share: the flow makes the repo first. */
export const needsGithub = (r: { problem: string | null } | undefined): boolean => r?.problem === 'no-git' || r?.problem === 'no-remote'

/** The card's quiet line on who this code still lets in (null = this Helm did not share it). */
export function codeWindowWords(addsUntil: number | undefined, now: number): { text: string; expired: boolean } | null {
  if (addsUntil === undefined) return null
  const left = addsUntil - now
  if (left <= 0) return { text: 'This code stopped adding new people. Make a new one to let someone new in.', expired: true }
  const hours = Math.ceil(left / 3_600_000)
  return { text: `This code adds new people for ${hours === 1 ? 'one more hour' : `${hours} more hours`}.`, expired: false }
}
