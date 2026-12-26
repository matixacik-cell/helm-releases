/** "Join with a code adds you on GitHub": two real services over the fake channel, a fake gh, and a git that plays private GitHub. Never real GitHub. */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { startFakeRealtime, type FakeRealtime } from '../../../scripts/lib/fake-realtime.mjs'
import { BAD_GITHUB_NAME, CODE_ADDS_MS, GITHUB_SIGN_IN_NEEDED, NEED_GITHUB_NAME, TOGETHER_PUSH, type JoinStep } from '@shared/together'
import { ACCEPT_LINE, ADD_NOT_OPEN, INVITE_NOT_ACCEPTED, addProof } from './auto-add'
import { createPresenceChannel } from './channel'
import { runGit, type GitRunner } from './git'
import { GH_MISSING, type GhRunner } from './github-publish'
import { RealtimeClient } from './realtime'
import { TogetherService } from './service'

const REPO = 'https://github.com/morgan/site'
const NOT_FOUND = "remote: Repository not found.\nfatal: repository 'https://github.com/morgan/site/' not found"
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const waitFor = async <T>(fn: () => T | undefined | null | false, ms = 8000): Promise<T> => {
  const t0 = Date.now()
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 15))
  }
}

interface Ctx {
  dir: string
  bare: string
  repoDir: string
  fake: FakeRealtime
  allowed: Set<string>
  ownerGh: { table: (a: string[]) => { ok: boolean; stdout?: string; stderr?: string }; calls: string[][] }
}
let c: Ctx
vi.setConfig({ testTimeout: 20_000 })

/** The friend's git: GitHub clones and ls-remotes succeed only for allowed people; everything else is real git on scratch. */
function friendGit(user: () => string, problem = NOT_FOUND): GitRunner {
  return async (cwd, args, opts) => {
    const i = args.indexOf(REPO)
    if (i >= 0 && !c.allowed.has(user())) return { ok: false, stdout: '', stderr: problem }
    if (args[0] === 'ls-remote') return { ok: true, stdout: 'abc\trefs/heads/main\n', stderr: '' }
    if (i >= 0) {
      const mapped = [...args]
      mapped[i] = c.bare
      return runGit(cwd, mapped, opts)
    }
    return runGit(cwd, args, opts)
  }
}
/** The owner's git: nothing ever reaches GitHub. */
const ownerGit: GitRunner = async (cwd, args, opts) => {
  if (['push', 'fetch', 'pull', 'ls-remote', 'credential-manager'].includes(args[0]!)) return { ok: true, stdout: '', stderr: '' }
  return runGit(cwd, args, opts)
}
const ownerGh: GhRunner = async (_cwd, args) => {
  c.ownerGh.calls.push(args)
  const r = c.ownerGh.table(args)
  return { ok: r.ok, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}
const addPuts = () => c.ownerGh.calls.filter((a) => a.includes('PUT'))

interface FriendOpts {
  name?: string
  gh?: GhRunner
  gitUser?: () => string
  problem?: string
  acceptMs?: number
}
function friend(who: string, o: FriendOpts = {}) {
  const steps: JoinStep[] = []
  const opened: string[] = []
  const svc = new TogetherService({
    dataDir: join(c.dir, `${who}-data`),
    projectsDir: () => join(c.dir, `${who}-home`, 'Projects'),
    realtime: { url: c.fake.url, key: 'anon' },
    name: () => o.name ?? 'Parker',
    chats: { requestOf: () => undefined },
    push: (ch, payload) => void (ch === TOGETHER_PUSH.joinStep && steps.push(payload as JoinStep)),
    git: friendGit(o.gitUser ?? (() => who), o.problem),
    gh: o.gh ?? (async () => ({ ok: false, stdout: '', stderr: GH_MISSING })),
    openExternal: (u) => void opened.push(u),
    askMs: 1200,
    acceptMs: o.acceptMs ?? 4000,
    accessPollMs: 25,
    syncIntervalMs: 600_000
  })
  return { svc, steps, opened }
}
/** A friend's gh that is signed in, sees one invite, and whose accept actually lets them in. */
const ghFriend = (user: string): GhRunner => async (_cwd, args) => {
  if (args[0] === 'auth') return { ok: true, stdout: '', stderr: '' }
  if (args[1] === 'user') return { ok: true, stdout: `${user}\n`, stderr: '' }
  if (args[1]?.startsWith('user/repository_invitations?')) return { ok: true, stdout: JSON.stringify([{ id: 77, repository: { full_name: 'morgan/site' } }]), stderr: '' }
  if (args.includes('PATCH')) {
    c.allowed.add(user)
    return { ok: true, stdout: '', stderr: '' }
  }
  return { ok: false, stdout: '', stderr: 'HTTP 404' }
}

let owner: TogetherService
let ownerNow: number
const running: TogetherService[] = []
const start = async (s: TogetherService) => (running.push(s), await s.start(), s)
const makeOwner = (name = 'Morgan') =>
  new TogetherService({
    dataDir: join(c.dir, 'owner-data'),
    projectsDir: () => join(c.dir, 'owner-home', 'Projects'),
    realtime: { url: c.fake.url, key: 'anon' },
    name: () => name,
    chats: { requestOf: () => undefined },
    push: () => undefined,
    git: ownerGit,
    gh: ownerGh,
    now: () => ownerNow,
    syncIntervalMs: 600_000
  })

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'helm-auto-add-'))
  const bare = join(dir, 'site.git')
  git(dir, 'init', '-q', '--bare', '-b', 'main', bare)
  const repoDir = join(dir, 'morgan', 'site')
  mkdirSync(repoDir, { recursive: true })
  git(repoDir, 'init', '-q', '-b', 'main')
  git(repoDir, 'config', 'user.name', 'Morgan')
  git(repoDir, 'config', 'user.email', 'm@example.com')
  writeFileSync(join(repoDir, 'index.html'), 'hi\n')
  writeFileSync(join(repoDir, 'default.project.json'), '{}\n')
  git(repoDir, 'add', '-A')
  git(repoDir, 'commit', '-q', '-m', 'first')
  git(repoDir, 'push', '-q', bare, 'main')
  git(repoDir, 'remote', 'add', 'origin', REPO)
  const fake = await startFakeRealtime({ key: 'anon' })
  c = { dir, bare, repoDir, fake, allowed: new Set(['morgan']), ownerGh: { table: () => ({ ok: true, stdout: '{"id":9}' }), calls: [] } }
})
afterAll(async () => {
  await c.fake.close()
  try {
    rmSync(c.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch {
    // a scratch folder in TEMP
  }
})
beforeEach(async () => {
  ownerNow = Date.now()
  c.allowed = new Set(['morgan'])
  c.ownerGh.calls = []
  // A plain GitHub: adds work, nobody is on the repo yet.
  c.ownerGh.table = (a) => (a.includes('PUT') ? { ok: true, stdout: '{"id":9}' } : { ok: false, stderr: 'HTTP 404' })
  rmSync(join(c.dir, 'owner-data'), { recursive: true, force: true })
  owner = makeOwner()
  await start(owner)
})
afterEach(async () => {
  await Promise.all(running.splice(0).map((s) => s.stop()))
})

let n = 0
const fresh = (o: FriendOpts = {}) => friend(`friend${++n}`, o)
const inviteAccepted = (who: string) => c.allowed.add(who)
const full = (link: string) => link.replace('helm://join/', '')

describe('a private project joins from a code', () => {
  it('friend with gh: asked, added with push, invite accepted, cloned; the owner clicks nothing and sees one line', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    const f = fresh({ gh: ghFriend('parker'), gitUser: () => 'parker' })
    await start(f.svc)
    const p = await f.svc.join({ code: link })
    expect(existsSync(join(p.workspace, 'index.html'))).toBe(true)
    expect(addPuts()).toEqual([['api', '-X', 'PUT', 'repos/morgan/site/collaborators/parker', '-f', 'permission=push']])
    expect(f.opened).toEqual([])
    const mine = owner.list()[0]!
    expect(mine.note).toBe('parker was added to site on GitHub.')
    expect(mine.addsUntil).toBe(ownerNow + CODE_ADDS_MS)
  })

  it('friend without gh: asks for the name once, opens the invite page, and the join carries on by itself once accepted', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    const f = fresh({ gitUser: () => 'sam' })
    await start(f.svc)
    await expect(f.svc.join({ code: link })).rejects.toThrow(NEED_GITHUB_NAME)
    const joining = f.svc.join({ code: link, githubUser: 'sam' })
    await waitFor(() => f.opened.length === 1)
    expect(f.opened).toEqual(['https://github.com/morgan/site/invitations'])
    expect(f.steps.at(-1)).toEqual({ line: ACCEPT_LINE, url: 'https://github.com/morgan/site/invitations' })
    inviteAccepted('sam')
    const p = await joining
    expect(existsSync(join(p.workspace, 'index.html'))).toBe(true)
    expect(addPuts()).toHaveLength(1)
  })

  it('invite never accepted: gives up after the wait with one plain sentence', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    const f = fresh({ gitUser: () => 'sam', acceptMs: 250 })
    await start(f.svc)
    await expect(f.svc.join({ code: link, githubUser: 'sam' })).rejects.toThrow(INVITE_NOT_ACCEPTED)
  })

  it('a project anyone can already clone: nothing is asked', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    c.allowed.add('parker')
    const f = fresh({ gh: ghFriend('parker'), gitUser: () => 'parker' })
    await start(f.svc)
    await f.svc.join({ code: link })
    expect(addPuts()).toEqual([])
  })

  it('no GitHub login on this computer: the sign-in line, not an ask', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    const f = fresh({ gitUser: () => 'nobody', problem: 'fatal: could not read Username for https://github.com: terminal prompts disabled' })
    await start(f.svc)
    await expect(f.svc.join({ code: link })).rejects.toThrow(GITHUB_SIGN_IN_NEEDED)
    expect(addPuts()).toEqual([])
  })
})

describe('24 hours', () => {
  it('after the window: a new person is refused, nothing is added; someone already on it gets back', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    ownerNow += CODE_ADDS_MS + 1
    c.ownerGh.table = (a) => (a.includes('PUT') ? { ok: true, stdout: '{}' } : { ok: false, stderr: 'HTTP 404' })
    const stranger = fresh({ gitUser: () => 'dee', name: 'Dee' })
    await start(stranger.svc)
    await expect(stranger.svc.join({ code: link, githubUser: 'dee' })).rejects.toThrow('This code stopped adding new people. Ask Morgan for a new one.')
    expect(addPuts()).toEqual([])

    // Already invited and not accepted yet: gets back in without a new add.
    c.ownerGh.table = (a) => (a[1]!.startsWith('repos/morgan/site/invitations') ? { ok: true, stdout: '[{"invitee":{"login":"kim"}}]' } : { ok: false, stderr: 'HTTP 404' })
    const kim = fresh({ gh: ghFriend('kim'), gitUser: () => 'kim' })
    await start(kim.svc)
    const p = await kim.svc.join({ code: link })
    expect(existsSync(join(p.workspace, 'index.html'))).toBe(true)
    expect(addPuts()).toEqual([])
  })

  it('a project shared before this update counts as expired, and New code fixes it', async () => {
    const { link, code: short } = await owner.share({ workspace: c.repoDir })
    await owner.stop()
    const saved = JSON.parse(readFileSync(join(c.dir, 'owner-data', 'together.json'), 'utf8'))
    delete saved.projects[0].codeAt
    writeFileSync(join(c.dir, 'owner-data', 'together.json'), JSON.stringify(saved))
    owner = makeOwner()
    await start(owner)
    expect(owner.list()[0]!.addsUntil).toBe(0)
    const f = fresh({ gitUser: () => 'dee' })
    await start(f.svc)
    await expect(f.svc.join({ code: link, githubUser: 'dee' })).rejects.toThrow('This code stopped adding new people.')
    expect(addPuts()).toEqual([])

    const renewed = await owner.renewCode({ workspace: c.repoDir })
    expect(renewed.code).not.toBe(short)
    expect(owner.list()[0]!.addsUntil).toBe(ownerNow + CODE_ADDS_MS)
  })

  it('New code: the old code stops adding, the new one adds; the old short code still answers; the room stays', async () => {
    const first = await owner.share({ workspace: c.repoDir })
    const before = owner.list()[0]!
    const parker = fresh({ gh: ghFriend('parker'), gitUser: () => 'parker' })
    await start(parker.svc)
    await parker.svc.join({ code: first.link })
    await waitFor(() => owner.list()[0]!.people.length === 2)

    const next = await owner.renewCode({ workspace: c.repoDir })
    const after = owner.list()[0]!
    expect(next.code).not.toBe(first.code)
    expect(after.code).not.toBe(before.code)
    expect(after.people.length).toBe(2) // Parker is still in the room

    const old = fresh({ gitUser: () => 'dee' })
    await start(old.svc)
    await expect(old.svc.join({ code: first.link, githubUser: 'dee' })).rejects.toThrow('This code stopped adding new people.')
    expect(addPuts()).toHaveLength(1) // only Parker

    const viaOldShort = fresh({ gitUser: () => 'pat' })
    await start(viaOldShort.svc)
    await expect(viaOldShort.svc.join({ code: first.code, githubUser: 'pat' })).rejects.toThrow('This code stopped adding new people.')

    const newbie = fresh({ gh: ghFriend('sue'), gitUser: () => 'sue' })
    await start(newbie.svc)
    const p = await newbie.svc.join({ code: next.link })
    expect(existsSync(join(p.workspace, 'index.html'))).toBe(true)
    expect(addPuts().map((a) => a[3])).toEqual(['repos/morgan/site/collaborators/parker', 'repos/morgan/site/collaborators/sue'])
  })

  it('only the Tinihero that shared it can make a new code', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    c.allowed.add('parker')
    const f = fresh({ gitUser: () => 'parker' })
    await start(f.svc)
    const p = await f.svc.join({ code: link })
    expect(f.svc.list()[0]!.addsUntil).toBeUndefined()
    await expect(f.svc.renewCode({ workspace: p.workspace })).rejects.toThrow('Only the Tinihero that shared')
  })
})

describe('every failure is one plain sentence', () => {
  it.each([
    ['no gh', { ok: false, stderr: GH_MISSING }, /command-line tool/],
    ['signed out', { ok: false, stderr: 'please run: gh auth login' }, /command-line tool/],
    ['no right', { ok: false, stderr: 'HTTP 403: Must have admin rights' }, /cannot add people to this GitHub project/],
    ['GitHub refused', { ok: false, stderr: 'HTTP 422: Validation failed' }, /GitHub did not add you just now/],
    ['network', { ok: false, stderr: 'dial tcp: connection refused' }, /GitHub did not add you just now/]
  ])('%s', async (_name, answer, sentence) => {
    const { link } = await owner.share({ workspace: c.repoDir })
    c.ownerGh.table = () => answer
    const f = fresh({ gitUser: () => 'parker' })
    await start(f.svc)
    const err = await f.svc.join({ code: link, githubUser: 'parker' }).catch((e: Error) => e)
    expect((err as Error).message).toMatch(sentence)
    expect((err as Error).message).not.toMatch(/HTTP|Validation|dial/)
  })

  it('the owner’s Tinihero closed', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    await owner.stop()
    const f = fresh({ gitUser: () => 'parker' })
    await start(f.svc)
    await expect(f.svc.join({ code: link, githubUser: 'parker' })).rejects.toThrow(ADD_NOT_OPEN)
  })

  it('stop sharing: nobody new gets in, and nothing is removed from GitHub', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    await owner.leave({ workspace: c.repoDir })
    const f = fresh({ gitUser: () => 'parker' })
    await start(f.svc)
    await expect(f.svc.join({ code: link, githubUser: 'parker' })).rejects.toThrow(ADD_NOT_OPEN)
    expect(c.ownerGh.calls).toEqual([])
  })

  it('a badly typed name never leaves this computer', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    const f = fresh({ gitUser: () => 'x' })
    await start(f.svc)
    await expect(f.svc.join({ code: link, githubUser: 'bad name; rm -rf /' })).rejects.toThrow(BAD_GITHUB_NAME)
    expect(c.ownerGh.calls).toEqual([])
  })
})

describe('the owner’s Tinihero guards itself', () => {
  async function wire(link: string) {
    const client = new RealtimeClient({ url: c.fake.url, key: 'anon' })
    const ch = createPresenceChannel(client)
    const replies: Record<string, unknown>[] = []
    ch.onBroadcast((event, payload) => void (event === 'add-reply' && replies.push(payload)))
    await ch.join((await import('./code')).roomName(full(link)), { id: 'raw', name: '', initial: '', me: true, working: false, activity: '', editing: [], at: Date.now() }, { listenOnly: true })
    return { client, ch, replies }
  }

  it('a crafted name with a valid proof reaches no command', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    const { client, ch, replies } = await wire(link)
    const user = '--help;rm'
    ch.broadcast('add-me', { nonce: 'n1', user, proof: addProof(full(link), 'n1', user) })
    await waitFor(() => replies.length === 1)
    expect(replies[0]).toMatchObject({ result: 'failed' })
    expect(c.ownerGh.calls).toEqual([])
    await ch.leave()
    client.close()
  })

  it('a message cannot pick the repo, and a wrong proof touches nothing', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    const { client, ch, replies } = await wire(link)
    ch.broadcast('add-me', { nonce: 'n2', user: 'eve', repo: 'evil/place', owner: 'evil', proof: 'f'.repeat(64) })
    await waitFor(() => replies.length === 1)
    expect(replies[0]).toMatchObject({ result: 'expired' })
    expect(c.ownerGh.calls).toEqual([])
    ch.broadcast('add-me', { nonce: 'n3', user: 'eve', repo: 'evil/place', proof: addProof(full(link), 'n3', 'eve') })
    await waitFor(() => replies.length === 2)
    expect(addPuts()).toEqual([['api', '-X', 'PUT', 'repos/morgan/site/collaborators/eve', '-f', 'permission=push']])
    await ch.leave()
    client.close()
  })

  it('answers at most 10 requests in 10 seconds, and one nonce runs gh once', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    const { client, ch, replies } = await wire(link)
    for (let i = 0; i < 3; i++) ch.broadcast('add-me', { nonce: 'same', user: 'amy', proof: addProof(full(link), 'same', 'amy') })
    await waitFor(() => replies.length >= 1)
    expect(addPuts()).toHaveLength(1)
    for (let i = 0; i < 30; i++) ch.broadcast('add-me', { nonce: `b${i}`, user: `amy${i}`, proof: addProof(full(link), `b${i}`, `amy${i}`) })
    await new Promise((r) => setTimeout(r, 400))
    expect(addPuts().length).toBeLessThanOrEqual(10)
    await ch.leave()
    client.close()
  })

  it('a joiner’s Tinihero never answers', async () => {
    const { link } = await owner.share({ workspace: c.repoDir })
    c.allowed.add('parker')
    const joined = fresh({ gitUser: () => 'parker' })
    await start(joined.svc)
    await joined.svc.join({ code: link })
    await owner.stop()
    const f = fresh({ gitUser: () => 'sam' })
    await start(f.svc)
    await expect(f.svc.join({ code: link, githubUser: 'sam' })).rejects.toThrow(ADD_NOT_OPEN)
  })
})
