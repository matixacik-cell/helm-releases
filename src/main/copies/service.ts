/**
 * CopyService: the records of every chat's private copy, and the rules around
 * them (never two git jobs at once on one project, auto-clean, never dropping
 * work that was not brought back). Electron-free; tests give it scratch repos.
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { basename, resolve, sep } from 'node:path'
import {
  conflictFixMessage,
  MAX_COPIES,
  type BringBackPreview,
  type BringBackResult,
  type ChatCopyRef,
  type CopyInfo,
  type CreateCopyRequest,
  type CreateCopyResult
} from '@shared/copies'
import {
  bringBack,
  copyWork,
  createChatCopy,
  diffCopy,
  finishFix,
  folderSize,
  inMerge,
  previewBringBack,
  remakeChatCopy,
  removeChatCopy,
  worktreesRoot,
  saveEditsAndBringBack,
  startFix,
  type CopyPaths
} from './worktree'

export interface CopyRecord extends CopyPaths {
  chatId: string
  chatTitle: string
  createdAt: number
  broughtBackAt?: number
  fixFiles?: string[]
  unresolved?: string[]
  fixedAt?: number
  removedAt?: number
  chatGone?: boolean
}

export interface CopyServiceOptions {
  restore?: CopyRecord[]
  persist?: (all: CopyRecord[]) => void
  emit?: (id: string) => void
  /** Free a chat's brain before its folder goes (the next send resumes it). */
  parkChat?: (chatId: string) => Promise<void> | void
  root?: () => string
  maxCopies?: number
}

export class CopyService {
  private readonly records = new Map<string, CopyRecord>()
  private readonly running = new Set<string>()
  private readonly queues = new Map<string, Promise<unknown>>()
  /** A turn that just ended, still finishing its fix: readers wait, so the card never shows a half-done state. */
  private readonly finishing = new Map<string, Promise<void>>()

  constructor(private readonly o: CopyServiceOptions = {}) {
    for (const r of o.restore ?? []) this.records.set(r.id, r)
  }

  private get root(): string {
    return this.o.root?.() ?? worktreesRoot()
  }

  private save(id?: string): void {
    this.o.persist?.([...this.records.values()])
    if (id) this.o.emit?.(id)
  }

  /** One git job at a time per project (git's own locks would fail the second one). */
  private serial<T>(repoRoot: string, job: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(repoRoot) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(job)
    this.queues.set(repoRoot, next.catch(() => undefined))
    return next
  }

  private must(id: string): CopyRecord {
    const r = this.records.get(String(id))
    if (!r) throw new Error('That copy is gone.')
    return r
  }

  private alive(r: CopyRecord): boolean {
    return !r.removedAt && existsSync(r.path)
  }

  private async info(r: CopyRecord): Promise<CopyInfo> {
    await this.finishing.get(r.chatId)
    const base = {
      id: r.id,
      cwd: r.cwd,
      branch: r.branch,
      chatId: r.chatId,
      chatTitle: r.chatTitle,
      repoRoot: r.repoRoot,
      repoName: basename(r.repoRoot),
      createdAt: r.createdAt,
      ...(r.broughtBackAt ? { broughtBackAt: r.broughtBackAt } : {}),
      ...(r.chatGone ? { chatGone: true } : {}),
      ...(r.fixedAt ? { fixedAt: r.fixedAt } : {}),
      ...(r.fixFiles ? { fix: { files: r.fixFiles, ...(r.unresolved?.length ? { unresolved: r.unresolved } : {}) } } : {})
    }
    if (!this.alive(r)) return { ...base, status: 'removed', files: 0, adds: 0, dels: 0 }
    const w = await copyWork(r).catch(() => null)
    // If git cannot tell, assume there is work: nothing may be cleaned up on a guess.
    if (!w) return { ...base, status: 'not-yet', files: 0, adds: 0, dels: 0 }
    return { ...base, status: w.status, files: w.files, adds: w.adds, dels: w.dels, ...(w.target ? { target: w.target } : {}) }
  }

  async list(): Promise<CopyInfo[]> {
    const live = [...this.records.values()].filter((r) => !r.removedAt)
    const infos = await Promise.all(live.map((r) => this.info(r)))
    return infos.sort((a, b) => b.createdAt - a.createdAt)
  }

  async get(id: string): Promise<CopyInfo | null> {
    const r = this.records.get(String(id))
    return r ? this.info(r) : null
  }

  async size(id: string): Promise<number> {
    const r = this.must(id)
    return this.alive(r) ? folderSize(r.path) : 0
  }

  /** The project a path inside a copy belongs to, for things kept per workspace (knowledge bases). */
  workspaceOf(dir: string): string | undefined {
    const d = resolve(dir)
    for (const r of this.records.values()) {
      if (d === resolve(r.cwd)) return r.spec === '.' ? r.repoRoot : resolve(r.repoRoot, r.spec)
      if (d.startsWith(resolve(r.path) + sep)) return r.repoRoot
    }
    return undefined
  }

  async create(req: CreateCopyRequest): Promise<CreateCopyResult> {
    const id = `c_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    const paths = await createChatCopy({ id, dir: req.dir, title: req.title }, this.root)
    const rec: CopyRecord = { ...paths, chatId: req.chatId, chatTitle: req.title, createdAt: Date.now() }
    this.records.set(id, rec)
    this.save(id)
    const overLimit = await this.autoClean(id)
    return { id, cwd: rec.cwd, branch: rec.branch, ...(overLimit ? { overLimit } : {}) }
  }

  /**
   * Keep at most MAX_COPIES. Only copies with no work left go, oldest brought-back ones first,
   * and never one a running chat is in. Returns how many are left when work stands in the way.
   */
  private async autoClean(keepId: string): Promise<number> {
    const max = this.o.maxCopies ?? MAX_COPIES
    const count = () => [...this.records.values()].filter((r) => !r.removedAt).length
    if (count() <= max) return 0
    const infos = await this.list()
    const removable = (status: CopyInfo['status']) =>
      infos
        .filter((i) => i.status === status && i.id !== keepId && !this.running.has(i.chatId))
        .sort((a, b) => (a.broughtBackAt ?? a.createdAt) - (b.broughtBackAt ?? b.createdAt))
    for (const i of [...removable('brought-back'), ...removable('no-changes')]) {
      if (count() <= max) break
      await this.remove(i.id, false)
    }
    return count() > max ? count() : 0
  }

  async ensure(id: string): Promise<ChatCopyRef & { recreated: boolean }> {
    const r = this.must(id)
    if (this.alive(r)) return { id: r.id, cwd: r.cwd, branch: r.branch, recreated: false }
    const made = await this.serial(r.repoRoot, () => remakeChatCopy(r))
    const next: CopyRecord = { ...r, ...made }
    delete next.removedAt
    delete next.broughtBackAt
    delete next.fixFiles
    delete next.unresolved
    this.records.set(id, next)
    this.save(id)
    return { id: next.id, cwd: next.cwd, branch: next.branch, recreated: true }
  }

  async preview(id: string): Promise<BringBackPreview> {
    const r = this.must(id)
    if (r.fixFiles && this.alive(r) && (await inMerge(r))) {
      return { state: 'fixing', target: null, files: [], adds: 0, dels: 0, conflicts: r.unresolved ?? r.fixFiles, dirty: [] }
    }
    return this.serial(r.repoRoot, () => previewBringBack(r))
  }

  diff(id: string): Promise<string> {
    const r = this.must(id)
    return this.serial(r.repoRoot, () => diffCopy(r))
  }

  private settled(r: CopyRecord, res: BringBackResult): BringBackResult {
    if (res.ok) {
      r.broughtBackAt = Date.now()
      delete r.fixedAt
      this.save(r.id)
    }
    return res
  }

  private notBusy(r: CopyRecord): void {
    if (this.running.has(r.chatId)) throw new Error('This chat is still working. Wait for it to finish first.')
  }

  async bringBack(id: string): Promise<BringBackResult> {
    const r = this.must(id)
    this.notBusy(r)
    if (r.fixFiles && (await inMerge(r))) return { ok: false, ...(await this.preview(id)) }
    return this.settled(r, await this.serial(r.repoRoot, () => bringBack(r, r.chatTitle)))
  }

  async saveEdits(id: string): Promise<BringBackResult> {
    const r = this.must(id)
    this.notBusy(r)
    return this.settled(r, await this.serial(r.repoRoot, () => saveEditsAndBringBack(r, r.chatTitle)))
  }

  /** "Let Helm fix it": the merge starts in the copy; the screen sends the returned message as a turn. */
  async startFix(id: string): Promise<{ message: string; files: string[] }> {
    const r = this.must(id)
    this.notBusy(r)
    const preview = await previewBringBack(r)
    const target = preview.target
    if (!target) throw new Error(preview.reason ?? 'Your project is not on a branch.')
    const files = await this.serial(r.repoRoot, () => startFix(r, r.chatTitle, target))
    if (files.length === 0) {
      delete r.fixFiles
      this.save(id)
      return { message: '', files: [] }
    }
    r.fixFiles = files
    // Counts as unresolved until a turn clears it: a turn that never ran still leaves a Try again.
    r.unresolved = files
    this.save(id)
    return { message: conflictFixMessage(target, files), files }
  }

  onTurnStart(chatId: string): void {
    this.running.add(chatId)
  }

  /** A turn ended: finish a fix if the markers are gone, and tell the card to look again. */
  onTurnEnd(chatId: string): Promise<void> {
    this.running.delete(chatId)
    const job = this.finishTurn(chatId).finally(() => this.finishing.delete(chatId))
    this.finishing.set(chatId, job)
    return job
  }

  private async finishTurn(chatId: string): Promise<void> {
    for (const r of this.records.values()) {
      if (r.chatId !== chatId || r.removedAt) continue
      if (r.fixFiles && this.alive(r)) {
        const files = r.fixFiles
        const left = await this.serial(r.repoRoot, () => finishFix(r, files)).catch(() => files)
        if (left.length) r.unresolved = left
        else {
          delete r.fixFiles
          delete r.unresolved
          r.fixedAt = Date.now()
        }
      }
      this.save(r.id)
    }
  }

  async remove(id: string, force = false): Promise<void> {
    const r = this.must(id)
    this.notBusy(r)
    if (!force) {
      const info = await this.info(r)
      if (info.status === 'not-yet') throw new Error('This copy has work that was not brought back.')
    }
    await this.o.parkChat?.(r.chatId)
    await this.serial(r.repoRoot, () => removeChatCopy(r, r.chatId, this.root))
    r.removedAt = Date.now()
    delete r.fixFiles
    delete r.unresolved
    this.save(id)
  }

  /** The chat was deleted. Work that was not brought back stays until the user decides (Settings > Copies). */
  async release(id: string): Promise<{ kept: boolean }> {
    const r = this.records.get(String(id))
    if (!r) return { kept: false }
    const info = await this.info(r)
    if (info.status === 'not-yet') {
      r.chatGone = true
      this.save(id)
      return { kept: true }
    }
    if (info.status !== 'removed') await this.remove(id, false)
    this.records.delete(r.id)
    this.save()
    this.o.emit?.(r.id)
    return { kept: false }
  }
}
