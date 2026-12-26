/**
 * Folders for chats WITHOUT a project ("no-folder chats"), kept light and tidy:
 *
 *   ~/Helm/Chats/<yyyy-mm-dd>/<short-slug>      (day folders)
 *
 * - LAZY: a new chat only RESERVES its path. The folder is made right before the
 *   AI runs (ChatManager.send), and after a turn that left it empty Helm parks the
 *   engine (its session is kept) and removes the folder again. A chat that only
 *   talks never leaves a folder behind.
 * - GIT ONLY WHEN NEEDED: the save-point repo is created by the first turn that
 *   leaves a file (checkpoints.ts, lazy turns).
 * - CLEANUP: deleting a chat removes its folder when it is empty or only holds
 *   Helm's save-point data; with files the user is asked first. Each launch
 *   sweeps empty chat folders and empty day folders.
 * - MIGRATION: the old flat `<yyyy-mm-dd>-<slug>` folders move into day folders
 *   once; Claude Code's session files are COPIED to the new folder's key so those
 *   chats still resume. Nothing is ever deleted by the move.
 *
 * Only folders under the chats root that look like Helm's own are ever touched;
 * a folder the user picked as a project never is. Electron-free, unit-tested.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { slugify } from './checkpoints'

const DAY = /^\d{4}-\d{2}-\d{2}$/
const OLD_FLAT = /^(\d{4}-\d{2}-\d{2})-(.+)$/

export function dayStamp(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/** The parts of `dir` under `root` ('' = root itself, null = outside). */
function under(root: string, dir: string): string[] | null {
  const rel = relative(root, dir)
  if (!rel) return []
  if (rel.startsWith('..') || isAbsolute(rel)) return null
  return rel.split(sep).filter(Boolean)
}

/** A Helm chat folder: `<root>/<day>/<slug>` (or the old `<root>/<day>-<slug>`). */
export function isChatFolder(root: string, dir: string): boolean {
  const parts = under(root, dir)
  if (!parts) return false
  if (parts.length === 2) return DAY.test(parts[0]!) && !parts[1]!.startsWith('.')
  if (parts.length === 1) return OLD_FLAT.test(parts[0]!)
  return false
}

/** Entries that do not count as "the user's files". */
function userEntries(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => n !== '.git' && n !== '.DS_Store' && n !== 'Thumbs.db' && n !== 'desktop.ini')
  } catch {
    return []
  }
}

export interface ChatFolderState {
  /** A Helm chat folder (safe to manage). */
  managed: boolean
  exists: boolean
  /** It holds something besides Helm's save-point data. */
  hasFiles: boolean
}

export function chatFolderState(root: string, dir: string): ChatFolderState {
  const managed = isChatFolder(root, dir)
  const exists = existsSync(dir)
  return { managed, exists, hasFiles: exists && userEntries(dir).length > 0 }
}

/**
 * Remembers reserved (not yet created) folders, so two chats called "hi" on the
 * same day never share one. A small JSON list in Helm's data folder.
 */
export class ChatFolders {
  private reserved: Set<string>
  /** Folders made since Helm started: a chat is working in them, empty or not. */
  private readonly madeNow = new Set<string>()

  constructor(
    private readonly root: () => string,
    private readonly registryFile: string
  ) {
    this.reserved = new Set(this.load())
  }

  private load(): string[] {
    try {
      const v = JSON.parse(readFileSync(this.registryFile, 'utf8')) as unknown
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    } catch {
      return []
    }
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.registryFile), { recursive: true })
      writeFileSync(this.registryFile, JSON.stringify([...this.reserved], null, 1))
    } catch {
      // not fatal: worst case a name is checked against the disk only
    }
  }

  /** A new chat's folder path (NOT created): <root>/<day>/<slug>[-n]. */
  reserve(title: string, now = new Date()): string {
    const day = join(this.root(), dayStamp(now))
    const stem = slugify(title)
    let dir = join(day, stem)
    for (let n = 2; existsSync(dir) || this.reserved.has(dir); n++) dir = join(day, `${stem}-${n}`)
    this.reserved.add(dir)
    this.save()
    return dir
  }

  isLazy(dir: string): boolean {
    return isChatFolder(this.root(), dir)
  }

  /** Make the folder (right before the AI runs). */
  ensure(dir: string): void {
    if (!this.isLazy(dir)) return
    this.madeNow.add(dir)
    mkdirSync(dir, { recursive: true })
  }

  /** The folder is there but empty (nothing at all, not even save-point data). */
  isEmpty(dir: string): boolean {
    if (!this.isLazy(dir) || !existsSync(dir)) return false
    try {
      return readdirSync(dir).filter((n) => n !== '.DS_Store').length === 0
    } catch {
      return false
    }
  }

  /** Remove an EMPTY chat folder (and its day folder when that is empty too). true = removed. */
  release(dir: string): boolean {
    if (!this.isEmpty(dir)) return false
    try {
      rmSync(join(dir, '.DS_Store'), { force: true })
      rmdirSync(dir)
    } catch {
      return false
    }
    removeIfEmptyDay(this.root(), dirname(dir))
    return true
  }

  /**
   * Windows keeps a folder locked for a moment after the program working in it
   * stopped: try again for a few seconds. true = removed. `free` = false once a new turn needs the folder.
   */
  async releaseSoon(dir: string, free: () => boolean = () => true, tries = 20, gapMs = 250): Promise<boolean> {
    for (let i = 0; i < tries; i++) {
      if (!free() || !this.isEmpty(dir)) return false
      if (this.release(dir)) return true
      await new Promise((r) => setTimeout(r, gapMs))
    }
    return false
  }

  /** remove(), retried while Windows still holds the folder (an engine that just stopped). */
  async removeSoon(dir: string, withFiles: boolean, tries = 20, gapMs = 250): Promise<{ removed: boolean; keptFiles: boolean }> {
    let r = { removed: false, keptFiles: false }
    for (let i = 0; i < tries; i++) {
      try {
        r = this.remove(dir, withFiles)
      } catch {
        r = { removed: false, keptFiles: false }
      }
      if (r.removed || r.keptFiles || !existsSync(dir)) return r
      await new Promise((res) => setTimeout(res, gapMs))
    }
    return r
  }

  /**
   * Chat deleted: its folder goes when it is empty or only holds Helm's save-point
   * data; with the user's files only when `withFiles`. Never outside the chats root.
   */
  remove(dir: string, withFiles: boolean): { removed: boolean; keptFiles: boolean } {
    this.reserved.delete(dir)
    this.save()
    const st = chatFolderState(this.root(), dir)
    if (!st.managed || !st.exists) return { removed: false, keptFiles: false }
    if (st.hasFiles && !withFiles) return { removed: false, keptFiles: true }
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    } catch {
      // Windows: git's read-only object files stop rmSync inside Electron; delete by hand.
      try {
        removeTree(dir)
      } catch {
        // still locked: removeSoon tries again
      }
    }
    removeIfEmptyDay(this.root(), dirname(dir))
    return { removed: !existsSync(dir), keptFiles: false }
  }

  /** Launch: empty chat folders and empty day folders go (reserved paths stay reserved). */
  sweep(): { removed: string[] } {
    const root = this.root()
    const removed: string[] = []
    for (const d of this.dayNames(root)) this.sweepDay(root, d, removed)
    return { removed }
  }

  /** sweep() a day folder at a time, giving the app a turn in between. Safe next to running chats: see madeNow. */
  async sweepSoon(): Promise<{ removed: string[] }> {
    const root = this.root()
    const removed: string[] = []
    for (const d of this.dayNames(root)) {
      this.sweepDay(root, d, removed)
      await new Promise((r) => setImmediate(r))
    }
    return { removed }
  }

  private dayNames(root: string): string[] {
    try {
      return readdirSync(root)
    } catch {
      return []
    }
  }

  private sweepDay(root: string, d: string, removed: string[]): void {
    const dayDir = join(root, d)
    if (!DAY.test(d) || !isDir(dayDir)) return
    for (const c of safeList(dayDir)) {
      const dir = join(dayDir, c)
      if (!this.madeNow.has(dir) && isDir(dir) && this.isEmpty(dir)) {
        try {
          rmSync(join(dir, '.DS_Store'), { force: true })
          rmdirSync(dir)
          removed.push(dir)
        } catch {
          // in use (Windows): next launch
        }
      }
    }
    if (removeIfEmptyDay(root, dayDir)) removed.push(dayDir)
  }
}

/** Delete a folder tree, making read-only files (git objects on Windows) writable first. */
function removeTree(dir: string): void {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) removeTree(p)
    else {
      try {
        chmodSync(p, 0o666)
      } catch {
        // gone or not ours: unlink reports it
      }
      unlinkSync(p)
    }
  }
  rmdirSync(dir)
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function removeIfEmptyDay(root: string, dayDir: string): boolean {
  const parts = under(root, dayDir)
  if (!parts || parts.length !== 1 || !DAY.test(parts[0]!)) return false
  const left = safeList(dayDir).filter((n) => n !== '.DS_Store')
  if (left.length) return false
  try {
    rmSync(join(dayDir, '.DS_Store'), { force: true })
    rmdirSync(dayDir)
    return true
  } catch {
    return false
  }
}

/** Claude Code keys its sessions by the folder: every character that is not a letter or digit becomes '-'. */
export function claudeProjectKey(dir: string): string {
  return dir.replace(/[^A-Za-z0-9]/g, '-')
}

export interface FolderMove {
  from: string
  to: string
}

/**
 * Move the old flat `<root>/<yyyy-mm-dd>-<slug>` folders into day folders. Returns
 * the moves (the renderer repoints its chats; the list is also appended to
 * `movesFile` so a later launch can still repoint). Claude session files are
 * copied (not moved) to the new key, so an old chat resumes in its new home.
 */
export function migrateFlatChatFolders(root: string, movesFile: string, claudeProjects = join(homedir(), '.claude', 'projects')): FolderMove[] {
  const moves: FolderMove[] = []
  for (const name of safeList(root)) {
    const m = OLD_FLAT.exec(name)
    const from = join(root, name)
    if (!m || !isDir(from)) continue
    const day = join(root, m[1]!)
    let to = join(day, m[2]!)
    for (let n = 2; existsSync(to); n++) to = join(day, `${m[2]}-${n}`)
    try {
      mkdirSync(day, { recursive: true })
      renameSync(from, to)
    } catch {
      continue // in use or not ours to move: leave it where it is (it still works)
    }
    moves.push({ from, to })
    copyClaudeSessions(claudeProjects, from, to)
  }
  if (moves.length) {
    let all: FolderMove[] = []
    try {
      all = JSON.parse(readFileSync(movesFile, 'utf8')) as FolderMove[]
    } catch {
      all = []
    }
    try {
      mkdirSync(dirname(movesFile), { recursive: true })
      writeFileSync(movesFile, JSON.stringify([...all, ...moves], null, 1))
    } catch {
      // the renderer still gets this launch's moves
    }
  }
  return moves
}

/** All moves ever made (for a renderer that missed one). */
export function readFolderMoves(movesFile: string): FolderMove[] {
  try {
    const v = JSON.parse(readFileSync(movesFile, 'utf8')) as unknown
    return Array.isArray(v) ? (v as FolderMove[]).filter((m) => typeof m?.from === 'string' && typeof m?.to === 'string') : []
  } catch {
    return []
  }
}

function copyClaudeSessions(projects: string, from: string, to: string): void {
  const src = join(projects, claudeProjectKey(from))
  const dst = join(projects, claudeProjectKey(to))
  if (!isDir(src)) return
  try {
    mkdirSync(dst, { recursive: true })
    for (const f of safeList(src)) {
      if (!f.endsWith('.jsonl')) continue
      const target = join(dst, f)
      if (!existsSync(target)) copyFileSync(join(src, f), target)
    }
  } catch {
    // the chat starts a fresh conversation in the worst case; its files are safe
  }
}
