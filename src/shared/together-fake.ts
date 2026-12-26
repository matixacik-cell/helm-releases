/**
 * Canned "work together" data for the UI's hidden tests and screenshots
 * (HELM_FAKE_TOGETHER=1 in main, the renderer's fake bridge in scenarios):
 * two shared projects and two people. Pure.
 */
import type { Person, SharedProject, SyncState, WorkspaceReadiness } from './together'
import { encodeShareCode, makeShortCode, tryDecodeShareCode } from './together-code'

export const FAKE_GIT_DIR = '/Users/you/Projects/acme-site'
export const FAKE_APP_DIR = '/Users/you/Projects/rescue-animals'

export function fakeTogetherPeople(now: number, parker: Partial<Person> = {}, me: Partial<Person> = {}): Person[] {
  return [
    { id: 'u-morgan', name: 'Morgan', initial: 'M', me: true, working: false, activity: '', editing: [], at: now - 3_000, ...me },
    { id: 'u-parker', name: 'Parker', initial: 'P', color: 'amber', shape: 'cloud', me: false, working: true, activity: 'making the boss slower', editing: [], at: now - 60_000, ...parker }
  ]
}

export function fakeSharedProjects(
  now = Date.now(),
  opts: { gitDir?: string; gitSync?: SyncState; gitMessage?: string } = {}
): SharedProject[] {
  return [
    {
      workspace: FAKE_APP_DIR,
      code: fakeCode({ repo: FAKE_APP_REPO }, 1),
      repo: FAKE_APP_REPO,
      branch: 'main',
      people: fakeTogetherPeople(now),
      sync: { state: 'idle', lastAt: now - 20_000 }
    },
    {
      workspace: opts.gitDir ?? FAKE_GIT_DIR,
      code: fakeCode({ repo: FAKE_GIT_REPO }, 2),
      repo: FAKE_GIT_REPO,
      branch: 'main',
      people: fakeTogetherPeople(now, { working: false, activity: '', at: now - 9 * 60_000 }),
      sync: { state: opts.gitSync ?? 'idle', lastAt: now - 45_000, ...(opts.gitMessage ? { message: opts.gitMessage } : {}) }
    }
  ]
}

/** A real, valid share code for made-up project info (the secret is a seed, so codes are stable). */
export function fakeCode(info: { repo: string | null; branch?: string }, seed = 7): string {
  const secret = new Uint8Array(16).map((_, i) => (seed * 31 + i * 17) & 255)
  return encodeShareCode({ repo: info.repo, branch: info.branch ?? 'main' }, secret)
}

/** What a pasted code means (null = not a code: the fakes refuse it like the real Join sheet). */
export function fakeDecode(code: string) {
  const r = tryDecodeShareCode(code)
  return r.ok ? r.decoded : null
}

export const FAKE_APP_REPO = 'https://github.com/acme/rescue-animals'
export const FAKE_GIT_REPO = 'https://github.com/acme/acme-site'

/**
 * Canned readiness (HELM_FAKE_TOGETHER, renderer fakes), judged by the folder's name: a shared
 * folder is ready; "notes" = no GitHub repo; "bare" = a detached HEAD.
 */
export function fakeReadiness(workspace: string, shared: readonly SharedProject[] = []): WorkspaceReadiness {
  const known = shared.find((p) => p.workspace === workspace)
  if (known) return { workspace, repo: known.repo, problem: null }
  const name = workspace.split(/[\\/]/).filter(Boolean).pop() ?? 'project'
  if (/notes/.test(name)) return { workspace, repo: null, problem: 'no-remote' }
  if (/bare/.test(name)) return { workspace, repo: `https://github.com/acme/${name}`, problem: 'no-branch' }
  return { workspace, repo: `https://github.com/acme/${name}`, problem: null }
}

/** A stable valid short code for a seed. */
export function fakeShort(seed: number): string {
  let n = seed * 53 + 7
  return makeShortCode((len) => Uint8Array.from({ length: len }, () => (n = (n * 13 + 11) % 248)))
}
