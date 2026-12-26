/**
 * "Put it on GitHub (private)": a folder with no GitHub repo gets one, through the user's own
 * `gh` command-line tool and its own sign-in. Helm never sees or stores a token. A folder with no
 * history gets a first commit, and secrets, installs and huge files stay out of it (`heldBack`, secrets.ts);
 * a folder with history is sent without the private files in it.
 */
import { execFile } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { childPath } from '../platform'
import { isPrivate, leaveSecretsOut } from './secrets'
import { MAX_SHARED_FILE_BYTES, gitEnv, gitFirstLine, heldBack, type GitResult, type GitRunner } from './git'

export type GhRunner = (cwd: string, args: string[]) => Promise<GitResult>
export type GithubStatus = 'ready' | 'no-gh' | 'signed-out'

export const GH_MISSING = 'HELM_GH_MISSING'

/** gh: the test override, then PATH (Homebrew included on a Mac), then where its Windows installer puts it. */
export function findGh(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform, exists: (p: string) => boolean = existsSync): string | null {
  if (env.HELM_GH_PATH) return env.HELM_GH_PATH
  const win = platform === 'win32'
  const dirs = childPath(env, win ? 'win32' : 'darwin').split(win ? ';' : ':')
  if (win) dirs.push(...[env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean).map((d) => win32.join(d!, 'GitHub CLI')))
  for (const d of dirs) {
    if (!d) continue
    const candidate = win ? win32.join(d, 'gh.exe') : join(d, 'gh')
    if (exists(candidate)) return candidate
  }
  return null
}

export const runGh: GhRunner = (cwd, args) =>
  new Promise((resolve) => {
    const bin = findGh()
    if (!bin) return resolve({ ok: false, stdout: '', stderr: GH_MISSING })
    const env = { ...gitEnv(process.env, true), PATH: childPath(), GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }
    execFile(bin, args, { cwd, env, timeout: 5 * 60_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => resolve({ ok: err === null, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }))
  })

export async function githubStatus(gh: GhRunner, cwd: string): Promise<GithubStatus> {
  const r = await gh(cwd, ['auth', 'status'])
  if (r.ok) return 'ready'
  return r.stderr === GH_MISSING ? 'no-gh' : 'signed-out'
}

/** A repo name GitHub accepts, from a folder's name. */
export function repoNameFor(folder: string): string {
  return (
    (folder.split(/[\\/]/).filter(Boolean).pop() ?? '')
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '') || 'helm-project'
  )
}

export async function publishToGitHub(o: { workspace: string; git: GitRunner; gh: GhRunner; authorName: string; onStep: (step: string) => void }): Promise<{ held: string[] }> {
  const { workspace, git, gh } = o
  o.onStep('Getting your folder ready')
  if (!(await git(workspace, ['rev-parse', '--show-toplevel'])).ok) {
    const init = await git(workspace, ['init', '-b', 'main'])
    if (!init.ok) throw new Error(`Tinihero could not start a git project here: ${gitFirstLine(init.stderr)}`)
  }
  const held: string[] = []
  if (!(await git(workspace, ['rev-parse', '--verify', '--quiet', 'HEAD'])).ok) {
    const listed = await git(workspace, ['ls-files', '--others', '--exclude-standard', '-z'])
    const files = listed.stdout.split('\0').filter(Boolean)
    const keep = files.filter((f) => {
      let big = false
      try {
        big = statSync(join(workspace, f)).size > MAX_SHARED_FILE_BYTES
      } catch {
        return false
      }
      if (big || heldBack(f) || isPrivate(workspace, f)) {
        held.push(f)
        return false
      }
      return true
    })
    for (let i = 0; i < keep.length; i += 200) {
      const add = await git(workspace, ['add', '--', ...keep.slice(i, i + 200)])
      if (!add.ok) throw new Error(`Tinihero could not prepare your files: ${gitFirstLine(add.stderr)}`)
    }
    // Files he staged himself, with a secret in them: left out of the commit, still staged.
    const secret = (await git(workspace, ['ls-files', '--cached', '-z'])).stdout.split('\0').filter((f) => f && isPrivate(workspace, f))
    held.push(...secret)
    const but = ['--', '.', ...secret.map((f) => `:(exclude,literal)${f}`)]
    const any = secret.length > 0 && !(await git(workspace, ['ls-files', '--cached', ...but])).stdout.trim() ? [] : but
    const hasName = (await git(workspace, ['config', 'user.email'])).stdout.trim() !== ''
    const who = hasName ? [] : ['-c', `user.name=${o.authorName || 'Tinihero'}`, '-c', 'user.email=helm@users.noreply.github.com']
    const commit = await git(workspace, [...who, 'commit', '--allow-empty', '--no-verify', '-m', 'First version', ...(secret.length > 0 ? ['--only', ...any] : [])])
    if (!commit.ok) throw new Error(`Tinihero could not save your files: ${gitFirstLine(commit.stderr || commit.stdout)}`)
  }
  if (!(await git(workspace, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).ok) throw new Error('Switch to a branch first: Tinihero shares one branch.')
  for (const f of await leaveSecretsOut({ cwd: workspace, git })) if (!held.includes(f)) held.push(f)

  o.onStep('Creating a private repo on GitHub and uploading your files')
  const base = repoNameFor(workspace)
  for (let i = 1; i <= 6; i++) {
    const name = i === 1 ? base : `${base}-${i}`
    const r = await gh(workspace, ['repo', 'create', name, '--private', '--source', '.', '--remote', 'origin', '--push'])
    if (r.ok) return { held }
    if (!/already exists/i.test(r.stderr)) throw new Error(`GitHub said no: ${gitFirstLine(r.stderr || r.stdout)}`)
  }
  throw new Error('You already have repos with this name. Rename the folder, then try again.')
}
