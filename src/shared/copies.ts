/**
 * Own copy: a chat that works in its own private copy of the project (a git
 * worktree on a helm/chat/<slug> branch), so two chats cannot overwrite each
 * other. The contract between main (src/main/copies) and the screen.
 */
import type { FileChange } from './engine'

/** Auto-clean keeps at most this many copies (only ones with no work left to bring back ever go by themselves). */
export const MAX_COPIES = 15

export const OWN_COPY_TOOLTIP = "Works in a private copy of the project so other chats can't collide. Bring the changes back when it's done."

/** What a chat remembers about its copy. */
export interface ChatCopyRef {
  id: string
  /** Where the brain, terminal, save points and Sites work. */
  cwd: string
  branch: string
}

/**
 * not-yet = work that is not in the user's project yet; brought-back = all of it is;
 * no-changes = the copy never changed anything; removed = the folder is gone.
 */
export type CopyStatus = 'not-yet' | 'brought-back' | 'no-changes' | 'removed'

export interface CopyInfo extends ChatCopyRef {
  chatId: string
  chatTitle: string
  repoRoot: string
  repoName: string
  createdAt: number
  broughtBackAt?: number
  status: CopyStatus
  /** Not brought back yet: how much. */
  files: number
  adds: number
  dels: number
  /** The user's project's current branch (what Bring back merges into). */
  target?: string
  /** "Let Helm fix it" is running or could not finish. */
  fix?: { files: string[]; unresolved?: string[] }
  /** The last fix turn finished the merge: the card says it is ready. */
  fixedAt?: number
  /** The chat was deleted while its copy still held work. */
  chatGone?: boolean
}

/**
 * ready = can bring back now; empty = nothing to bring; conflict = the same lines
 * changed on both sides; dirty = the user's unsaved edits are in the way; blocked = the user's
 * project is in a state Helm will not merge into (reason says why); fixing = a fix
 * turn is under way.
 */
export type BringBackState = 'ready' | 'empty' | 'conflict' | 'dirty' | 'blocked' | 'fixing'

export interface BringBackPreview {
  state: BringBackState
  target: string | null
  files: FileChange[]
  adds: number
  dels: number
  /** state conflict: files both sides changed. */
  conflicts: string[]
  /** state dirty: the user's unsaved files the merge would overwrite. */
  dirty: string[]
  reason?: string
}

export type BringBackResult = { ok: true; target: string; files: number } | ({ ok: false } & BringBackPreview)

export interface CreateCopyRequest {
  chatId: string
  /** The chat's project folder (may be a subfolder of the repo). */
  dir: string
  title: string
}

export interface CreateCopyResult extends ChatCopyRef {
  /** More copies than the limit are left, all holding work not brought back: the user should look. */
  overLimit?: number
}

export const COPIES_IPC = {
  list: 'copies:list',
  get: 'copies:get',
  size: 'copies:size',
  create: 'copies:create',
  ensure: 'copies:ensure',
  preview: 'copies:preview',
  diff: 'copies:diff',
  bringBack: 'copies:bring-back',
  saveEdits: 'copies:save-edits',
  startFix: 'copies:start-fix',
  remove: 'copies:remove',
  release: 'copies:release',
  event: 'copies:event'
} as const

export interface HelmCopiesApi {
  list(): Promise<CopyInfo[]>
  get(id: string): Promise<CopyInfo | null>
  /** The copy's folder size in bytes (0 = gone). */
  size(id: string): Promise<number>
  create(req: CreateCopyRequest): Promise<CreateCopyResult>
  /** Before a turn: remake the folder if it was removed. */
  ensure(id: string): Promise<ChatCopyRef & { recreated: boolean }>
  preview(id: string): Promise<BringBackPreview>
  /** Everything Bring back would bring (unified diff). */
  diff(id: string): Promise<string>
  bringBack(id: string): Promise<BringBackResult>
  /** Commit the user's unsaved edits that are in the way (only those files), then bring back. */
  saveEdits(id: string): Promise<BringBackResult>
  /** Start merging the user's branch into the copy; returns the message for the fix turn ('' = no conflict after all).
* */
  startFix(id: string): Promise<{ message: string; files: string[] }>
  /** `force` = remove even with work not brought back (the user said so; a backup ref is kept). */
  remove(id: string, force?: boolean): Promise<void>
  /** The chat was deleted: removes the copy unless it holds work. kept = still there. */
  release(id: string): Promise<{ kept: boolean }>
  /** A copy changed (new, removed, a turn ended, a merge finished). */
  onEvent(listener: (id: string) => void): () => void
}

/** The turn that resolves a conflict. Plain instructions; the merge is already started in the copy. */
export function conflictFixMessage(target: string, files: string[]): string {
  return [
    `Bringing this copy's changes back hit a conflict: ${target} changed the same lines since this copy started.`,
    `I started merging ${target} into this copy. These files now have conflict markers (<<<<<<<, =======, >>>>>>>):`,
    ...files.map((f) => `- ${f}`),
    '',
    'Open each file, keep what both sides meant, and remove every marker. Do not run git merge --abort, do not commit, and do not switch branches: Tinihero finishes the merge when you stop.'
  ].join('\n')
}
