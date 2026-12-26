/**
 * Private files never leave with a share: key files by name (`secretFile`) and any file with a credential
 * marker in it. A sync leaves them out of its commits (sync.ts, github-publish.ts); `leaveSecretsOut` is the
 * last gate before every upload, for what is already saved: by hand, by the AI's own git commit, or long ago.
 */
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { MAX_SHARED_FILE_BYTES, gitFirstLine, secretFile, type GitResult, type GitRunner } from './git'

/**
 * Keys with a shape of their own. Every file is read here, never with `git grep`: under LC_ALL=C that takes
 * seconds per megabyte with this list. Public web keys
 * (Google's AIza, signed tokens) are not in it: they belong in a site's code.
 */
const MARKERS = [
  '-----BEGIN ([A-Z]+ )*PRIVATE KEY( BLOCK)?-----',
  '(^|[^A-Za-z0-9_-])sk-(ant|proj|svcacct|admin|or-v1)-[A-Za-z0-9_-]{20,}',
  '(^|[^A-Za-z0-9_-])sk-[A-Za-z0-9]{32,}',
  '(^|[^A-Za-z0-9_])[sr]k_(live|test)_[A-Za-z0-9]{16,}',
  '(^|[^A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{36,}',
  '(^|[^A-Za-z0-9_])github_pat_[A-Za-z0-9_]{40,}',
  '(^|[^A-Za-z0-9_])glpat-[A-Za-z0-9_-]{20,}',
  '(^|[^A-Za-z0-9_])npm_[A-Za-z0-9]{36,}',
  '(^|[^A-Za-z0-9_])xox[abprs]-[A-Za-z0-9-]{20,}',
  '(^|[^A-Za-z0-9_])sb_secret_[A-Za-z0-9_-]{20,}',
  '(^|[^A-Za-z0-9])(AKIA|ASIA)[A-Z0-9]{16}([^A-Za-z0-9]|$)'
]
const MARKED = new RegExp(MARKERS.join('|'), 'm')

/** git's id of a content -> does it hold a key? The id is the content's hash, so an answer never changes. */
const byId = new Map<string, boolean>()
/** File on disk -> the answer, and the size and times it was given for. */
const byFile = new Map<string, { stamp: string; marked: boolean }>()
const MAX_REMEMBERED = 200_000
function remember<T>(memory: Map<string, T>, key: string, value: T): void {
  if (memory.size >= MAX_REMEMBERED) memory.clear()
  memory.set(key, value)
}

/** Must this file of the project stay on this computer? By its name, or by what is in it now. A file that is gone has nothing to hide. */
export function isPrivate(root: string, path: string): boolean {
  try {
    const file = join(root, path)
    const st = lstatSync(file, { bigint: true })
    if (secretFile(path)) return true
    if (!st.isFile() || st.size > MAX_SHARED_FILE_BYTES) return false
    const stamp = [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(' ')
    const known = byFile.get(file)
    if (known?.stamp === stamp) return known.marked
    const now = Date.now()
    const content = readFileSync(file)
    // Saved as it is, git gives it this id: `leaveSecretsOut` need not read it again.
    const id = createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex')
    const marked = byId.get(id) ?? MARKED.test(content.toString('latin1'))
    remember(byId, id, marked)
    // Written just now: the next write can have the same time on a coarse clock.
    if (Math.max(Number(st.mtimeMs), Number(st.ctimeMs)) < now - 3000) remember(byFile, file, { stamp, marked })
    else byFile.delete(file)
    return marked
  } catch {
    return false
  }
}

const PART = 1024 * 1024
/** Longer than any key's recognisable start. */
const OVERLAP = 4096

/**
 * Reads what `git cat-file --batch` prints for these ids, in parts, and finds the ones with a key in them.
 * Throws when git does not give exactly these files.
 */
export function keyFinder(ids: readonly string[]): { onData(chunk: Buffer): void; end(): Set<string> } {
  const marked = new Set<string>()
  let n = 0
  let head = ''
  /** Bytes of this file still to come, with the line end git adds. 0 = its first line comes next. */
  let left = 0
  let text = ''
  let cut = false
  return {
    onData(chunk) {
      for (let at = 0; at < chunk.length; ) {
        if (left === 0) {
          const end = chunk.indexOf(10, at)
          head += chunk.toString('latin1', at, end < 0 ? chunk.length : end)
          if (end < 0) return
          at = end + 1
          const m = /^([0-9a-f]+) blob (\d+)$/.exec(head)
          if (!m || m[1] !== ids[n]) throw new Error('git could not read a saved file')
          head = ''
          left = Number(m[2]) + 1
          continue
        }
        const part = chunk.subarray(at, at + left)
        at += part.length
        left -= part.length
        const id = ids[n]!
        if (!marked.has(id)) text += part.toString('latin1')
        if (left > 0 && text.length < PART) continue
        // A cut is no line start or end: the letter there stops `^` and `$`. The overlap holds what the cut splits.
        if (text && MARKED.test(`${cut ? 'A' : ''}${text}${left > 0 ? 'A' : ''}`)) marked.add(id)
        cut = left > 0
        text = cut && !marked.has(id) ? text.slice(-OVERLAP) : ''
        if (left === 0) n++
      }
    },
    end() {
      if (n !== ids.length || left > 0 || head) throw new Error('git could not read every saved file')
      return marked
    }
  }
}

export interface RawEntry {
  mode: string
  sha: string
  path: string
}

/** git's `--raw -z --no-abbrev` lines: what each path became (also a merge's lines, with one colon per parent). Deletions and submodules are left out. */
export function parseRaw(out: string): RawEntry[] {
  const entries: RawEntry[] = []
  const tokens = out.split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const head = /^\n*(:+)(.*)$/.exec(tokens[i]!)
    if (!head) continue
    const parents = head[1]!.length
    const f = head[2]!.split(' ')
    const [mode, sha, path] = [f[parents], f[2 * parents + 1], tokens[++i]]
    if (mode && sha && path && !/^0+$/.test(sha) && mode !== '160000') entries.push({ mode, sha, path })
  }
  return entries
}

const chunks = <T>(xs: readonly T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n))
const pair = (e: { sha: string; path: string }): string => `${e.sha} ${e.path}`

/**
 * Takes private files out of the commits GitHub does not have yet, and out of nothing else: the same commits
 * (author, date, words) without those files, or with the version they had before. Pushed history is never
 * touched, the files stay on disk, what he staged stays staged, and the old commits stay reachable under
 * refs/helm/together/. Returns the files left out. Throws when git cannot tell: then nothing may be sent.
 */
export async function leaveSecretsOut(o: { cwd: string; git: GitRunner; remote?: string; now?: () => number }): Promise<string[]> {
  const must = (r: GitResult): string => {
    if (!r.ok) throw new Error(`Tinihero could not check your changes for private files: ${gitFirstLine(r.stderr || r.stdout)}`)
    return r.stdout
  }
  let cwd = o.cwd
  const timeoutMs = 5 * 60_000
  const g = async (args: string[], env?: Record<string, string>) => must(await o.git(cwd, args, { timeoutMs, ...(env ? { env } : {}) }))
  const unsent = ['HEAD', '--not', `--remotes=${o.remote ?? 'origin'}`]

  const added = parseRaw(await g(['-c', 'log.showRoot=true', '-c', 'diff.relative=false', 'log', '--raw', '-c', '-z', '--no-abbrev', '--no-renames', '--format=', ...unsent]))
  const ids = [...new Set(added.filter((e) => !secretFile(e.path)).map((e) => e.sha))]
  const marked = new Set(ids.filter((id) => byId.get(id)))
  const unread = ids.filter((id) => !byId.has(id))
  if (unread.length > 0) {
    const finder = keyFinder(unread)
    must(await o.git(cwd, ['cat-file', '--batch'], { timeoutMs, stream: { input: `${unread.join('\n')}\n`, onData: finder.onData } }))
    const found = finder.end()
    for (const id of unread) remember(byId, id, found.has(id))
    for (const id of found) marked.add(id)
  }
  const bad = added.filter((e) => secretFile(e.path) || marked.has(e.sha))
  if (bad.length === 0) return []
  cwd = (await g(['rev-parse', '--show-toplevel'])).trim()
  const isBad = new Set(bad.map(pair))
  const paths = [...new Set(bad.map((e) => e.path))]

  const tree = async (commit: string, of: readonly string[]): Promise<RawEntry[]> => {
    const found: RawEntry[] = []
    for (const some of chunks(of, 200)) {
      for (const rec of (await g(['ls-tree', '-r', '-z', '--full-tree', commit, '--', ...some])).split('\0')) {
        const tab = rec.indexOf('\t')
        if (tab < 0) continue
        const [mode, , sha] = rec.slice(0, tab).split(' ')
        found.push({ mode: mode!, sha: sha!, path: rec.slice(tab + 1) })
      }
    }
    return found
  }

  const head = (await g(['rev-parse', 'HEAD'])).trim()
  const now = (o.now ?? Date.now)()
  // Its own index file: his is not touched while the commits are made again.
  const index = resolve(cwd, (await g(['rev-parse', '--git-path', `helm-share-index-${now}`])).trim())
  const env = { GIT_INDEX_FILE: index }
  const made = new Map<string, string>()
  try {
    for (const line of (await g(['rev-list', '--topo-order', '--reverse', '--parents', ...unsent])).split(/\r?\n/).filter(Boolean)) {
      const [commit, ...old] = line.split(' ') as [string, ...string[]]
      const parents = old.map((p) => made.get(p) ?? p)
      const drop = (await tree(commit, paths)).filter((e) => isBad.has(pair(e))).map((e) => e.path)
      if (drop.length === 0 && parents.every((p, i) => p === old[i])) continue
      let treeId = `${commit}^{tree}`
      if (drop.length > 0) {
        await g(['read-tree', commit], env)
        for (const some of chunks(drop, 200)) await g(['update-index', '--force-remove', '--', ...some], env)
        const before = parents[0] ? await tree(parents[0], drop) : []
        for (const some of chunks(before, 100)) await g(['update-index', '--add', ...some.flatMap((e) => ['--cacheinfo', `${e.mode},${e.sha},${e.path}`])], env)
        treeId = (await g(['write-tree'], env)).trim()
      }
      const [an, ae, ad, cn, ce, cd, ...words] = (await g(['log', '-1', '--format=%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%B', commit])).split('\0')
      const who = { GIT_AUTHOR_NAME: an!, GIT_AUTHOR_EMAIL: ae!, GIT_AUTHOR_DATE: ad!, GIT_COMMITTER_NAME: cn!, GIT_COMMITTER_EMAIL: ce!, GIT_COMMITTER_DATE: cd! }
      const id = await g(['commit-tree', treeId, ...parents.flatMap((p) => ['-p', p]), '-m', words.join('\0').trimEnd()], who)
      made.set(commit, id.trim())
    }
  } finally {
    rmSync(index, { force: true })
    rmSync(`${index}.lock`, { force: true })
  }
  const next = made.get(head)
  if (!next) return []

  // Saved and unchanged since: not in the project's next version either. Something he staged on top stays as it is.
  const was = new Set((await tree(head, paths)).map(pair))
  const still = new Set((await tree(next, paths)).map((e) => e.path))
  const staged = await g(['--literal-pathspecs', 'ls-files', '-s', '-z', '--', ...paths])
  const unstage = staged.split('\0').flatMap((rec) => {
    const [, sha] = rec.split(/[ \t]/)
    const path = rec.slice(rec.indexOf('\t') + 1)
    return sha && was.has(pair({ sha, path })) && !still.has(path) ? [path] : []
  })
  await g(['update-ref', `refs/helm/together/before-leave-out-${now}`, head])
  // Only when nobody committed in between.
  await g(['update-ref', 'HEAD', next, head])
  for (const some of chunks(unstage, 200)) await g(['update-index', '--force-remove', '--', ...some])
  return paths
}
