/**
 * What the one presence pill of a window shows: the open chats (one per split pane) go in, each
 * friend comes out once, grouped by shared project.
 */
import type { SharedProject } from '@shared/together'
import { sharedFor, syncTrouble, type SyncTrouble } from '../../features/together/sync'
import { avatarPeople, latestFriend, waitingFor, type AvatarPerson } from './people'

export interface OpenChat {
  id: string
  dir: string | null
}

export type LockWaits = Record<string, { by: string; path: string; at: number }>

export interface PillGroup {
  project: SharedProject
  friends: AvatarPerson[]
}

export interface PillModel {
  /** One group per shared project open in a pane. A friend is listed in one group only. */
  groups: PillGroup[]
  /** Everyone once, for the stacked characters and the line. */
  friends: AvatarPerson[]
  /** null = nobody else is in, and the pill is there only to say the share needs the user. */
  lead: AvatarPerson | null
  waiting: { by: string; file: string } | null
  /** A share that needs the user (held files, a stuck send): the worst one, on the pill's face. */
  trouble: SyncTrouble | null
}

/** This chat's wait, if it is still real: the friend is still on that file. */
export function chatWaiting(projects: readonly SharedProject[], dir: string | null | undefined, wait: LockWaits[string] | undefined, now: number): { by: string; file: string } | null {
  const shared = sharedFor(projects, dir)
  return shared ? waitingFor(wait, shared.people.filter((p) => !p.me), now) : null
}

export function pillModel(projects: readonly SharedProject[], open: readonly OpenChat[], lockWaits: LockWaits, now: number): PillModel | null {
  const seen = new Set<string>()
  const shared: SharedProject[] = []
  for (const chat of open) {
    const p = sharedFor(projects, chat.dir)
    if (p && !seen.has(p.workspace)) {
      seen.add(p.workspace)
      shared.push(p)
    }
  }
  // A friend in two open projects is listed where they are busiest, then where they were last active.
  const home = new Map<string, { workspace: string; score: number }>()
  for (const p of shared) {
    for (const f of p.people) {
      if (f.me) continue
      const score = (f.working ? 1e15 : 0) + f.at
      const cur = home.get(f.id)
      if (!cur || score > cur.score) home.set(f.id, { workspace: p.workspace, score })
    }
  }
  // A stuck or held share shows even when nobody else is in: that is exactly when nobody would tell the user.
  const troubles = shared.map((project) => syncTrouble(project)).filter((t): t is SyncTrouble => !!t)
  const trouble = troubles.find((t) => t.tone === 'bad') ?? troubles[0] ?? null
  if (home.size === 0 && !trouble) return null
  const groups = shared.map((project) => ({
    project,
    friends: avatarPeople(project.people.filter((f) => !f.me && home.get(f.id)?.workspace === project.workspace))
  }))
  const friends = groups.flatMap((g) => g.friends)
  const lead = latestFriend(friends)
  if (!lead && !trouble) return null
  const newest = open
    .map((chat) => ({ wait: lockWaits[chat.id], found: chatWaiting(projects, chat.dir, lockWaits[chat.id], now) }))
    .filter((w) => w.found)
    .sort((a, b) => (b.wait?.at ?? 0) - (a.wait?.at ?? 0))[0]
  return { groups, friends, lead, waiting: newest?.found ?? null, trouble }
}
