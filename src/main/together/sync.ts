/**
 * Git auto-sync for one shared project (kind 'git'). GitHub carries the code:
 *
 * - After a Helm turn that changed files: commit on the shared branch
 *   ("Morgan via Helm: <chat title>") and push.
 * - Every ~30 s while someone else is in (and on "Sync now", and right after a friend
 *   pushed): with no turn running, commit the user's own edits first ("Morgan: manual edits"; nothing
 *   is stashed), fetch, rebase onto the remote, push.
 * - A conflict: the rebase is undone (nothing lost), syncing stops ('conflict'); Resolve
 *   starts a Helm chat that merges it. Syncing picks up again once HEAD contains the remote.
 *
 * - Never shares a tool's leftovers (browser profiles, caches) or a flood of new files on its own
 *   (flood.ts): the flood waits for the user's answer, the rest still syncs. The same check runs on what
 *   is already saved but not sent, right before a push.
 * - A push gets a time limit from its size. One that fails, and fails again, says so in plain words
 *   and stays on screen while Helm tries again less and less often; pulling goes on meanwhile.
 *
 * Never force-pushes, never rewrites pushed history (only unpushed commits are rebased, or put
 * together again without the held files when the user says "Leave them out"), never touches another
 * branch, never commits or sends a secret (.env, keys, a file with a credential in it), tracked or
 * not (secrets.ts): the rest syncs, and what he staged of them stays staged.
 * Electron-free; the decisions are pure functions (planSync, shouldSync, integration),
 * the runner is tested against real scratch repos.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { heldSentence, sizeWords, type HeldFiles, type StuckPush, type SyncState } from '@shared/together'
import { isPrivate, leaveSecretsOut, parseRaw } from './secrets'
import { FLOOD_LIMITS, excludeLine, isJunk, profileRoots, pushLimitMs, splitFlood, under, whereWords, type Flood, type FloodLimits, type NewFile } from './flood'
import { GITHUB_MAX_FILE_BYTES, MAX_SHARED_FILE_BYTES, gitFirstLine, gitProblem, heldBack, runGit, type GitProblem, type GitResult, type GitRunner } from './git'

/** How often a shared project syncs while someone else is in. */
export const SYNC_INTERVAL_MS = 30_000

export type SyncReason = 'tick' | 'turn' | 'now' | 'nudge' | 'share'

/**
 * Should a sync run now? 'run' | 'wait' (a turn is running: its end syncs) | 'skip'.
 * Alone in the room, only "Sync now" and sharing sync (the user's work stays the user's until someone joins).
 */
export function shouldSync(x: { reason: SyncReason; othersPresent: boolean; turnRunning: boolean; state: SyncState }): 'run' | 'wait' | 'skip' {
  if (x.turnRunning) return x.reason === 'now' || x.reason === 'nudge' ? 'wait' : 'skip'
  if (x.reason === 'now' || x.reason === 'share') return 'run'
  if (x.state === 'conflict') return 'skip'
  return x.othersPresent ? 'run' : 'skip'
}

export interface RepoSnapshot {
  /** Current branch (null = detached). */
  branch: string | null
  /** A merge / rebase / cherry-pick is in progress. */
  midOperation: boolean
  unmerged: string[]
  /** Something to commit (tracked changes or shareable new files). */
  dirty: boolean
}

export type SyncPlan = { stop: 'wrong-branch' | 'conflict' } | { commit: boolean }

/** First decision of a sync: may it go on, and is there something to commit first? */
export function planSync(s: RepoSnapshot, branch: string): SyncPlan {
  if (s.branch !== branch) return { stop: 'wrong-branch' }
  if (s.midOperation || s.unmerged.length > 0) return { stop: 'conflict' }
  return { commit: s.dirty }
}

/** After fetching: how to bring the remote in. */
export function integration(ahead: number, behind: number): 'none' | 'fast-forward' | 'rebase' {
  if (behind <= 0) return 'none'
  return ahead > 0 ? 'rebase' : 'fast-forward'
}

/** Commit message: "Morgan via Helm: Make the header sticky", or "Morgan: manual edits". */
export function commitMessage(author: string, titles: string[]): string {
  const who = author.trim() || 'Someone'
  const clean = titles.map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean)
  if (clean.length === 0) return `${who}: manual edits`
  const last = clean[clean.length - 1]!
  const head = last.length > 60 ? `${last.slice(0, 59).trimEnd()}…` : last
  return `${who} via Tinihero: ${head}${clean.length > 1 ? ` (+${clean.length - 1} more)` : ''}`
}

export const MSG_ASK_OWNER = 'Ask the owner to add you on GitHub.'
export const MSG_SIGN_IN = 'GitHub sign-in needed. Press Try again and sign in with the account the owner added.'

/** The plain sentence for a failed fetch / push. */
export function problemMessage(p: GitProblem, stderr: string): { state: SyncState; message: string } {
  switch (p) {
    case 'sign-in':
      return { state: 'error', message: MSG_SIGN_IN }
    case 'permission':
      return { state: 'error', message: MSG_ASK_OWNER }
    case 'network':
      return { state: 'offline', message: 'Tinihero cannot reach GitHub right now. It tries again in a moment.' }
    default:
      return { state: 'error', message: `Sync stopped: ${gitFirstLine(stderr)}` }
  }
}

const listNames = (xs: string[]): string => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

export function conflictMessage(others: string[], files: string[]): string {
  const who = others.length ? listNames(others) : 'Your friend'
  const shown = files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '')
  return `${who} and you both changed ${shown || 'the same lines'}. Tinihero paused syncing until they are merged.`
}

/** The instruction for the Resolve chat. */
export function resolvePrompt(o: { branch: string; remote: string; files: string[]; others: string[] }): string {
  const who = o.others.length ? listNames(o.others) : 'My friend'
  return [
    `${who} and I both changed the same parts of this project, so Tinihero paused syncing.${o.files.length ? ` Conflicting files: ${o.files.join(', ')}.` : ''}`,
    'Please merge their work with mine:',
    `1. Run \`git fetch ${o.remote}\` and then \`git merge ${o.remote}/${o.branch}\`.`,
    "2. In every conflicted file keep both people's work where you can, and remove all the conflict markers (<<<<<<<, =======, >>>>>>>).",
    '3. `git add` the fixed files and finish with `git commit --no-edit`.',
    '4. Do not push, do not use --force and do not switch branches: Tinihero pushes when you are done.',
    'Then tell me in plain words what you kept from each side.'
  ].join('\n')
}

export interface SyncStatus {
  state: SyncState
  lastAt: number | null
  message?: string
  /** Files of the last conflict (Resolve tells the AI). */
  conflictFiles?: string[]
  /** New files waiting for the user's answer. */
  held?: HeldFiles
  /** A send that keeps failing. */
  stuck?: StuckPush
}

export interface GitSyncOptions {
  /** The repo's top folder. */
  root: string
  branch: string
  remote?: string
  git?: GitRunner
  now?: () => number
  /** The user's display name ("Morgan"), for commit messages. */
  author: () => string
  /** Names of the others in the room (for the conflict message). */
  others: () => string[]
  onStatus: (s: SyncStatus) => void
  /** Pushed new commits (the room hears "pushed" so the others pull at once). */
  onPushed?: () => void
  /** A sync brought in commits: who made them and which files. */
  onPulled?: (e: { by: string[]; files: string[] }) => void
  /** May a sync change files right now? false while a Helm turn runs in the folder: a queued sync, or a second fetch + rebase, then waits for the turn's end. */
  mayMove?: () => boolean
  /** Tests: smaller flood limits. */
  limits?: FloodLimits
  /** Tests: a push's time limit for a size (default `pushLimitMs`). */
  pushLimitMs?: (bytes: number) => number
}

/** `git status --porcelain=v2 --branch -z --untracked-files=all` */
export function parseStatus(out: string): { branch: string | null; tracked: string[]; unmerged: string[]; untracked: string[] } {
  let branch: string | null = null
  /** Tracked files that are not as they were last saved; of a rename both names. */
  const tracked: string[] = []
  const unmerged: string[] = []
  const untracked: string[] = []
  const records = out.split('\0')
  for (let i = 0; i < records.length; i++) {
    const r = records[i]!
    if (r.startsWith('# branch.head ')) {
      const name = r.slice('# branch.head '.length)
      branch = name === '(detached)' ? null : name
    } else if (r.startsWith('1 ')) {
      tracked.push(r.split(' ').slice(8).join(' '))
    } else if (r.startsWith('2 ')) {
      // A rename's old name is the next record.
      tracked.push(r.split(' ').slice(9).join(' '), records[++i] ?? '')
    } else if (r.startsWith('u ')) {
      const path = r.split(' ').slice(10).join(' ')
      tracked.push(path)
      unmerged.push(path)
    } else if (r.startsWith('? ')) {
      untracked.push(r.slice(2))
    }
  }
  return { branch, tracked, unmerged, untracked }
}

/** Changes not committed yet: tracked edits, new files to share, new files kept back. */
export interface LocalChanges {
  tracked: boolean
  /** Tracked files with a secret in them: their edits are never committed or sent. */
  heldTracked: string[]
  add: string[]
  /** Kept back without a question: secrets, installs, tool leftovers, single files too big for GitHub. */
  held: string[]
  /** Too many or too much at once: kept back until the user answers. */
  flood: Flood | null
}

/** "Kept .env and .taste-skill/ on this computer ...": folders by name, not their thousands of files. */
export function keptMessage(held: readonly string[]): string {
  const labels = [...new Set(held.map((f) => (f.includes('/') ? `${f.slice(0, f.indexOf('/'))}/` : f)))]
  if (labels.length === 0) return ''
  return `Kept ${labels.slice(0, 2).join(', ')}${labels.length > 2 ? ` and ${labels.length - 2} more` : ''} on this computer (private, a tool's leftovers, or too big to share).`
}

export type PushTrouble = 'slow' | 'too-big' | 'network' | 'other'

/** A send that will not go through, in plain words: how much, who is waiting, and why. */
export function stuckMessage(o: { bytes: number; others: string[]; why: PushTrouble; limitMs?: number; detail?: string }): string {
  const what = o.bytes >= 1024 ? sizeWords(o.bytes) : 'your changes'
  const who = o.others.length ? `${listNames(o.others)} ${o.others.length > 1 ? 'are' : 'is'} not` : 'Nobody is'
  const limit = o.limitMs ?? 60_000
  const took = limit < 60_000 ? `${Math.max(1, Math.round(limit / 1000))} s` : `${Math.round(limit / 60_000)} min`
  const why =
    o.why === 'slow'
      ? `It did not finish in ${took}.`
      : o.why === 'too-big'
        ? 'GitHub refuses a file over 100 MB.'
        : o.why === 'network'
          ? 'Tinihero cannot reach GitHub.'
          : `Git said: ${o.detail || 'git failed'}`
  return `Can't send ${what} to GitHub, so the share is stuck. ${who} getting your changes. ${why}`
}

/** A push this big says so while it runs (a plain "Syncing…" for minutes reads as broken). */
export const BIG_PUSH_BYTES = 5 * 1024 * 1024

/** After a failed send: wait 1, 2, 4, 8, then 15 minutes before Helm tries on its own again. */
export function retryWaitMs(tries: number): number {
  return Math.min(15 * 60_000, 60_000 * 2 ** Math.max(0, tries - 1))
}

interface Stuck {
  tries: number
  since: number
  bytes: number
  /** Helm does not try on its own before this (ms). */
  nextAt: number
  /** On screen yet? One short failure is retried quietly first. */
  shown: boolean
  message: string
}

export class GitSync {
  status: SyncStatus = { state: 'idle', lastAt: null }
  /** Titles of Helm turns whose changes are not committed yet. */
  private titles: string[] = []
  private running: Promise<SyncStatus> | null = null
  private queued: Promise<SyncStatus> | null = null
  private readonly git: GitRunner
  private readonly remote: string
  private readonly now: () => number
  private readonly limits: FloodLimits
  private identity: string[] | null = null
  private gitDir: string | null = null
  /** Folders the user said yes to: shared however much is in them. */
  private allowed: string[] = []
  /** New files held for the user's answer. */
  private floodNew: Flood | null = null
  /** The same, found inside saved changes that were not sent: no push until the user answers. */
  private floodSent: (Flood & { tooBig: boolean }) | null = null
  private stuck: Stuck | null = null
  /** The user's answer, applied at the start of the next sync. */
  private decision: 'share' | 'private' | null = null
  private pushing = false

  constructor(private readonly o: GitSyncOptions) {
    this.git = o.git ?? runGit
    this.remote = o.remote ?? 'origin'
    this.now = o.now ?? Date.now
    this.limits = o.limits ?? FLOOD_LIMITS
  }

  get branch(): string {
    return this.o.branch
  }

  /** A Helm turn changed files: its title labels the next commit. */
  noteTurn(title: string): void {
    const t = title.trim() || 'a task'
    if (this.titles[this.titles.length - 1] !== t) this.titles.push(t)
  }

  /** Resolves once no sync is running (a turn waits for this before it starts). */
  async idle(): Promise<void> {
    while (this.running || this.queued) await (this.queued ?? this.running)?.catch(() => undefined)
  }

  /** True while a sync the person asked for runs: only then may Git Credential Manager open its sign-in. */
  private interactive = false
  private nextInteractive = false

  get busy(): boolean {
    return this.running !== null
  }

  /** A sync is at a point where it may change files (commit, pull, rebase). Sending to GitHub changes none, however long it takes. */
  get moving(): boolean {
    return this.running !== null && !this.pushing
  }

  /** Run one sync. A call while one runs queues ONE more (calls coalesce). */
  run(opts: { interactive?: boolean } = {}): Promise<SyncStatus> {
    if (opts.interactive) this.nextInteractive = true
    if (this.queued) return this.queued
    if (this.running) {
      this.queued = this.running
        .catch(() => undefined)
        .then(() => {
          this.queued = null
          // A friend's "pushed" nudge arriving mid-sync must not re-run over a conflict: Resolve would find it "syncing".
          if (this.status.state === 'conflict' && !this.nextInteractive) return this.status
          // A turn started while the last sync was still sending: its end syncs.
          if (this.o.mayMove && !this.o.mayMove()) return this.status
          return this.start()
        })
      return this.queued
    }
    return this.start()
  }

  private start(): Promise<SyncStatus> {
    this.interactive = this.nextInteractive
    this.nextInteractive = false
    const p = this.once()
      .catch((err: unknown) => this.set({ state: 'error', message: `Sync stopped: ${err instanceof Error ? err.message : String(err)}` }))
      .finally(() => {
        this.interactive = false
        this.pushing = false
        if (this.running === p) this.running = null
      })
    this.running = p
    return p
  }

  /**
   * The user's answer to held files. true = share them (they go out however many they are); false = keep them on
   * this computer (hidden through git's own local ignore file, and taken out of saved changes that were not
   * sent yet). The next sync applies it; the card is gone at once.
   */
  decide(share: boolean): void {
    if (!this.floodSent && !this.floodNew) return
    this.decision = share ? 'share' : 'private'
    this.set({ state: 'syncing' })
  }

  /**
   * Sharing: the friend clones the branch, so it must be on GitHub. Pushes it only when
   * the remote does not have it yet (never commits anything, never touches other branches).
   */
  async publishBranch(): Promise<SyncStatus> {
    this.interactive = true
    try {
      return await this.publish()
    } finally {
      this.interactive = false
    }
  }

  private async publish(): Promise<SyncStatus> {
    const { branch } = this.o
    const r = await this.g(['ls-remote', '--heads', this.remote, `refs/heads/${branch}`], 60_000)
    if (!r.ok) return this.set(problemMessage(gitProblem(r.stderr), r.stderr))
    if (r.stdout.trim()) return this.status
    try {
      await this.leaveSecretsOut()
    } catch (err) {
      return this.set({ state: 'error', message: err instanceof Error ? err.message : String(err) })
    }
    const bytes = await this.diskUsage('HEAD')
    const limit = this.pushLimit(bytes)
    this.set({ state: 'syncing', ...(bytes >= BIG_PUSH_BYTES ? { message: `Sending ${sizeWords(bytes)} to GitHub. This can take a few minutes.` } : {}) })
    const p = await this.g(['push', '--no-verify', '--porcelain', this.remote, `refs/heads/${branch}:refs/heads/${branch}`], limit)
    if (!p.ok) {
      const text = `${p.stderr}\n${p.stdout}`
      const prob = p.timedOut ? 'slow' : gitProblem(text)
      if (prob === 'sign-in' || prob === 'permission' || prob === 'behind' || prob === 'missing-branch') return this.set(problemMessage(prob, text))
      if (prob === 'network') return this.set(problemMessage(prob, text))
      this.failed(prob, bytes, limit, text, true)
      return this.showStuck()
    }
    this.stuck = null
    await this.g(['update-ref', `refs/remotes/${this.remote}/${branch}`, 'HEAD'])
    return this.set({ state: 'idle', lastAt: this.now() })
  }

  /** Before every send: what is saved and not sent yet goes without its private files. true = something was left out. */
  private async leaveSecretsOut(): Promise<boolean> {
    return (await leaveSecretsOut({ cwd: this.o.root, git: this.git, remote: this.remote, now: this.now })).length > 0
  }

  /**
   * Rebase onto the remote; undone when it conflicts (`files`). Edits to files with a secret are not committed,
   * so git puts them aside meanwhile, and what was staged of them is staged again.
   */
  private async rebase(ref: string, secret: readonly string[]): Promise<{ ok: boolean; files: string[]; text: string }> {
    const staged = secret.length > 0 ? parseRaw((await this.g(['--literal-pathspecs', 'diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z', 'HEAD', '--', ...secret])).stdout) : []
    const r = await this.g(['rebase', '--no-verify', ...(secret.length > 0 ? ['--autostash'] : []), ref], 60_000)
    let files: string[] = []
    if (!r.ok) {
      files = (await this.g(['diff', '--name-only', '--diff-filter=U'])).stdout.split(/\r?\n/).filter(Boolean)
      await this.g(['rebase', '--abort'])
    }
    if (staged.length > 0) await this.g(['update-index', '--add', ...staged.flatMap((e) => ['--cacheinfo', `${e.mode},${e.sha},${e.path}`])])
    return { ok: r.ok, files, text: r.stderr || r.stdout }
  }

  /** The conflict is merged (by the Resolve chat or by hand): HEAD contains the remote, nothing half-done. */
  async resolved(): Promise<boolean> {
    const snap = await this.snapshot()
    if (snap.midOperation || snap.unmerged.length) return false
    const r = await this.git(this.o.root, ['merge-base', '--is-ancestor', `refs/remotes/${this.remote}/${this.o.branch}`, 'HEAD'])
    if (r.ok) return true
    // No remote ref at all: nothing to contain.
    const has = await this.git(this.o.root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${this.remote}/${this.o.branch}`])
    return !has.ok
  }

  private heldView(): HeldFiles | undefined {
    // The user answered: the card is gone while the answer is carried out.
    if (this.decision) return undefined
    const f = this.floodSent ?? this.floodNew
    if (!f) return undefined
    const committed = f === this.floodSent
    return { count: f.count, bytes: f.bytes, where: f.prefixes.slice(0, 3).map(whereWords), committed, ...(committed && this.floodSent!.tooBig ? { tooBig: true } : {}) }
  }

  private stuckView(): StuckPush | undefined {
    const s = this.stuck
    return s?.shown ? { bytes: s.bytes, tries: s.tries, since: s.since } : undefined
  }

  private set(next: { state: SyncState; lastAt?: number | null; message?: string; conflictFiles?: string[] }): SyncStatus {
    const { conflictFiles: _cf, message: _m, held: _h, stuck: _s, ...rest } = this.status
    const held = this.heldView()
    const stuck = this.stuckView()
    this.status = { ...rest, ...next, ...(held ? { held } : {}), ...(stuck ? { stuck } : {}) }
    this.o.onStatus(this.status)
    return this.status
  }

  private g(args: string[], timeoutMs?: number) {
    // A sign-in window waits for the person: give it time, only when they asked for this sync.
    const wait = this.interactive && timeoutMs ? Math.max(5 * 60_000, timeoutMs) : timeoutMs
    return this.git(this.o.root, args, { ...(wait ? { timeoutMs: wait } : {}), ...(this.interactive ? { interactive: true } : {}) })
  }

  async snapshot(): Promise<RepoSnapshot & { changes: LocalChanges }> {
    // One process for the branch, the unmerged files, tracked changes and new files.
    const r = await this.g(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'])
    const parsed = parseStatus(r.stdout)
    this.gitDir ??= (await this.g(['rev-parse', '--git-dir'])).stdout.trim()
    const gitDir = this.gitDir
    const abs = gitDir && !isAbsolute(gitDir) ? join(this.o.root, gitDir) : gitDir
    const midOperation = !!abs && ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some((f) => existsSync(join(abs, f)))
    const changes = this.sortNew(parsed.tracked.length > 0, parsed.untracked)
    const secret = parsed.tracked.filter((f) => isPrivate(this.o.root, f))
    if (secret.length > 0) {
      changes.heldTracked = secret
      changes.held.push(...secret)
      changes.tracked = parsed.tracked.length > secret.length
    }
    return { branch: parsed.branch, midOperation, unmerged: parsed.unmerged, dirty: changes.tracked || changes.add.length > 0, changes }
  }

  /** Tracked files that differ from the last commit and hold a secret. */
  private async trackedSecrets(): Promise<string[]> {
    const r = await this.g(['diff', '--name-only', '--no-renames', '-z', 'HEAD'])
    return r.stdout.split('\0').filter((f) => f && isPrivate(this.o.root, f))
  }

  /** New files: to share, kept back without a question (secrets, tool leftovers, very large files), or a flood that waits for the user's
* answer. */
  private sortNew(tracked: boolean, untracked: readonly string[]): LocalChanges {
    const held: string[] = []
    const fresh: NewFile[] = []
    const roots = profileRoots(untracked)
    for (const f of untracked) {
      if (heldBack(f) || isJunk(f, roots)) {
        held.push(f)
        continue
      }
      let size = 0
      try {
        size = statSync(join(this.o.root, f)).size
      } catch {
        // gone already
      }
      if (size > MAX_SHARED_FILE_BYTES) held.push(f)
      else fresh.push({ path: f, size })
    }
    const { share, flood } = splitFlood(fresh, this.allowed, this.limits)
    const add: string[] = []
    for (const f of share) (isPrivate(this.o.root, f) ? held : add).push(f)
    return { tracked, heldTracked: [], add, held, flood }
  }

  async localChanges(): Promise<LocalChanges> {
    return (await this.snapshot()).changes
  }

  private async commitAll(changes: LocalChanges): Promise<void> {
    // With a secret among the tracked files: everything but those. `--only` commits the named files and leaves the rest of the index as he staged it.
    const but = changes.heldTracked.length > 0 ? ['--', ':/', ...changes.heldTracked.map((f) => `:(top,exclude,literal)${f}`)] : []
    if (changes.tracked) await this.g(['add', '-u', ...but])
    for (let i = 0; i < changes.add.length; i += 200) await this.g(['add', '--', ...changes.add.slice(i, i + 200)])
    const staged = await this.g(['diff', '--cached', '--quiet', ...but])
    if (staged.ok) return
    const msg = commitMessage(this.o.author(), this.titles)
    const r = await this.g([...(await this.ident()), 'commit', '--no-verify', '-m', msg, ...(but.length ? ['--only', ...but] : [])])
    if (!r.ok) throw new Error(gitFirstLine(r.stderr || r.stdout))
    this.titles = []
  }

  /** A fresh git (Windows) has no name/email: commits then go out under the user's Helm name. */
  private async ident(): Promise<string[]> {
    if (this.identity) return this.identity
    const [name, email] = await Promise.all([this.g(['config', 'user.name']), this.g(['config', 'user.email'])])
    const author = this.o.author().trim() || 'Tinihero user'
    const slug = author.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'helm'
    this.identity = [
      ...(name.stdout.trim() ? [] : ['-c', `user.name=${author}`]),
      ...(email.stdout.trim() ? [] : ['-c', `user.email=${slug}@users.noreply.helm.local`])
    ]
    return this.identity
  }

  private async count(range: string): Promise<number> {
    const r = await this.g(['rev-list', '--count', range])
    return r.ok ? Number(r.stdout.trim()) || 0 : 0
  }

  private pushLimit(bytes: number): number {
    return (this.o.pushLimitMs ?? pushLimitMs)(bytes)
  }

  /** About how many bytes a push of this range sends (what the objects take on disk, packed). 0 = unknown (a git before 2.31). */
  private async diskUsage(range: string): Promise<number> {
    const r = await this.g(['rev-list', '--objects', '--disk-usage', range])
    return r.ok ? Number(r.stdout.trim()) || 0 : 0
  }

  /** What the saved, unsent changes would add on GitHub: the new files with their sizes, and about how much data in all. */
  private async outgoing(ref: string): Promise<{ added: NewFile[]; bytes: number }> {
    const names = await this.g(['diff', '--name-only', '--diff-filter=A', '-M', '-z', `${ref}...HEAD`])
    const paths = names.ok ? names.stdout.split('\0').filter(Boolean) : []
    const sizes = new Map<string, number>()
    if (paths.length > 0) {
      // A few files: ask for exactly those. Many: one listing of the whole tree (a command line has a length limit).
      const tree = await this.g(['ls-tree', '-r', '-l', '-z', 'HEAD', ...(paths.length <= 40 ? ['--', ...paths] : [])])
      for (const rec of tree.ok ? tree.stdout.split('\0') : []) {
        const tab = rec.indexOf('\t')
        if (tab < 0) continue
        const size = Number(rec.slice(0, tab).trim().split(/\s+/)[3])
        if (Number.isFinite(size)) sizes.set(rec.slice(tab + 1), size)
      }
    }
    const added = paths.map((path) => ({ path, size: sizes.get(path) ?? 0 }))
    const usage = await this.diskUsage(`${ref}..HEAD`)
    return { added, bytes: usage || added.reduce((n, f) => n + f.size, 0) }
  }

  /** The flood inside saved changes that were not sent (null = fine to send). Tool leftovers saved along with it are held too. */
  private judgeOutgoing(added: readonly NewFile[]): (Flood & { tooBig: boolean }) | null {
    const never = added.filter((f) => f.size > GITHUB_MAX_FILE_BYTES)
    const big = added.filter((f) => f.size > MAX_SHARED_FILE_BYTES && f.size <= GITHUB_MAX_FILE_BYTES && !this.allowed.some((a) => under(f.path, a)))
    const rest = added.filter((f) => f.size <= MAX_SHARED_FILE_BYTES)
    const { flood } = splitFlood(rest, this.allowed, this.limits)
    if (!flood && never.length === 0 && big.length === 0) return null
    const files = new Set<string>([...never, ...big].map((f) => f.path))
    for (const f of flood?.files ?? []) files.add(f)
    const roots = profileRoots(added.map((f) => f.path))
    for (const f of added) if (isJunk(f.path, roots)) files.add(f.path)
    const size = new Map(added.map((f) => [f.path, f.size]))
    let bytes = 0
    for (const f of files) bytes += size.get(f) ?? 0
    return { files: [...files], count: files.size, bytes, prefixes: [...never, ...big].map((f) => f.path).concat(flood?.prefixes ?? []), tooBig: !flood && big.length === 0 }
  }

  /** Carries out the user's answer to held files (see `decide`). */
  private async applyDecision(decision: 'share' | 'private', ref: string): Promise<void> {
    const flood = this.floodSent ?? this.floodNew
    if (!flood) return
    if (decision === 'share') {
      this.allowed.push(...flood.prefixes)
    } else {
      if (flood === this.floodSent) await this.leaveOut(ref, flood)
      await this.keepPrivate(flood)
    }
    if (flood === this.floodSent) this.floodSent = null
    else this.floodNew = null
    // What there is to send changed: try again now, not after the wait.
    this.stuck = null
  }

  /**
   * Takes files out of the saved changes that were NOT sent yet: those commits become one commit without
   * them. Nothing on GitHub is touched, the files stay on disk, and the old commits stay reachable under
   * refs/helm/together/ (nothing is lost).
   */
  private async leaveOut(ref: string, flood: Flood): Promise<void> {
    const head = (await this.g(['rev-parse', 'HEAD'])).stdout.trim()
    const base = (await this.g(['merge-base', ref, 'HEAD'])).stdout.trim()
    if (!head || !base || head === base) return
    const subjects = (await this.g(['log', '--format=%s', `${base}..HEAD`])).stdout.split(/\r?\n/).filter(Boolean)
    const kept = await this.g(['update-ref', `refs/helm/together/before-leave-out-${this.now()}`, head])
    if (!kept.ok) throw new Error(gitFirstLine(kept.stderr))
    const reset = await this.g(['reset', '--soft', base])
    if (!reset.ok) throw new Error(gitFirstLine(reset.stderr))
    for (let i = 0; i < flood.files.length; i += 200) await this.g(['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', ...flood.files.slice(i, i + 200)])
    const staged = await this.g(['diff', '--cached', '--quiet'])
    if (staged.ok) return // the held files were all there was
    const msg = `${subjects[0] ?? commitMessage(this.o.author(), [])}${subjects.length > 1 ? ` (+${subjects.length - 1} more)` : ''}`
    const r = await this.g([...(await this.ident()), 'commit', '--no-verify', '-m', msg])
    if (!r.ok) throw new Error(gitFirstLine(r.stderr || r.stdout))
  }

  /** "Keep private": git's own local ignore file (.git/info/exclude; never shared, never committed) hides them from now on. */
  private async keepPrivate(flood: Flood): Promise<void> {
    const lines: string[] = []
    for (const p of flood.prefixes) {
      if (p.endsWith('/')) lines.push(excludeLine(p))
      else for (const f of flood.files) if (under(f, p)) lines.push(excludeLine(f))
    }
    if (lines.length === 0) return
    const where = (await this.g(['rev-parse', '--git-path', 'info/exclude'])).stdout.trim()
    if (!where) return
    const file = isAbsolute(where) ? where : join(this.o.root, where)
    let text = ''
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      // no ignore file yet
    }
    const have = new Set(text.split(/\r?\n/))
    const add = lines.filter((l) => !have.has(l))
    if (add.length === 0) return
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}# Kept on this computer by Tinihero (Work together): too much to share at once\n${add.join('\n')}\n`)
  }

  /** A send failed. Counts it, sets when Helm tries next, and whether it is on screen yet. */
  private failed(why: PushTrouble, bytes: number, limitMs: number, text: string, showNow = false): void {
    const now = this.now()
    const tries = (this.stuck?.tries ?? 0) + 1
    // GitHub's own no, or a long send that ran out of time: trying again right away would only say the same.
    const shown = showNow || why === 'too-big' || (why === 'slow' && limitMs >= 2 * 60_000) || tries >= (why === 'network' ? 3 : 2)
    this.stuck = {
      tries,
      since: this.stuck?.since ?? now,
      bytes,
      nextAt: shown ? now + retryWaitMs(tries) : now,
      shown,
      message: stuckMessage({ bytes, others: this.o.others(), why, limitMs, detail: gitFirstLine(text) })
    }
  }

  private showStuck(): SyncStatus {
    return this.set({ state: 'error', message: this.stuck?.message ?? 'Sync failed' })
  }

  private async once(): Promise<SyncStatus> {
    const { branch } = this.o
    const ref = `refs/remotes/${this.remote}/${branch}`
    const decision = this.decision
    // A stuck or held share keeps its words on screen while Helm tries again on its own: no "Syncing…" in between.
    const quiet = !this.interactive && !decision && (!!this.stuck?.shown || !!this.floodSent)
    let snap = await this.snapshot()
    const plan = planSync(snap, branch)
    if ('stop' in plan) {
      if (plan.stop === 'wrong-branch') {
        return this.set({ state: 'error', message: `You are on ${snap.branch ?? 'no branch'}. Tinihero syncs ${branch} only: switch back to it to keep working together.` })
      }
      return this.set({ state: 'conflict', message: conflictMessage(this.o.others(), snap.unmerged), conflictFiles: snap.unmerged })
    }
    if (!quiet) this.set({ state: 'syncing' })
    if (decision) {
      try {
        await this.applyDecision(decision, ref)
      } finally {
        this.decision = null
      }
      snap = await this.snapshot()
    }
    this.floodNew = snap.changes.flood
    if (snap.dirty) await this.commitAll(snap.changes)

    let changedHere = snap.dirty
    for (let attempt = 0; attempt < 3; attempt++) {
      // A turn started while the first try was sending: its end syncs (a rebase under a running turn moves its files).
      if (attempt > 0 && this.o.mayMove && !this.o.mayMove()) break
      const f = await this.g(['fetch', '--no-tags', this.remote, `+refs/heads/${branch}:${ref}`], 60_000)
      let remoteMissing = false
      let known: number | null = null
      if (!f.ok) {
        const p = gitProblem(f.stderr)
        if (p !== 'missing-branch') return this.set(problemMessage(p, f.stderr))
        remoteMissing = true
      }
      if (!remoteMissing) {
        const counted = await this.g(['rev-list', '--left-right', '--count', `HEAD...${ref}`])
        const [aheadText, behindText] = counted.stdout.trim().split(/\s+/)
        const ahead = counted.ok ? Number(aheadText) || 0 : 0
        const behind = counted.ok ? Number(behindText) || 0 : 0
        const how = integration(ahead, behind)
        known = how === 'rebase' ? null : how === 'fast-forward' ? 0 : ahead
        if (behind > 0) changedHere = true
        let incoming: { by: string[]; files: string[] } | null = null
        let secret: string[] = []
        if (behind > 0) {
          const [names, changed, mine] = await Promise.all([this.g(['log', '--format=%an', `HEAD..${ref}`]), this.g(['diff', '--name-only', `HEAD...${ref}`]), this.trackedSecrets()])
          secret = mine
          incoming = { by: [...new Set(names.stdout.split(/\r?\n/).filter(Boolean))], files: changed.stdout.split(/\r?\n/).filter(Boolean) }
        }
        // The same private file changed on both sides: git would write over his.
        const clash = secret.filter((f) => incoming?.files.includes(f))
        if (clash.length > 0) return this.set({ state: 'conflict', message: conflictMessage(this.o.others(), clash), conflictFiles: clash })
        if (how === 'fast-forward') {
          const m = await this.g(['merge', '--ff-only', '--no-verify', ref])
          if (!m.ok) return this.set({ state: 'error', message: `Sync stopped: ${gitFirstLine(m.stderr || m.stdout)}` })
        } else if (how === 'rebase') {
          const rb = await this.rebase(ref, secret)
          if (!rb.ok) {
            if (rb.files.length === 0) return this.set({ state: 'error', message: `Sync stopped: ${gitFirstLine(rb.text)}` })
            return this.set({ state: 'conflict', message: conflictMessage(this.o.others(), rb.files), conflictFiles: rb.files })
          }
        }
        if (incoming?.files.length) this.o.onPulled?.(incoming)
      }
      const ahead = remoteMissing ? 1 : (known ?? (await this.count(`${ref}..HEAD`)))
      if (ahead <= 0) {
        // Nothing to send: nothing can be held in it or stuck.
        this.floodSent = null
        this.stuck = null
        break
      }
      let bytes = 0
      if (remoteMissing) {
        if (await this.leaveSecretsOut()) changedHere = true
        bytes = await this.diskUsage('HEAD')
      } else {
        // Look at what would go out BEFORE sending it: a flood saved earlier (by an older Helm, by hand, or by the AI's own git commit) stops here.
        // Beside the check for private files, which is always over before the send; when that took something out, look again.
        const look = this.outgoing(ref)
        const leftOut = await this.leaveSecretsOut().finally(() => look)
        if (leftOut) changedHere = true
        const out = leftOut ? await this.outgoing(ref) : await look
        bytes = out.bytes
        this.floodSent = this.judgeOutgoing(out.added)
        if (this.floodSent) return this.set({ state: 'error', message: heldSentence(this.heldView()!) })
      }
      // Still inside the wait after a failed send: pulling is done, the words stay, no new try yet.
      if (this.stuck?.shown && !this.interactive && this.now() < this.stuck.nextAt) return this.showStuck()
      const sent = await this.push(branch, bytes, quiet)
      if (sent === 'behind') {
        if (attempt < 2) continue // someone pushed in between (or at the same instant): fetch + rebase again
        return this.set(problemMessage('behind', 'Updates were rejected'))
      }
      if (sent !== 'ok') return sent
      // Keep the remote-tracking ref in step without another fetch.
      await this.g(['update-ref', ref, 'HEAD'])
      this.o.onPushed?.()
      break
    }
    // Nothing came in and nothing was committed: the new files are what the snapshot saw.
    const held = changedHere ? (await this.localChanges()).held : snap.changes.held
    const note = keptMessage(held)
    return this.set({ state: 'idle', lastAt: this.now(), ...(note ? { message: note } : {}) })
  }

  /** One send, with a time limit from its size and one quiet second try for a short one. 'ok', 'behind' (pull first), or the status that says what went wrong. */
  private async push(branch: string, bytes: number, quiet: boolean): Promise<'ok' | 'behind' | SyncStatus> {
    const limit = this.pushLimit(bytes)
    for (let n = 0; ; n++) {
      if (!quiet && bytes >= BIG_PUSH_BYTES) this.set({ state: 'syncing', message: n === 0 ? `Sending ${sizeWords(bytes)} to GitHub. This can take a few minutes.` : `Still sending ${sizeWords(bytes)} to GitHub (second try).` })
      this.pushing = true
      let p: GitResult
      try {
        p = await this.g(['push', '--no-verify', '--porcelain', this.remote, `refs/heads/${branch}:refs/heads/${branch}`], limit)
      } finally {
        this.pushing = false
      }
      if (p.ok) {
        this.stuck = null
        return 'ok'
      }
      const text = `${p.stderr}\n${p.stdout}`
      const prob: GitProblem | 'slow' = p.timedOut ? 'slow' : gitProblem(text)
      if (prob === 'behind') return 'behind'
      if (prob === 'sign-in' || prob === 'permission' || prob === 'missing-branch') return this.set(problemMessage(prob, text))
      this.failed(prob, bytes, limit, text)
      if (this.stuck?.shown) return this.showStuck()
      // Offline says so and tries again at the next sync; anything else gets one more try right now.
      if (prob === 'network') return this.set(problemMessage(prob, text))
      if (n > 0) return this.showStuck()
    }
  }
}
