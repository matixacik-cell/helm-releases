/**
 * Git save points + Undo for chat turns. Integration-owned, no Electron imports.
 *
 * Before each turn Helm photographs the chat's folder into a hidden git ref
 * (refs/helm/<chat>/<turn>-before), and again after it (...-after). The photo
 * is made with a TEMPORARY index file, so the user's branches, the user's staging area and
 * the user's working files are never touched. Ignored files (.gitignore) are not in
 * the photo and so are never undone either.
 *
 * Undo restores only the files that turn changed, and only those still exactly
 * as the turn left them. A file the user (or a later turn) changed since is left alone
 * and reported as skipped, so Undo can never destroy unrelated work.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmdirSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { deflateSync } from 'node:zlib'
import type { FileChange, WorkspaceInfo } from '@shared/engine'
import { runHelmTools } from './native-tools'
import { artifactChanges, artifactSizes, snapshotArtifacts } from './artifact-files'

const copy = promisify(copyFile)

/** Mac: Apple's git. Windows: Git for Windows from PATH (Helm adds Git's folders to it). */
export const GIT = process.platform === 'win32' ? 'git' : '/usr/bin/git'
/** Ids that become part of a ref name. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/
const HELM_MARK = 'helm-chat'

/** Identity for save-point commits, so the user's git config is never needed. */
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Tinihero',
  GIT_AUTHOR_EMAIL: 'helm@localhost',
  GIT_COMMITTER_NAME: 'Tinihero',
  GIT_COMMITTER_EMAIL: 'helm@localhost',
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0'
}

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...GIT_ENV, ...extra }
  // A stray GIT_DIR / GIT_WORK_TREE from the parent would point git somewhere else.
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_OBJECT_DIRECTORY']) if (!(k in extra)) delete env[k]
  return env
}

export interface GitResult {
  stdout: string
  code: number
}

export function git(cwd: string, args: string[], opts: { env?: Record<string, string>; input?: string; timeoutMs?: number } = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = execFile(
      GIT,
      ['-c', 'core.quotepath=off', ...args],
      { cwd, env: cleanEnv(opts.env), maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs ?? 60_000, encoding: 'utf8', windowsHide: true },
      (err, stdout) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0
        resolve({ stdout: stdout ?? '', code })
      }
    )
    if (opts.input !== undefined) child.stdin?.end(opts.input)
  })
}

async function gitOk(cwd: string, args: string[], opts: Parameters<typeof git>[2] = {}): Promise<string> {
  const r = await git(cwd, args, opts)
  if (r.code !== 0) throw new Error(`git ${args[0]} failed (${r.code})`)
  return r.stdout
}

/* ------------------------------------------------------------------ workspace */

export interface Repo {
  /** Top folder of the git repo (real path). */
  root: string
  /** The chat's folder relative to root ('.' = the whole repo). */
  spec: string
  /** Helm created this repo (a no-folder chat). */
  helmManaged: boolean
}

/** Where a folder's repository lives. Looked up once, then checked against the disk instead of asking git again. */
interface RepoPlace {
  root: string
  gitDir: string
  commonDir: string
  /** SHA-1 objects and loose refs: the formats Helm can write itself. */
  plain: boolean
  /** core.ignorecase: ignore rules match file names case-insensitively (the Mac and Windows default). */
  ignorecase: boolean
}

const places = new Map<string, RepoPlace>()

/** Finished looking in the cache? A folder that gained its own .git, or a repo that went away, is looked up again. */
function placeStillGood(dir: string, p: RepoPlace): boolean {
  if (!existsSync(p.gitDir)) return false
  return dir === p.root || !existsSync(join(dir, '.git'))
}

export async function repoPlace(dir: string): Promise<RepoPlace | null> {
  const known = places.get(dir)
  if (known && placeStillGood(dir, known)) return known
  places.delete(dir)
  const r = await git(dir, ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'])
  if (r.code !== 0) return null
  const [root, gitDir, common] = r.stdout.split(/\r?\n/)
  if (!root || !gitDir || !common) return null
  const commonDir = resolve(dir, common)
  let config = ''
  try {
    config = readFileSync(join(commonDir, 'config'), 'utf8')
  } catch {
    // no config to read: treated as not plain below
  }
  const plain = config !== '' && !/objectformat\s*=\s*sha256|refstorage\s*=\s*reftable/i.test(config) && !existsSync(join(commonDir, 'reftable'))
  const ignorecase = /^\s*ignorecase\s*=\s*true\s*$/im.test(config)
  const place = { root, gitDir, commonDir, plain, ignorecase }
  places.set(dir, place)
  return place
}

export async function findRepo(dir: string): Promise<Repo | null> {
  if (!existsSync(dir)) return null
  const place = await repoPlace(dir)
  if (!place) return null
  const real = realpathSync(dir)
  const rel = relative(place.root, real)
  if (rel.startsWith('..')) return null
  return { root: place.root, spec: rel === '' ? '.' : rel.split(sep).join('/'), helmManaged: existsSync(join(place.gitDir, HELM_MARK)) }
}

export async function workspaceInfo(dir: string): Promise<WorkspaceInfo> {
  if (!existsSync(dir)) return { exists: false, isRepo: false, helmManaged: false }
  const repo = await findRepo(dir)
  if (!repo) return { exists: true, isRepo: false, helmManaged: false }
  const sym = await git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'])
  let branch = sym.stdout.trim()
  if (!branch) branch = (await git(dir, ['rev-parse', '--short', 'HEAD'])).stdout.trim()
  return { exists: true, isRepo: true, helmManaged: repo.helmManaged, ...(branch ? { branch } : {}) }
}

/** A short folder-friendly slug from a chat title. */
export function slugify(title: string): string {
  const words = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\x00-\x7f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .slice(0, 5)
  let s = words.join('-').slice(0, 40).replace(/-+$/, '')
  if (!s) s = 'chat'
  return s
}

export function chatsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.HELM_CHATS_DIR || join(homedir(), 'Helm', 'Chats')
}

/** ~/Helm/Chats/<yyyy-mm-dd>-<slug>, git-initialised (so Undo works) and marked as Helm's. */
export async function createChatFolder(title: string, base = chatsRoot(), now = new Date()): Promise<string> {
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  await mkdir(base, { recursive: true })
  const stem = `${day}-${slugify(title)}`
  let dir = join(base, stem)
  for (let n = 2; existsSync(dir); n++) dir = join(base, `${stem}-${n}`)
  await mkdir(dir)
  await initChatRepo(dir)
  return dir
}

/** git-initialise a no-folder chat's folder and mark the repo as Helm's. */
export async function initChatRepo(dir: string): Promise<void> {
  await gitOk(dir, ['init', '-q', '-b', 'main'])
  const gitDir = (await gitOk(dir, ['rev-parse', '--absolute-git-dir'])).trim()
  writeFileSync(join(gitDir, HELM_MARK), 'This repo was created by Tinihero for a chat without a project folder.\n')
}

/** git's empty tree: the "before" of a no-folder chat's first turn with files. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/* ------------------------------------------------------------------ save points */

export const refName = (chatId: string, turnId: string, side: 'before' | 'after') => `refs/helm/${chatId}/${turnId}-${side}`

function assertIds(chatId: string, turnId?: string): void {
  if (!SAFE_ID.test(chatId) || (turnId !== undefined && !SAFE_ID.test(turnId))) throw new Error('bad chat or turn id')
}

/**
 * Photograph the folder (tracked + new, not ignored) into `ref`. Returns the
 * commit id. Uses a throwaway index seeded from the real one (for speed), so
 * the real index and the working files are untouched.
 */
export async function snapshot(repo: Repo, ref: string): Promise<string> {
  const tree = await snapshotTree(repo)
  return saveCommit(repo.root, tree, ref)
}

const OID = /^[0-9a-f]{40}$/

/** A save-point commit and its ref. Both are simple files in hidden refs, so no git process is needed. */
async function saveCommit(root: string, tree: string, ref: string): Promise<string> {
  const place = await repoPlace(root)
  if (place?.plain && OID.test(tree)) {
    try {
      return await writeCommitAndRef(place, tree, ref)
    } catch {
      // fall through to git
    }
  }
  const commit = (await gitOk(root, ['commit-tree', tree, '-m', `Tinihero save point ${ref}`])).trim()
  await gitOk(root, ['update-ref', ref, commit])
  return commit
}

async function writeAtomic(file: string, data: string | Buffer, mode?: number): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await writeFile(tmp, data, mode ? { mode } : {})
  await rename(tmp, file)
}

async function writeCommitAndRef(place: RepoPlace, tree: string, ref: string): Promise<string> {
  const who = `${GIT_ENV.GIT_AUTHOR_NAME} <${GIT_ENV.GIT_AUTHOR_EMAIL}> ${Math.floor(Date.now() / 1000)} +0000`
  const body = Buffer.from(`tree ${tree}\nauthor ${who}\ncommitter ${who}\n\nTinihero save point ${ref}\n`)
  const object = Buffer.concat([Buffer.from(`commit ${body.length}\0`), body])
  const oid = createHash('sha1').update(object).digest('hex')
  await writeAtomic(join(place.commonDir, 'objects', oid.slice(0, 2), oid.slice(2)), deflateSync(object), 0o444)
  await writeAtomic(join(place.commonDir, ...ref.split('/')), `${oid}\n`)
  return oid
}

/** Removes two save-point refs made this turn: loose files when they can be, else git does it. */
async function dropTurnRefs(root: string, refs: string[]): Promise<void> {
  const place = await repoPlace(root)
  for (const ref of refs) {
    try {
      if (!place?.plain) throw new Error('not plain')
      unlinkSync(join(place.commonDir, ...ref.split('/')))
    } catch {
      await git(root, ['update-ref', '-d', ref])
    }
  }
  if (place?.plain && refs[0]) {
    try {
      rmdirSync(dirname(join(place.commonDir, ...refs[0].split('/'))))
    } catch {
      // other turns' refs are still in there
    }
  }
}

/** Helm's own index file in a repo's .git: `git add -A` on it only re-reads files whose size or time changed. */
export const HELM_INDEX = 'helm-index'

/** One photo at a time per repo: two `git add` runs on the same index would fight over its lock. */
const snapshotQueues = new Map<string, Promise<unknown>>()
function oneAtATime<T>(key: string, job: () => Promise<T>): Promise<T> {
  const after = (snapshotQueues.get(key) ?? Promise.resolve()).then(job, job)
  snapshotQueues.set(key, after.catch(() => undefined))
  return after
}

/**
 * The folder as a git tree (tracked + new, not ignored). No ref, no commit, and never the user's own index.
 *
 * The index Helm uses is kept between photos (.git/helm-index, seeded from the user's once). A throwaway copy
 * of the user's index re-hashed every file the user's index did not know: a chat folder with a 1 GB toolchain in it
 * took 12 s per photo, before the turn, after it, and after every edit. Kept, the photo is a stat of
 * each file, about 0.3 s there.
 */
export async function snapshotTree(repo: Repo): Promise<string> {
  const place = await repoPlace(repo.root)
  return oneAtATime(place?.gitDir ?? repo.root, async () => {
    const realIndex = place ? join(place.gitDir, 'index') : (await gitOk(repo.root, ['rev-parse', '--path-format=absolute', '--git-path', 'index'])).trim()
    const kept = place ? join(place.gitDir, HELM_INDEX) : null
    const tmp = kept ? null : mkdtempSync(join(tmpdir(), 'helm-idx-'))
    const index = kept ?? join(tmp!, 'index')
    try {
      const attempt = async (seed: boolean): Promise<string> => {
        if (!seed) rmSync(index, { force: true })
        else if (!existsSync(index) && existsSync(realIndex)) {
          await copy(realIndex, index)
          // Keep its time: git spots a same-size edit made in the same second by comparing against it.
          const st = statSync(realIndex)
          utimesSync(index, st.atime, st.mtime)
        }
        // Helm's native tool: the walk on every core, git reading only the files that changed.
        if (seed && kept && place?.plain && !process.env.HELM_SNAPSHOT_GIT) {
          const native = (await runHelmTools(['git-snapshot', repo.root, repo.spec, join(place.commonDir, 'objects'), kept, '--git', GIT, ...(place.ignorecase ? ['--ignorecase'] : [])], undefined, { timeoutMs: 120_000 }))?.toString().trim()
          if (native && OID.test(native)) return native
        }
        const env = { GIT_INDEX_FILE: index }
        await gitOk(repo.root, ['add', '-A', '--', repo.spec], { env })
        if (place?.plain) {
          const native = (await runHelmTools(['git-write-tree', index, join(place.commonDir, 'objects')], undefined, { timeoutMs: 60_000 }))?.toString().trim()
          if (native && OID.test(native)) return native
        }
        return (await gitOk(repo.root, ['write-tree'], { env })).trim()
      }
      try {
        return await attempt(true)
      } catch {
        // A real index mid-merge cannot be written as a tree (or the kept one went bad): start from empty instead.
        return await attempt(false)
      }
    } finally {
      if (tmp) rmSync(tmp, { recursive: true, force: true })
    }
  })
}

/** Files that differ between two save points, inside the chat's folder. */
export async function changedFiles(repo: Repo, before: string, after: string): Promise<FileChange[]> {
  // One process for both: with -z, raw records (":mode mode id id S", path) come first, then the numstat ones.
  const raw = await gitOk(repo.root, ['diff', '--no-renames', '--no-ext-diff', '--raw', '--numstat', '-z', before, after, '--', repo.spec])
  const status = new Map<string, string>()
  const out: FileChange[] = []
  const parts = raw.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]!
    if (!rec) continue
    if (rec.startsWith(':')) {
      status.set(parts[++i]!, rec.slice(rec.lastIndexOf(' ') + 1))
      continue
    }
    const [a, d, ...rest] = rec.split('\t')
    const path = rest.join('\t')
    const s = status.get(path)
    const binary = a === '-'
    out.push({
      path,
      name: repo.spec === '.' ? path : path.slice(repo.spec.length + 1),
      status: s === 'A' ? 'added' : s === 'D' ? 'deleted' : 'modified',
      adds: binary ? 0 : Number(a),
      dels: binary ? 0 : Number(d),
      ...(binary ? { binary: true } : {})
    })
  }
  return out
}

async function resolveRef(repo: Repo, ref: string): Promise<string | null> {
  const r = await git(repo.root, ['rev-parse', '-q', '--verify', `${ref}^{commit}`])
  return r.code === 0 ? r.stdout.trim() : null
}

export interface TurnPoints {
  repo: Repo
  before: string
  after: string
}

export async function turnPoints(dir: string, chatId: string, turnId: string): Promise<TurnPoints> {
  assertIds(chatId, turnId)
  const repo = await findRepo(dir)
  if (!repo) throw new Error('This folder has no save points (it is not a git repo).')
  const both = await git(repo.root, ['rev-parse', `${refName(chatId, turnId, 'before')}^{commit}`, `${refName(chatId, turnId, 'after')}^{commit}`])
  const [before, after] = both.code === 0 ? both.stdout.split(/\r?\n/) : []
  if (!before || !after) throw new Error('Tinihero cannot find the save point for this turn.')
  return { repo, before, after }
}

/** The unified diff of one turn (optionally one file). */
export async function turnDiff(dir: string, chatId: string, turnId: string, path?: string): Promise<string> {
  const { repo, before, after } = await turnPoints(dir, chatId, turnId)
  const spec = path ? [path] : [repo.spec]
  if (path && !(repo.spec === '.' || path.startsWith(`${repo.spec}/`))) throw new Error('that file is outside this chat’s folder')
  return gitOk(repo.root, ['diff', '--no-renames', '--no-ext-diff', '--no-color', '-U3', before, after, '--', ...spec])
}

/* ------------------------------------------------------------------ undo */

export interface UndoPlan {
  /** Files Undo will put back (root-relative). */
  restore: FileChange[]
  /** Files changed again since this turn: Undo leaves them alone. */
  skip: FileChange[]
}

/** Blob id of the file as it is on disk now, or null if it is gone. */
async function currentBlob(root: string, path: string): Promise<string | null> {
  const abs = join(root, path)
  let st
  try {
    st = lstatSync(abs)
  } catch {
    return null
  }
  if (st.isSymbolicLink()) return (await gitOk(root, ['hash-object', '--stdin'], { input: readlinkSync(abs) })).trim()
  if (st.isDirectory()) return 'directory'
  return (await gitOk(root, ['hash-object', '--', path])).trim()
}

async function blobAt(root: string, commit: string, path: string): Promise<string | null> {
  const r = await git(root, ['rev-parse', '-q', '--verify', `${commit}:${path}`])
  return r.code === 0 ? r.stdout.trim() : null
}

export async function planUndo(dir: string, chatId: string, turnId: string): Promise<UndoPlan> {
  const { repo, before, after } = await turnPoints(dir, chatId, turnId)
  const files = await changedFiles(repo, before, after)
  const plan: UndoPlan = { restore: [], skip: [] }
  const [expected, now] = await Promise.all([blobsAt(repo.root, after, files), currentBlobs(repo.root, files)])
  files.forEach((f, i) => (expected[i] === now[i] ? plan.restore : plan.skip).push(f))
  return plan
}

const oneLine = (p: string) => !p.includes('\n')

/** The blob of each file in a commit: one process, however many files. */
async function blobsAt(root: string, commit: string, files: readonly FileChange[]): Promise<(string | null)[]> {
  if (files.length < 2 || !files.every((f) => oneLine(f.path))) return Promise.all(files.map((f) => blobAt(root, commit, f.path)))
  const r = await git(root, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: files.map((f) => `${commit}:${f.path}\n`).join('') })
  const lines = r.stdout.split(/\r?\n/)
  if (r.code !== 0) return Promise.all(files.map((f) => blobAt(root, commit, f.path)))
  return files.map((_, i) => (/ (blob|tree|commit)$/.test(lines[i] ?? '') ? lines[i]!.split(' ')[0]! : null))
}

/** The blob each file would be on disk now: one process for all the ordinary files. */
async function currentBlobs(root: string, files: readonly FileChange[]): Promise<(string | null)[]> {
  const out: (string | null | undefined)[] = files.map((f) => {
    let st
    try {
      st = lstatSync(join(root, f.path))
    } catch {
      return null
    }
    return st.isDirectory() ? 'directory' : st.isSymbolicLink() || !oneLine(f.path) ? undefined : ('file' as string)
  })
  const regular = files.map((f, i) => (out[i] === 'file' ? i : -1)).filter((i) => i >= 0)
  if (regular.length > 1) {
    const r = await git(root, ['hash-object', '--stdin-paths'], { input: regular.map((i) => `${files[i]!.path}\n`).join('') })
    const lines = r.stdout.split(/\r?\n/)
    if (r.code === 0 && regular.every((_, n) => OID.test(lines[n] ?? ''))) regular.forEach((i, n) => (out[i] = lines[n]!))
  }
  return Promise.all(out.map(async (v, i) => (v === 'file' || v === undefined ? currentBlob(root, files[i]!.path) : v)))
}

export interface UndoResult {
  restored: string[]
  skipped: string[]
}

/** Put back the files of one turn (see planUndo for which ones). */
export async function undoTurn(dir: string, chatId: string, turnId: string): Promise<UndoResult> {
  const { repo, before } = await turnPoints(dir, chatId, turnId)
  const plan = await planUndo(dir, chatId, turnId)
  const toCheckout = plan.restore.filter((f) => f.status !== 'added').map((f) => f.path)
  const toDelete = plan.restore.filter((f) => f.status === 'added').map((f) => f.path)

  if (toCheckout.length) {
    // Write the old versions through a throwaway index: the real index is never touched.
    const tmp = mkdtempSync(join(tmpdir(), 'helm-idx-'))
    try {
      const env = { GIT_INDEX_FILE: join(tmp, 'index') }
      await gitOk(repo.root, ['read-tree', before], { env })
      await gitOk(repo.root, ['checkout-index', '-f', '--', ...toCheckout], { env })
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
  const scope = join(repo.root, repo.spec === '.' ? '' : repo.spec)
  for (const p of toDelete) {
    const abs = join(repo.root, p)
    try {
      unlinkSync(abs)
    } catch {
      continue
    }
    // Tidy folders the turn created and that are now empty (never above the chat's folder).
    for (let d = dirname(abs); d.startsWith(scope) && d !== scope; d = dirname(d)) {
      try {
        if (readdirSync(d).length > 0) break
        rmdirSync(d)
      } catch {
        break
      }
    }
  }
  return { restored: plan.restore.map((f) => f.name), skipped: plan.skip.map((f) => f.name) }
}

/** Forget every save point of a chat (chat deleted). */
export async function dropChatRefs(dir: string, chatId: string): Promise<void> {
  assertIds(chatId)
  const repo = await findRepo(dir)
  if (!repo) return
  const refs = (await git(repo.root, ['for-each-ref', '--format=%(refname)', `refs/helm/${chatId}/`])).stdout.split('\n').filter(Boolean)
  for (const r of refs) await git(repo.root, ['update-ref', '-d', r])
}

/* ------------------------------------------------------------------ per-turn glue for ChatManager */

export interface TurnCheckpoint {
  chatId: string
  turnId: string
  repo: Repo | null
  before: string | null
  /** Why there is no save point (plain English), when there is none. */
  note?: string
  /**
   * A no-folder chat whose folder has no repo yet: the repo (and a save point from
   * "empty") is made at the end of the first turn that leaves a file.
   */
  lazyDir?: string
  plainFolder?: { dir: string; before: Awaited<ReturnType<typeof snapshotArtifacts>> }
}

let turnSeq = 0
export const newTurnId = (now = Date.now()) => `t${now.toString(36)}${(++turnSeq).toString(36)}`

export async function beginTurn(chatId: string, dir: string, opts: { lazy?: boolean } = {}): Promise<TurnCheckpoint> {
  assertIds(chatId)
  const turnId = newTurnId()
  try {
    if (opts.lazy && !existsSync(join(dir, '.git'))) return { chatId, turnId, repo: null, before: null, lazyDir: dir }
    const repo = await findRepo(dir)
    if (!repo) return {
      chatId, turnId, repo: null, before: null,
      plainFolder: { dir, before: await snapshotArtifacts(dir, generatedFolders) },
      note: 'No save point: this folder is not a git repo, so Tinihero cannot undo its changes.'
    }
    const before = await snapshot(repo, refName(chatId, turnId, 'before'))
    return { chatId, turnId, repo, before }
  } catch {
    return { chatId, turnId, repo: null, before: null, note: 'Tinihero could not make a save point for this turn.' }
  }
}

const generatedFolders = new Set(['node_modules', 'dist', '.next', 'build'])
const lockfiles = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb',
  'cargo.lock', 'gemfile.lock', 'composer.lock', 'poetry.lock', 'uv.lock', 'pipfile.lock',
  'deno.lock', 'flake.lock', 'mix.lock', 'packages.lock.json', 'package.resolved', 'podfile.lock'
])

/** Git's real index tells ignored files apart from tracked files in Helm's snapshot index. */
async function reportedTurnFiles(repo: Repo, files: readonly FileChange[]): Promise<FileChange[]> {
  const candidates = files.filter(({ path }) => {
    const parts = path.toLowerCase().split('/')
    return !lockfiles.has(parts.pop()!) && !parts.some((part) => generatedFolders.has(part))
  })
  if (!candidates.length) return candidates
  const result = await git(repo.root, ['check-ignore', '-z', '--stdin'], { input: candidates.map((file) => file.path + '\0').join('') })
  const ignored = new Set(result.stdout.split('\0'))
  return candidates.filter((file) => !ignored.has(file.path))
}

/**
 * What the running turn changed SO FAR (for the live "2 files changed +109 -1"
 * capsule). Writes git objects only: no ref, no commit, nothing of the user's touched.
 */
export async function peekTurn(cp: TurnCheckpoint): Promise<{ files: number; adds: number; dels: number } | null> {
  if (!cp.repo || !cp.before) return null
  try {
    const tree = await snapshotTree(cp.repo)
    const files = await reportedTurnFiles(cp.repo, await changedFiles(cp.repo, cp.before, tree))
    return files.reduce((t, f) => ({ files: t.files + 1, adds: t.adds + f.adds, dels: t.dels + f.dels }), { files: 0, adds: 0, dels: 0 })
  } catch {
    return null
  }
}

export async function endTurn(cp: TurnCheckpoint): Promise<{ files: FileChange[]; saved: boolean; note?: string }> {
  if (cp.lazyDir) {
    const dir = cp.lazyDir
    const has = existsSync(dir) && readdirSync(dir).some((n) => n !== '.DS_Store' && n !== '.git')
    if (!has) return { files: [], saved: false }
    try {
      // The first files: now the folder gets its repo, and this turn a save point from "empty".
      if (!existsSync(join(dir, '.git'))) await initChatRepo(dir)
      const repo = await findRepo(dir)
      if (!repo) return { files: [], saved: false }
      const beforeRef = refName(cp.chatId, cp.turnId, 'before')
      const before = await saveCommit(repo.root, EMPTY_TREE, beforeRef)
      return await endTurn({ chatId: cp.chatId, turnId: cp.turnId, repo, before })
    } catch {
      return { files: [], saved: false, note: 'Tinihero could not make a save point for this turn.' }
    }
  }
  if (cp.plainFolder) {
    const { dir, before } = cp.plainFolder
    const after = await snapshotArtifacts(dir, generatedFolders)
    return { files: artifactChanges(before, after), saved: false, ...(cp.note ? { note: cp.note } : {}) }
  }
  if (!cp.repo || !cp.before) return { files: [], saved: false, ...(cp.note ? { note: cp.note } : {}) }
  try {
    const after = await snapshot(cp.repo, refName(cp.chatId, cp.turnId, 'after'))
    const files = await changedFiles(cp.repo, cp.before, after)
    if (files.length === 0) {
      // Nothing changed: no need to keep this turn's photos.
      await dropTurnRefs(cp.repo.root, [refName(cp.chatId, cp.turnId, 'before'), refName(cp.chatId, cp.turnId, 'after')])
    }
    return { files: await artifactSizes(join(cp.repo.root, cp.repo.spec), await reportedTurnFiles(cp.repo, files)), saved: true }
  } catch {
    return { files: [], saved: false, note: 'Tinihero could not read what changed in this turn.' }
  }
}
