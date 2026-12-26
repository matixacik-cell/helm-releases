/**
 * The git work behind "Own copy". Electron-free.
 *
 * A copy is a git worktree on its own helm/chat/<slug> branch, made from the user's
 * current HEAD under Helm's worktrees folder.
 *
 * Bring back = commit the copy's work on its own branch, then a normal merge
 * of that branch into whatever branch the user's project is on. Rules:
 * - Never forced. A conflict or the user's unsaved edits stop it BEFORE anything is
 *   written (git merge-tree answers that without touching a file).
 * - Before a merge or a removal, a hidden backup ref keeps what was there.
 * - Only helm/chat/* branches and refs/helm/* refs are created or deleted, and
 *   the user's git hooks never run.
 * - A conflict is resolved in the COPY, never in the user's project: the user's branch is
 *   merged into the copy, the brain removes the markers, Helm commits, and
 *   Bring back then merges clean.
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { mkdir, readdir, lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, relative, resolve, sep } from 'node:path'
import type { BringBackPreview, BringBackResult } from '@shared/copies'
import type { FileChange } from '@shared/engine'
import { changedFiles, dropChatRefs, findRepo, git, repoPlace, slugify, snapshot, snapshotTree, type Repo } from '../checkpoints'
import { helmHome } from '../helm-home'

export const BRANCH_PREFIX = 'helm/chat/'
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']
/** Backups older than this are dropped when another copy is removed (they hold disk space). */
const BACKUP_DAYS = 30

export function worktreesRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.HELM_WORKTREES_DIR || (join(homedir(), 'Helm', 'worktrees'))
}

/** The folder all private copies of one repo's chats live in. */
function worktreeGroup(repoRoot: string, root = worktreesRoot()): string {
  const hash = createHash('sha1').update(repoRoot).digest('hex').slice(0, 8)
  return join(root, `${basename(repoRoot).replace(/[^\w.-]+/g, '-') || 'repo'}-${hash}`)
}

export interface CopyPaths {
  id: string
  repoRoot: string
  /** The chat's folder relative to repoRoot ('.' = the whole repo). */
  spec: string
  path: string
  cwd: string
  branch: string
  /** The commit the copy started from. */
  base: string
}

async function run(cwd: string, args: string[], env?: Record<string, string>): Promise<string> {
  const r = await git(cwd, [...NO_HOOKS, ...args], env ? { env } : {})
  if (r.code !== 0) throw new Error(`git ${args[0]} failed (${r.code})`)
  return r.stdout
}

const refExists = async (cwd: string, ref: string) => (await git(cwd, ['rev-parse', '-q', '--verify', ref])).code === 0
const backupRef = (id: string, what: string, at: number) => `refs/helm/copies/${id}/${what}-${at}`
const copyRepo = (c: CopyPaths): Repo => ({ root: c.path, spec: '.', helmManaged: false })

/** The user's own git name, so commits on the user's branch are the user's. Falls back to Helm's identity. */
async function identity(cwd: string): Promise<Record<string, string>> {
  const name = (await git(cwd, ['config', 'user.name'])).stdout.trim()
  const email = (await git(cwd, ['config', 'user.email'])).stdout.trim()
  if (!name || !email) return {}
  return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email }
}

/** A branch and folder name nothing else uses: helm/chat/<slug>, then -2, -3... */
async function freeName(repoRoot: string, group: string, title: string): Promise<{ branch: string; path: string }> {
  const stem = slugify(title)
  for (let n = 1; n < 1000; n++) {
    const slug = n === 1 ? stem : `${stem}-${n}`
    const branch = `${BRANCH_PREFIX}${slug}`
    const path = join(group, `chat-${slug}`)
    if (!existsSync(path) && !(await refExists(repoRoot, `refs/heads/${branch}`))) return { branch, path }
  }
  throw new Error('Too many copies with that name.')
}

/** .env files git ignores do not come with a worktree, and a dev server needs them. Local copy only, never committed. */
async function copyEnvFiles(repoRoot: string, spec: string, copyTop: string): Promise<void> {
  for (const rel of spec === '.' ? ['.'] : ['.', spec]) {
    const from = join(repoRoot, rel)
    for (const name of readdirSync(from)) {
      if (!/^\.env(\..+)?$/.test(name)) continue
      const file = join(from, name)
      const dest = join(copyTop, rel, name)
      if (!lstatSync(file).isFile() || existsSync(dest)) continue
      const path = rel === '.' ? name : `${rel}/${name}`
      if ((await git(repoRoot, ['check-ignore', '-q', '--', path])).code === 0) copyFileSync(file, dest)
    }
  }
}

/** Make the private copy from the user's current HEAD. */
export async function createChatCopy(req: { id: string; dir: string; title: string }, root = worktreesRoot()): Promise<CopyPaths> {
  if (!SAFE_ID.test(req.id)) throw new Error('bad copy id')
  const repo = await findRepo(req.dir)
  if (!repo) throw new Error('This folder is not a git project, so Tinihero cannot make a private copy of it.')
  const head = await git(repo.root, ['rev-parse', '-q', '--verify', 'HEAD^{commit}'])
  if (head.code !== 0) throw new Error('This project has no commits yet, so there is nothing to copy. Make a first commit, or use Local.')
  const base = head.stdout.trim()
  const group = worktreeGroup(repo.root, root)
  await mkdir(group, { recursive: true })
  const { branch, path } = await freeName(repo.root, group, req.title)
  await run(repo.root, ['worktree', 'add', '--quiet', '-b', branch, path, base])
  await copyEnvFiles(repo.root, repo.spec, path).catch(() => undefined)
  return { id: req.id, repoRoot: repo.root, spec: repo.spec, path, cwd: repo.spec === '.' ? path : join(path, repo.spec), branch, base }
}

/** The folder is gone (auto-clean, or removed by hand): make it again at the same place, from the user's current
* HEAD. */
export async function remakeChatCopy(c: CopyPaths): Promise<CopyPaths> {
  if (!existsSync(c.repoRoot)) throw new Error('The project this copy came from is gone.')
  await git(c.repoRoot, ['worktree', 'prune'])
  const head = (await run(c.repoRoot, ['rev-parse', 'HEAD'])).trim()
  // A folder deleted by hand leaves its branch (and any commits) behind: keep using it.
  if (await refExists(c.repoRoot, `refs/heads/${c.branch}`)) {
    await run(c.repoRoot, ['worktree', 'add', '--quiet', c.path, c.branch])
  } else {
    await run(c.repoRoot, ['worktree', 'add', '--quiet', '-b', c.branch, c.path, head])
  }
  await copyEnvFiles(c.repoRoot, c.spec, c.path).catch(() => undefined)
  return { ...c, base: head }
}

interface CopyState {
  head: string
  /** Null when the user's project is not on a branch. */
  target: string | null
  tip: string
  tree: string
  tipTree: string
  files: FileChange[]
}

/** Where the copy stands against the user's project. Writes no file and no ref. */
async function stateOf(c: CopyPaths): Promise<CopyState> {
  const [head, branch] = (await run(c.repoRoot, ['rev-parse', 'HEAD', '--abbrev-ref', 'HEAD'])).trim().split(/\r?\n/) as [string, string | undefined]
  const [tip, tipTree] = (await run(c.path, ['rev-parse', 'HEAD', 'HEAD^{tree}'])).trim().split(/\r?\n/) as [string, string]
  const tree = await snapshotTree(copyRepo(c))
  const mergeBase = head === tip ? head : (await run(c.repoRoot, ['merge-base', head, tip])).trim()
  return { head, target: !branch || branch === 'HEAD' ? null : branch, tip, tree, tipTree, files: await changedFiles(copyRepo(c), mergeBase, tree) }
}

/** The commit that holds the copy as it is right now (its tip, or a throwaway one on top for unsaved work). */
async function currentCommit(c: CopyPaths, s: CopyState): Promise<string> {
  if (s.tree === s.tipTree) return s.tip
  return (await run(c.path, ['commit-tree', s.tree, '-p', s.tip, '-m', 'Tinihero preview'])).trim()
}

/** Is the user's project in the middle of something git would refuse to merge into? */
async function busyReason(repoRoot: string): Promise<string | null> {
  const place = await repoPlace(repoRoot)
  if (!place) return null
  if (existsSync(join(place.gitDir, 'MERGE_HEAD'))) return 'Your project is in the middle of a merge. Finish or cancel that first.'
  if (['rebase-merge', 'rebase-apply'].some((d) => existsSync(join(place.gitDir, d)))) return 'Your project is in the middle of a rebase. Finish or cancel that first.'
  return null
}

/** The user's uncommitted and untracked files (paths from the repo's top). */
async function dirtyFiles(repoRoot: string): Promise<string[]> {
  const out = await run(repoRoot, ['status', '--porcelain', '-z', '--no-renames'])
  return out.split('\0').filter(Boolean).map((rec) => rec.slice(3))
}

const sumOf = (files: FileChange[]) => ({ adds: files.reduce((n, f) => n + f.adds, 0), dels: files.reduce((n, f) => n + f.dels, 0) })

/** What Bring back would do right now. Touches nothing. */
export async function previewBringBack(c: CopyPaths): Promise<BringBackPreview> {
  const s = await stateOf(c)
  const base = { target: s.target, files: s.files, ...sumOf(s.files), conflicts: [] as string[], dirty: [] as string[] }
  if (s.files.length === 0) return { ...base, state: 'empty' }
  if (!s.target) return { ...base, state: 'blocked', reason: 'Your project is not on a branch right now (a "detached HEAD"), so there is nothing to bring the changes into. Switch to a branch first.' }
  const busy = await busyReason(c.repoRoot)
  if (busy) return { ...base, state: 'blocked', reason: busy }
  const theirs = await currentCommit(c, s)
  const merged = await git(c.repoRoot, ['merge-tree', '--write-tree', '--name-only', s.head, theirs])
  const lines = merged.stdout.split('\n')
  if (merged.code === 1) {
    const end = lines.indexOf('', 1)
    return { ...base, state: 'conflict', conflicts: lines.slice(1, end < 0 ? undefined : end).filter(Boolean) }
  }
  if (merged.code !== 0) return { ...base, state: 'blocked', reason: 'Tinihero could not work out how these changes fit together. Nothing was changed.' }
  const touched = (await run(c.repoRoot, ['diff', '--no-renames', '--name-only', '-z', s.head, lines[0] ?? s.head])).split('\0').filter(Boolean)
  const mine = new Set(await dirtyFiles(c.repoRoot))
  const dirty = touched.filter((f) => mine.has(f))
  if (dirty.length) return { ...base, state: 'dirty', dirty }
  return { ...base, state: 'ready' }
}

/** Everything Bring back would bring, as a unified diff. */
export async function diffCopy(c: CopyPaths): Promise<string> {
  const s = await stateOf(c)
  const mergeBase = (await run(c.repoRoot, ['merge-base', s.head, s.tip])).trim()
  return run(c.path, ['diff', '--no-renames', '--no-ext-diff', '--no-color', '-U3', mergeBase, s.tree])
}

export type CopyWork = { status: 'not-yet' | 'brought-back' | 'no-changes'; files: number; adds: number; dels: number; target: string | null }

/** The copy's status, always worked out from git (never a stored flag). */
export async function copyWork(c: CopyPaths): Promise<CopyWork> {
  const s = await stateOf(c)
  if (s.files.length > 0) return { status: 'not-yet', files: s.files.length, ...sumOf(s.files), target: s.target }
  // Nothing differs from where it meets the user's history: either it never changed, or all of it is in a branch of the user's.
  const refs = (await run(c.repoRoot, ['for-each-ref', `--contains=${s.tip}`, '--format=%(refname)', 'refs/heads/'])).split('\n').filter(Boolean)
  const inHis = refs.some((r) => !r.startsWith('refs/heads/helm/'))
  return { status: inHis && s.tip !== c.base ? 'brought-back' : 'no-changes', files: 0, adds: 0, dels: 0, target: s.target }
}

/** A photo of the user's project (uncommitted edits too) and of its branch, in hidden refs. */
async function backupProject(c: CopyPaths, at: number): Promise<void> {
  await snapshot({ root: c.repoRoot, spec: '.', helmManaged: false }, backupRef(c.id, 'project', at))
  await run(c.repoRoot, ['update-ref', backupRef(c.id, 'head', at), 'HEAD'])
}

/** Save the copy's work as a commit on its own branch. */
async function commitCopy(c: CopyPaths, message: string, env: Record<string, string>): Promise<void> {
  const dirty = await run(c.path, ['status', '--porcelain', '-z'])
  if (dirty.length === 0) return
  await run(c.path, ['add', '-A'])
  await run(c.path, ['commit', '-q', '--no-verify', '-m', message], env)
}

/** Merge the copy into the user's current branch. Anything but a clean, safe merge returns without changing a thing.
* */
export async function bringBack(c: CopyPaths, title: string, now = Date.now()): Promise<BringBackResult> {
  const p = await previewBringBack(c)
  if (p.state !== 'ready') return { ok: false, ...p }
  const env = await identity(c.repoRoot)
  await backupProject(c, now)
  await commitCopy(c, `Tinihero: ${title}`, env)
  const merge = await git(c.repoRoot, [...NO_HOOKS, 'merge', '--no-ff', '--no-edit', '-m', `Bring back from Tinihero: ${title}`, c.branch], { env })
  if (merge.code !== 0) {
    if (await refExists(c.repoRoot, 'MERGE_HEAD')) await git(c.repoRoot, ['merge', '--abort'])
    return { ok: false, ...p, state: 'blocked', reason: 'Git stopped the merge, so your project was left as it was.' }
  }
  return { ok: true, target: p.target ?? '', files: p.files.length }
}

/** Commit only the user's files that are in the way, on the user's current branch (the user's click), then bring
* back. */
export async function saveEditsAndBringBack(c: CopyPaths, title: string, now = Date.now()): Promise<BringBackResult> {
  const p = await previewBringBack(c)
  if (p.state !== 'dirty') return p.state === 'ready' ? bringBack(c, title, now) : { ok: false, ...p }
  const env = await identity(c.repoRoot)
  await backupProject(c, now)
  await run(c.repoRoot, ['add', '--', ...p.dirty])
  await run(c.repoRoot, ['commit', '-q', '--no-verify', '-m', 'Saved before bringing back changes from Tinihero', '--', ...p.dirty], env)
  return bringBack(c, title, now + 1)
}

/** Files the merge left unresolved, seen from the copy. */
const unmerged = async (c: CopyPaths) => (await run(c.path, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean)

export const inMerge = (c: CopyPaths) => refExists(c.path, 'MERGE_HEAD')

/**
 * Start the fix: merge the user's branch into the COPY, leaving the conflict markers
 * there for the brain. The user's project is not touched. [] = it merged clean after all.
 */
export async function startFix(c: CopyPaths, title: string, target: string): Promise<string[]> {
  if (await inMerge(c)) return unmerged(c)
  const env = await identity(c.repoRoot)
  await commitCopy(c, `Tinihero: ${title}`, env)
  const r = await git(c.path, [...NO_HOOKS, 'merge', '--no-ff', '--no-commit', target], { env })
  if (r.code === 0) {
    if (await inMerge(c)) await run(c.path, ['commit', '-q', '--no-verify', '--no-edit'], env)
    return []
  }
  return unmerged(c)
}

/** Does this file still have conflict markers? */
function hasMarkers(file: string): boolean {
  try {
    const text = readFileSync(file)
    if (text.subarray(0, 8000).includes(0)) return false
    return /^(<<<<<<<|>>>>>>>) /m.test(text.toString('utf8'))
  } catch {
    return false
  }
}

/** After the fix turn: finish the merge if every marker is gone. Returns the files still marked. */
export async function finishFix(c: CopyPaths, files: string[], now = Date.now()): Promise<string[]> {
  if (!(await inMerge(c))) return []
  const unresolved = files.filter((f) => hasMarkers(join(c.path, f)))
  if (unresolved.length) return unresolved
  const env = await identity(c.repoRoot)
  await run(c.path, ['add', '-A'])
  await run(c.path, ['commit', '-q', '--no-verify', '--no-edit'], env)
  await git(c.repoRoot, ['update-ref', backupRef(c.id, 'fixed', now), c.branch])
  return []
}

/** Drop backups past their age so hidden refs do not keep disk space forever. */
async function pruneBackups(repoRoot: string, now: number): Promise<void> {
  const refs = (await git(repoRoot, ['for-each-ref', '--format=%(refname)', 'refs/helm/copies/'])).stdout.split('\n').filter(Boolean)
  const cutoff = now - BACKUP_DAYS * 86_400_000
  for (const r of refs) {
    const at = Number(/-(\d+)$/.exec(r)?.[1] ?? now)
    if (at < cutoff) await git(repoRoot, ['update-ref', '-d', r])
  }
}

/** Delete the copy and its branch, keeping a backup ref of what it held. Only helm/chat/* branches are ever deleted. */
export async function removeChatCopy(c: CopyPaths, chatId: string, root = worktreesRoot(), now = Date.now()): Promise<void> {
  if (!SAFE_ID.test(c.id) || !c.branch.startsWith(BRANCH_PREFIX)) throw new Error('not a chat copy')
  if (existsSync(c.repoRoot)) {
    if (existsSync(c.path)) {
      await snapshot(copyRepo(c), backupRef(c.id, 'files', now)).catch(() => undefined)
    }
    if (await refExists(c.repoRoot, `refs/heads/${c.branch}`)) await git(c.repoRoot, ['update-ref', backupRef(c.id, 'tip', now), `refs/heads/${c.branch}`])
    await git(c.repoRoot, ['worktree', 'remove', '--force', c.path])
    await git(c.repoRoot, ['branch', '-D', c.branch])
    await dropChatRefs(c.repoRoot, chatId).catch(() => undefined)
    await git(c.repoRoot, ['worktree', 'prune'])
    await pruneBackups(c.repoRoot, now).catch(() => undefined)
  }
  // Belt and braces: only ever delete inside Helm's own worktrees folder.
  const rel = relative(resolve(root), resolve(c.path))
  if (existsSync(c.path) && rel && !rel.startsWith('..') && rel.split(sep).length === 2) rmSync(c.path, { recursive: true, force: true })
}

/** Bytes in a folder (skips nothing: node_modules is the point of showing this). */
export async function folderSize(dir: string): Promise<number> {
  let total = 0
  const walk = async (d: string): Promise<void> => {
    const entries = await readdir(d, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      const p = join(d, e.name)
      if (e.isDirectory()) await walk(p)
      else total += await lstat(p).then((s) => s.size, () => 0)
    }
  }
  await walk(dir)
  return total
}
