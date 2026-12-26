/** A renderer-only Together bridge for screenshot scenarios and component tests (same data as main's HELM_FAKE_TOGETHER). */
import { CODE_ADDS_MS, type ChannelStatus, type GithubStatus, type JoinStep, type SharedProject, type WorkspaceReadiness } from '@shared/together'
import type { TogetherApi as HelmTogetherApi } from '@shared/together'
import { fakeCode, fakeDecode, fakeReadiness, fakeSharedProjects, fakeShort, fakeTogetherPeople } from '@shared/together-fake'

export interface FakeTogetherApi extends HelmTogetherApi {
  calls: string[]
  push(projects: SharedProject[]): void
  current(): SharedProject[]
  setChannel(s: ChannelStatus): void
  fireJoinStep(s: JoinStep): void
  firePulled(e: { workspace: string; by: string[]; files: string[] }): void
  fireLockWait(e: { chatId: string; by: string; path: string }): void
}

export function fakeTogetherApi(projects: SharedProject[] = fakeSharedProjects(), opts: { syncMs?: number; channel?: ChannelStatus; signIn?: boolean; joinError?: string; shareError?: string; gh?: GithubStatus } = {}): FakeTogetherApi {
  let list = projects
  let channel: ChannelStatus = opts.channel ?? 'online'
  const channelLs = new Set<(s: ChannelStatus) => void>()
  const published = new Set<string>()
  const pulledLs = new Set<(e: { workspace: string; by: string[]; files: string[] }) => void>()
  const waitLs = new Set<(e: { chatId: string; by: string; path: string }) => void>()
  const stepLs = new Set<(e: { workspace: string; step: string }) => void>()
  const ls = new Set<(p: SharedProject[]) => void>()
  const calls: string[] = []
  const joinStepLs = new Set<(s: JoinStep) => void>()
  let renewSeed = 40
  const emit = () => ls.forEach((l) => l(list))
  const find = (w: string) => list.find((p) => p.workspace === w)
  return {
    calls,
    current: () => list,
    push: (p) => ((list = p), emit()),
    list: async () => list,
    share: async ({ workspace }) => {
      calls.push(`share:${workspace}`)
      if (opts.shareError) {
        const message = opts.shareError
        opts.shareError = undefined
        throw new Error(message)
      }
      await new Promise((r) => setTimeout(r, 30))
      const have = find(workspace)
      if (have) return { code: have.short ?? have.code, link: `helm://join/${have.code}`, ...(opts.signIn ? { signIn: true } : {}) }
      const code = fakeCode({ repo: 'https://github.com/acme/lead-engine' }, 9)
      const short = fakeShort(9)
      list = [...list, { workspace, code, short, repo: 'https://github.com/acme/lead-engine', branch: 'main', people: fakeTogetherPeople(Date.now()).slice(0, 1), sync: { state: 'idle', lastAt: Date.now() } }]
      emit()
      return { code: short, link: `helm://join/${code}`, ...(opts.signIn ? { signIn: true } : {}) }
    },
    join: async ({ code }) => {
      calls.push(`join:${code}`)
      if (opts.joinError) {
        const message = opts.joinError
        opts.joinError = undefined
        throw new Error(message)
      }
      await new Promise((r) => setTimeout(r, 30))
      const d = fakeDecode(code)
      if (!d) throw new Error('That code has a typo somewhere. Copy it again from your friend’s message.')
      const p: SharedProject = { workspace: `/Users/you/Helm/Projects/${d.info.repo?.split('/').pop() ?? 'project'}`, code: d.code, repo: d.info.repo, branch: 'main', people: fakeTogetherPeople(Date.now()), sync: { state: 'idle', lastAt: Date.now() } }
      list = [...list, p]
      emit()
      return p
    },
    leave: async ({ workspace }) => {
      calls.push(`leave:${workspace}`)
      list = list.filter((p) => p.workspace !== workspace)
      emit()
    },
    syncNow: async ({ workspace }) => {
      calls.push(`sync:${workspace}`)
      await new Promise((r) => setTimeout(r, opts.syncMs ?? 300))
      list = list.map((p) => (p.workspace === workspace ? { ...p, sync: { state: 'idle', lastAt: Date.now() } } : p))
      emit()
      return find(workspace)!
    },
    resolve: async ({ workspace }) => void calls.push(`resolve:${workspace}`),
    onChanged: (l) => (ls.add(l), () => void ls.delete(l)),
    onOpenJoin: () => () => undefined,
    onStartChat: () => () => undefined,
    takePendingJoin: async () => null,
    channelStatus: async () => channel,
    signInNeeded: async () => opts.signIn ?? false,
    meId: async () => 'u-morgan',
    githubStatus: async () => opts.gh ?? 'ready',
    publishGithub: async ({ workspace }) => {
      calls.push(`publish:${workspace}`)
      published.add(workspace)
      stepLs.forEach((l) => l({ workspace, step: 'Creating a private repo on GitHub and uploading your files' }))
      return { held: ['.env'] }
    },
    onPublishStep: (l) => (stepLs.add(l), () => void stepLs.delete(l)),
    renewCode: async ({ workspace }) => {
      calls.push(`renew:${workspace}`)
      const have = find(workspace)
      const code = fakeCode({ repo: have?.repo ?? 'https://github.com/acme/lead-engine' }, ++renewSeed)
      const short = fakeShort(renewSeed)
      list = list.map((p) => (p.workspace === workspace ? { ...p, code, short, addsUntil: Date.now() + CODE_ADDS_MS } : p))
      emit()
      return { code: short, link: `helm://join/${code}` }
    },
    onJoinStep: (l) => (joinStepLs.add(l), () => void joinStepLs.delete(l)),
    fireJoinStep: (s) => joinStepLs.forEach((l) => l(s)),
    cancelJoin: async () => void calls.push('cancel-join'),
    decideHeld: async ({ workspace, share }) => {
      calls.push(`held:${share ? 'share' : 'private'}:${workspace}`)
      list = list.map((p) => (p.workspace === workspace ? { ...p, sync: { state: 'idle', lastAt: Date.now() } } : p))
      emit()
      return find(workspace)!
    },
    onPulled: (l) => (pulledLs.add(l), () => void pulledLs.delete(l)),
    onLockWait: (l) => (waitLs.add(l), () => void waitLs.delete(l)),
    firePulled: (e) => pulledLs.forEach((l) => l(e)),
    fireLockWait: (e) => waitLs.forEach((l) => l(e)),
    onChannelChanged: (l) => (channelLs.add(l), () => void channelLs.delete(l)),
    setChannel: (s) => ((channel = s), channelLs.forEach((l) => l(s))),
    readiness: async ({ workspaces }) => workspaces.map((w): WorkspaceReadiness => (published.has(w) ? { workspace: w, repo: `https://github.com/acme/${w.split('/').pop()}`, problem: null } : fakeReadiness(w, list)))
  }
}
