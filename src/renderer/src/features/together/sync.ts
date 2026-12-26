/** A shared project's sync state in plain words, with at most one action. Pure. */
import { heldAmount, heldButtons, heldSentence, type SharedProject } from '@shared/together'
import { ago } from '../../components/together/people'

/** A share made by an older version in a way that never sent files (`SharedProject.peopleOnly`). */
export const PEOPLE_ONLY_WORDS = 'Shared with an older Tinihero: you see each other here, but files are not synced. To sync them, stop this share and share the project again.'

export interface SyncWords {
  text: string
  tone: 'quiet' | 'busy' | 'warn' | 'bad'
  /** The one button the state asks for. */
  action?: { kind: 'resolve'; label: string } | { kind: 'sync'; label: string }
}

/** "20 s ago" under a minute, else "2 min ago". */
export function sinceShort(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 5) return 'just now'
  if (s < 60) return `${s} s ago`
  return ago(at, now)
}

/**
 * Something about the share that needs the user: new files held for the user's answer, or a send to GitHub that keeps
 * failing. One sentence and real buttons (`SyncNotice`), and a few words for the pill's face.
 */
export interface SyncTrouble {
  kind: 'held' | 'stuck'
  tone: 'warn' | 'bad'
  /** The pill's face and the card's status line. */
  short: string
  /** The whole sentence. */
  text: string
  /** Held files: share them / send anyway (null when GitHub would refuse them anyway). */
  share?: string | null
  /** Held files: keep private / leave them out. */
  keep?: string
  /** A stuck send: try again now. */
  retry?: string
}

export function syncTrouble(p: Pick<SharedProject, 'sync'>): SyncTrouble | null {
  const { held, stuck, message } = p.sync
  if (held) {
    const b = heldButtons(held)
    return { kind: 'held', tone: held.committed ? 'bad' : 'warn', short: held.committed ? `Not sent: ${heldAmount(held)}` : `${heldAmount(held)} not shared`, text: heldSentence(held), share: b.share, keep: b.keep }
  }
  if (stuck) return { kind: 'stuck', tone: 'bad', short: 'The share is stuck', text: message || "Can't send your changes to GitHub, so the share is stuck.", retry: 'Try again' }
  return null
}

export function syncWords(p: Pick<SharedProject, 'sync' | 'people' | 'peopleOnly'>, now: number): SyncWords {
  if (p.peopleOnly) return { text: 'Files are not synced', tone: 'quiet' }
  const { state, lastAt, message } = p.sync
  // The notice next to it carries the sentence and the buttons: the line stays a few words.
  const trouble = syncTrouble(p)
  if (trouble && (trouble.kind === 'stuck' || p.sync.held?.committed) && state !== 'conflict' && state !== 'syncing') return { text: trouble.short, tone: 'bad' }
  switch (state) {
    case 'idle':
      return { text: lastAt ? `Synced ${sinceShort(lastAt, now)}` : 'Not synced yet', tone: 'quiet' }
    case 'syncing':
      // A long send says what it is doing ("Sending 130 MB to GitHub…").
      return { text: message || 'Syncing…', tone: 'busy' }
    case 'conflict': {
      const other = p.people.find((x) => !x.me)?.name
      return { text: message || `${other ?? 'Someone'} changed the same lines`, tone: 'warn', action: { kind: 'resolve', label: 'Let Tinihero merge' } }
    }
    case 'offline':
      return { text: 'Offline: Tinihero syncs again when you are back online', tone: 'bad' }
    case 'error':
      return { text: message || 'Sync failed', tone: 'bad', action: { kind: 'sync', label: 'Try again' } }
  }
}

/** The folder's last part ("acme-site"). */
export function projectName(workspace: string): string {
  return workspace.split(/[\\/]/).filter(Boolean).pop() ?? workspace
}

const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase()

/**
 * The shared project a folder IS. Only the shared folder itself: a workspace made inside it (or
 * anywhere else) is private until it is shared with its own code.
 */
export function sharedFor(projects: readonly SharedProject[], dir: string | null | undefined): SharedProject | null {
  if (!dir) return null
  const d = norm(dir)
  return projects.find((p) => d === norm(p.workspace)) ?? null
}

/** A share code is long (~24 groups): the card shows its first group ("HELM-04FK…"); Copy takes it all. */
export function shortCode(code: string): string {
  const parts = code.split('-')
  return parts.length > 2 ? `${parts.slice(0, 2).join('-')}…` : code
}
