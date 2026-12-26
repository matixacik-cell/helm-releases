/**
 * HELM_FAKE_TOGETHER=1 only: a stand-in for helm-together's service that answers
 * the shared contract's IPC (src/shared/together.ts) with two shared projects
 * and two people, so the Together page, the
 * sidebar avatars and their hidden e2e run without GitHub or a realtime channel.
 * No network, no git, nothing written. Tests drive it through `__helmTest.togetherFake`.
 */
import type { IpcMain } from 'electron'
import { CODE_ADDS_MS, TOGETHER_IPC, TOGETHER_PUSH, type ChannelStatus, type Person, type SharedProject } from '@shared/together'
import { readCode } from '@shared/together-code'
import { fakeCode, fakeDecode, fakeReadiness, fakeSharedProjects, fakeShort, fakeTogetherPeople } from '@shared/together-fake'

export interface FakeTogether {
  list(): SharedProject[]
  set(projects: SharedProject[]): void
  patch(workspace: string, p: Partial<SharedProject>): void
  people(workspace: string, parker: Partial<Person>, me?: Partial<Person>): void
  calls(): string[]
  /** How long a fake sync takes (ms). */
  syncMs(ms: number): void
  /** A valid code for a project nobody here has yet (tests paste it into the Join sheet). */
  newCode(repo: string): string
  /** The You card's live-channel state. */
  channel(status: ChannelStatus): void
}

export function startFakeTogether(opts: {
  ipcMain: IpcMain
  emit: (channel: string, payload: unknown) => void
  gitDir?: string
  /** Where a joined project goes (tests: a scratch folder). */
  joinDir?: (name: string) => string
  channel?: ChannelStatus
}): FakeTogether {
  const { ipcMain: ipc, emit } = opts
  let projects = fakeSharedProjects(Date.now(), { gitDir: opts.gitDir })
  const calls: string[] = []
  let syncDelay = 400
  const push = () => emit(TOGETHER_IPC.changed, projects)
  const find = (w: unknown) => projects.find((p) => p.workspace === String(w ?? ''))
  const replace = (w: string, p: Partial<SharedProject>) => {
    projects = projects.map((x) => (x.workspace === w ? { ...x, ...p } : x))
    push()
  }

  ipc.handle(TOGETHER_IPC.list, () => projects)
  let channel: ChannelStatus = opts.channel ?? 'online'
  ipc.handle(TOGETHER_PUSH.channelStatus, () => channel)
  ipc.handle(TOGETHER_PUSH.signInNeeded, () => false)
  ipc.handle(TOGETHER_PUSH.meId, () => 'u-morgan')
  ipc.handle(TOGETHER_PUSH.githubStatus, () => 'ready')
  ipc.handle(TOGETHER_PUSH.publishGithub, () => ({ held: [] }))
  ipc.handle(TOGETHER_PUSH.cancelJoin, () => undefined)
  // Held files answered: the card goes, and the project is back in sync.
  ipc.handle(TOGETHER_PUSH.decideHeld, (_e, req: { workspace?: string; share?: boolean }) => {
    const w = String(req?.workspace ?? '')
    calls.push(`held:${req?.share ? 'share' : 'private'}:${w}`)
    if (!find(w)) throw new Error('This project is not shared.')
    replace(w, { sync: { state: 'idle', lastAt: Date.now() } })
    return find(w)
  })
  ipc.handle(TOGETHER_PUSH.readiness, (_e, req: { workspaces?: string[] }) => (req?.workspaces ?? []).map((w) => fakeReadiness(String(w), projects)))
  let seed = 100
  ipc.handle(TOGETHER_IPC.share, (_e, req: { workspace?: string }) => {
    const workspace = String(req?.workspace ?? '')
    calls.push(`share:${workspace}`)
    if (!workspace) throw new Error('Pick a project to share.')
    const have = find(workspace)
    if (have) return { code: have.short ?? have.code, link: `helm://join/${have.code}` }
    const repo = `https://github.com/acme/${workspace.split(/[\\/]/).filter(Boolean).pop() ?? 'project'}`
    const code = fakeCode({ repo }, ++seed)
    const short = fakeShort(seed)
    projects = [
      ...projects,
      { workspace, code, short, repo, branch: 'main', people: fakeTogetherPeople(Date.now()).slice(0, 1), sync: { state: 'idle', lastAt: Date.now() } }
    ]
    push()
    return { code: short, link: `helm://join/${code}` }
  })
  ipc.handle(TOGETHER_PUSH.renewCode, (_e, req: { workspace?: string }) => {
    const w = String(req?.workspace ?? '')
    const p = find(w)
    if (!p) throw new Error('This project is not shared.')
    const code = fakeCode({ repo: p.repo }, ++seed)
    const short = fakeShort(seed)
    calls.push(`renew:${w}`)
    replace(w, { code, short, addsUntil: Date.now() + CODE_ADDS_MS })
    return { code: short, link: `helm://join/${code}` }
  })
  ipc.handle(TOGETHER_IPC.join, async (_e, req: { code?: string; folder?: string }) => {
    const read = readCode(String(req?.code ?? ''))
    if (read.kind === 'short') throw new Error('Your friend’s Tinihero needs to be open to hand over the project. Ask them to open Tinihero, then try again.')
    const decoded = fakeDecode(String(req?.code ?? ''))
    calls.push(`join:${decoded?.code ?? req?.code}`)
    await new Promise((r) => setTimeout(r, 300))
    if (!decoded) throw new Error('That code has a typo somewhere. Copy it again from your friend’s message.')
    const code = decoded.code
    const have = projects.find((p) => p.code === code)
    if (have) return have
    const name = decoded.info.repo?.split('/').pop() ?? 'project'
    const p: SharedProject = {
      workspace: req?.folder || opts.joinDir?.(name) || `/Users/you/Helm/Projects/${name}`,
      code,
      repo: decoded.info.repo,
      branch: decoded.info.branch,
      people: fakeTogetherPeople(Date.now(), { working: false, activity: '' }),
      sync: { state: 'idle', lastAt: Date.now() }
    }
    projects = [...projects, p]
    push()
    return p
  })
  ipc.handle(TOGETHER_IPC.leave, (_e, req: { workspace?: string }) => {
    calls.push(`leave:${req?.workspace}`)
    projects = projects.filter((p) => p.workspace !== req?.workspace)
    push()
  })
  ipc.handle(TOGETHER_IPC.syncNow, async (_e, req: { workspace?: string }) => {
    const w = String(req?.workspace ?? '')
    calls.push(`sync:${w}`)
    if (!find(w)) throw new Error('That project is not shared.')
    replace(w, { sync: { state: 'syncing', lastAt: find(w)!.sync.lastAt } })
    await new Promise((r) => setTimeout(r, syncDelay))
    replace(w, { sync: { state: 'idle', lastAt: Date.now() } })
    return find(w)!
  })
  ipc.handle(TOGETHER_IPC.resolve, (_e, req: { workspace?: string }) => {
    calls.push(`resolve:${req?.workspace}`)
  })

  return {
    list: () => projects,
    set: (p) => {
      projects = p
      push()
    },
    patch: replace,
    people: (w, parker, me) => replace(w, { people: fakeTogetherPeople(Date.now(), parker, me) }),
    calls: () => [...calls],
    syncMs: (ms) => {
      syncDelay = Math.max(0, ms)
    },
    newCode: (repo) => fakeCode({ repo }, ++seed),
    channel: (s) => {
      channel = s
      emit(TOGETHER_PUSH.channelChanged, s)
    }
  }
}
