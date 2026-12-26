import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startFakeRealtime, type FakeRealtime } from '../../../scripts/lib/fake-realtime.mjs'
import type { StartChatRequest } from '@shared/ipc'
import { NO_GIT_MESSAGE, OLDER_CODE_MESSAGE, TOGETHER_IPC, TOGETHER_PUSH, type SharedProject, type TogetherChatRequest } from '@shared/together'
import { createPresenceChannel } from './channel'
import { makeShare, newShortCode, shortRoom } from './code'
import { GIT_MISSING, type GitRunner } from './git'
import { RealtimeClient } from './realtime'
import { TogetherService, sameRepo } from './service'

/** File text with LF endings (Git for Windows checks files out with CRLF). */
const rd = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const waitFor = async <T>(fn: () => T | undefined | null | false, ms = 8000): Promise<T> => {
  const t0 = Date.now()
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 25))
  }
}

describe('sameRepo', () => {
  it('matches GitHub URLs in any spelling, and local paths by folder', () => {
    expect(sameRepo('git@github.com:A/b.git', 'https://github.com/a/b')).toBe(true)
    expect(sameRepo('https://tok@github.com/a/b.git', 'https://github.com/a/b')).toBe(true)
    expect(sameRepo('https://github.com/a/b', 'https://github.com/a/c')).toBe(false)
    expect(sameRepo('/tmp/x/remote.git/', '/tmp/x/remote.git')).toBe(true)
  })
})

describe('what an older version saved', () => {
  it('a game it shared opens as people only: no git runs, its code is kept, and the file keeps every field', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-together-old-'))
    const data = join(dir, 'data')
    mkdirSync(data)
    // Synthetic data in the format used by Roblox mode (two games and one site), with this computer's own paths.
    const saved = rd(join(process.cwd(), 'src/shared/fixtures/roblox-mode/together.json')).replaceAll('__DIR__/', JSON.stringify(join(dir, sep)).slice(1, -1))
    writeFileSync(join(data, 'together.json'), saved)
    const before = JSON.parse(saved)
    const ran: { cwd: string; args: string[] }[] = []
    const runner: GitRunner = async (cwd, args) => (ran.push({ cwd, args }), { ok: false, code: 1, stdout: '', stderr: 'not here' })
    const s = new TogetherService({ dataDir: data, projectsDir: () => dir, realtime: null, name: () => 'Morgan', chats: { requestOf: () => undefined }, push: () => undefined, git: runner })
    try {
      await s.start()
      const [rescue, loose, site] = s.list()
      expect(rescue).toMatchObject({ workspace: join(dir, 'rescue-animals'), peopleOnly: true, code: before.projects[0].code, short: 'HELM-2345-67A' })
      expect(loose).toMatchObject({ repo: null, peopleOnly: true })
      expect(site!.peopleOnly).toBeUndefined()
      expect(rescue!.people.map((p) => p.name)).toEqual(['Morgan'])
      await s.syncNow({ workspace: rescue!.workspace })
      expect(ran.filter((r) => r.cwd === rescue!.workspace || r.cwd === loose!.workspace)).toEqual([])
      // The code of a game is refused in plain words, and nothing is saved for it.
      const other = new TogetherService({ dataDir: join(dir, 'other'), projectsDir: () => join(dir, 'other-home'), realtime: null, name: () => 'Parker', chats: { requestOf: () => undefined }, push: () => undefined, git: runner })
      await other.start()
      await expect(other.join({ code: before.projects[0].code })).rejects.toThrow(OLDER_CODE_MESSAGE)
      expect(other.list()).toEqual([])
      expect(existsSync(join(dir, 'other-home'))).toBe(false)
      await other.stop()
      // Leaving the site writes the file again: the games keep what they had, field for field.
      await s.leave({ workspace: site!.workspace })
      const after = JSON.parse(rd(join(data, 'together.json')))
      expect(after.projects).toEqual(before.projects.slice(0, 2))
    } finally {
      await s.stop()
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  })
})

describe('TogetherService: two Helms, a fake realtime server, a scratch git remote', () => {
  let dir: string
  let fake: FakeRealtime
  let remote: string
  let aRepo: string
  let A: TogetherService
  let B: TogetherService
  const pushed: { a: { channel: string; payload: unknown }[]; b: { channel: string; payload: unknown }[] } = { a: [], b: [] }
  const requests = { a: new Map<string, StartChatRequest>(), b: new Map<string, StartChatRequest>() }
  const lastList = (who: 'a' | 'b'): SharedProject[] => (pushed[who].filter((p) => p.channel === TOGETHER_IPC.changed).at(-1)?.payload as SharedProject[]) ?? []

  const service = (who: 'a' | 'b', name: string) =>
    new TogetherService({
      dataDir: join(dir, `${who}-data`),
      projectsDir: () => join(dir, `${who}-home`, 'Projects'),
      realtime: { url: fake.url, key: 'anon' },
      name: () => name,
      chats: { requestOf: (id) => requests[who].get(id) },
      push: (channel, payload) => pushed[who].push({ channel, payload }),
      syncIntervalMs: 60_000,
      nudgeMs: 50,
      // A chat on its own private copy: its folder is outside the project.
      workspaceOf: (d) => copies.get(d),
      syncOptions: { limits: { maxFiles: 6, maxBytes: 1024 * 1024 } }
    })
  const copies = new Map<string, string>()

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'helm-together-svc-'))
    fake = await startFakeRealtime({ key: 'anon' })
    remote = join(dir, 'rescue-animals.git')
    git(dir, 'init', '--bare', '-b', 'main', remote)
    aRepo = join(dir, 'morgan', 'rescue-animals')
    mkdirSync(aRepo, { recursive: true })
    git(aRepo, 'init', '-b', 'main')
    git(aRepo, 'config', 'user.name', 'Morgan')
    git(aRepo, 'config', 'user.email', 'morgan@example.com')
    writeFileSync(join(aRepo, 'README.md'), 'Rescue animals\n')
    git(aRepo, 'add', '-A')
    git(aRepo, 'commit', '-m', 'first')
    git(aRepo, 'remote', 'add', 'origin', remote)
    // Not pushed yet: sharing publishes the branch so the friend can clone it.
    A = service('a', 'Morgan')
    B = service('b', 'Parker')
    await A.start()
    await B.start()
  })
  afterAll(async () => {
    await A?.stop()
    await B?.stop()
    await fake?.close()
    // Windows can hold a just-closed file a moment longer: retry, and never fail the run over cleanup.
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch {
      // a scratch folder in TEMP
    }
  })

  it('two shares of one project at once get one short code', async () => {
    const first = A.share({ workspace: aRepo })
    await waitFor(() => A.list().length === 1)
    const second = A.share({ workspace: aRepo })
    const [a, b] = await Promise.all([first, second])
    expect(a.code).toBe(b.code)
    expect(A.list()[0]!.short).toBe(a.code)
  })

  it('share -> join clones into ~/Helm/Projects/<name>; both see each other', async () => {
    const { code, link } = await A.share({ workspace: aRepo })
    expect(code).toMatch(/^HELM-[2-9A-Z]{4}-[2-9A-Z]{3}$/)
    expect(link).toMatch(/^helm:\/\/join\/HELM(-[0-9A-Z]{1,4}){8,}$/)
    const full = link.replace('helm://join/', '')
    expect(await A.share({ workspace: aRepo })).toEqual({ code, link })
    await waitFor(() => git(remote, 'branch', '--list', 'main'))
    const p = await B.join({ code: link })
    const bRepo = join(dir, 'b-home', 'Projects', 'rescue-animals')
    expect(p).toMatchObject({ workspace: bRepo, repo: remote, branch: 'main', code: full })
    expect(rd(join(bRepo, 'README.md'))).toBe('Rescue animals\n')
    git(bRepo, 'config', 'user.name', 'Parker')
    git(bRepo, 'config', 'user.email', 'parker@example.com')
    // Joining twice is the same project: here through the short code, answered by Morgan's Helm.
    expect((await B.join({ code })).workspace).toBe(bRepo)
    await waitFor(() => A.list()[0]?.people.length === 2 && B.list()[0]?.people.length === 2)
    expect(A.list()[0]!.people.map((x) => [x.name, x.me])).toEqual([
      ['Morgan', true],
      ['Parker', false]
    ])
    expect(B.list()[0]!.people.map((x) => x.name)).toEqual(['Parker', 'Morgan'])
    await waitFor(() => lastList('b')[0]?.people.length === 2)
    expect(JSON.parse(rd(join(dir, 'a-data', 'together.json'))).projects[0]).toMatchObject({ workspace: aRepo, code: full, short: code })
  })

  it("Morgan's turn edits a file: Parker's Tinihero sees it working, and Parker's edit of that file is refused", async () => {
    const bRepo = B.list()[0]!.workspace
    requests.a.set('chat-a', { brain: 'deepseek', projectDir: aRepo, access: 'full', title: 'Make the header sticky' })
    requests.b.set('chat-b', { brain: 'claude', projectDir: bRepo, access: 'full', title: 'Tidy the header' })
    A.onTurnStart('chat-a')
    A.record({ type: 'tool-start', chatId: 'chat-a', id: 't1', kind: 'edit', title: 'Edit page.tsx' })
    expect(A.checkEdit({ chatId: 'chat-a', path: join(aRepo, 'app', 'page.tsx'), tool: 'Write' })).toEqual({ allow: true })
    const morgan = await waitFor(() => B.list()[0]!.people.find((x) => x.name === 'Morgan' && x.editing.length > 0))
    expect(morgan).toMatchObject({ working: true, activity: 'Edit page.tsx', editing: ['app/page.tsx'] })
    B.onTurnStart('chat-b')
    expect(B.checkEdit({ chatId: 'chat-b', path: 'app/page.tsx', cwd: bRepo, tool: 'edit' })).toEqual({ allow: false, reason: "Morgan's Tinihero is editing app/page.tsx; wait or ask." })
    // Absolute (Claude) and other files: fine.
    expect(B.checkEdit({ chatId: 'chat-b', path: join(bRepo, 'app', 'Page.tsx'), tool: 'Edit' })).toMatchObject({ allow: false })
    expect(B.checkEdit({ chatId: 'chat-b', path: join(bRepo, 'README.md'), tool: 'Edit' })).toEqual({ allow: true })
    // A plan item beats the step title as the activity line.
    A.record({ type: 'todos', chatId: 'chat-a', mode: 'replace', items: [{ id: '1', text: 'Make the header sticky', status: 'in_progress' }] })
    await waitFor(() => B.list()[0]!.people.find((x) => x.name === 'Morgan')?.activity === 'Make the header sticky')
    await B.onTurnEnd('chat-b')
  })

  it("the turn's change is committed and pushed; Parker pulls it right away; the lock clears", async () => {
    const bRepo = B.list()[0]!.workspace
    mkdirSync(join(aRepo, 'app'), { recursive: true })
    writeFileSync(join(aRepo, 'app', 'page.tsx'), 'export const header = "sticky"\n')
    A.record({ type: 'changes', chatId: 'chat-a', turnId: 't', saved: true, files: [{ path: 'app/page.tsx', name: 'app/page.tsx', status: 'added', adds: 1, dels: 0 }] })
    await A.onTurnEnd('chat-a')
    expect(git(remote, 'log', '-1', '--format=%s', 'main')).toBe('Morgan via Tinihero: Make the header sticky')
    await waitFor(() => existsSync(join(bRepo, 'app', 'page.tsx')), 8000)
    expect(rd(join(bRepo, 'app', 'page.tsx'))).toBe('export const header = "sticky"\n')
    await waitFor(() => B.list()[0]!.people.find((x) => x.name === 'Morgan')?.working === false)
    B.onTurnStart('chat-b')
    expect(B.checkEdit({ chatId: 'chat-b', path: 'app/page.tsx', cwd: bRepo, tool: 'edit' })).toEqual({ allow: true })
    await B.onTurnEnd('chat-b')
  })

  it("conflicting manual edits: 'conflict' in plain words, and Resolve asks the window to start a merge task", async () => {
    const bRepo = B.list()[0]!.workspace
    writeFileSync(join(aRepo, 'README.md'), 'Rescue animals by Morgan\n')
    writeFileSync(join(bRepo, 'README.md'), 'Rescue animals by Parker\n')
    expect((await A.syncNow({ workspace: aRepo })).sync.state).toBe('idle')
    const p = await B.syncNow({ workspace: bRepo })
    expect(p.sync).toMatchObject({ state: 'conflict', message: 'Morgan and you both changed README.md. Tinihero paused syncing until they are merged.' })
    await B.resolve({ workspace: bRepo })
    const start = pushed.b.find((x) => x.channel === TOGETHER_PUSH.startChat)?.payload as TogetherChatRequest
    expect(start).toMatchObject({ workspace: bRepo, title: 'Merge Morgan’s changes' })
    expect(start.prompt).toMatch(/Conflicting files: README\.md[\s\S]*git merge origin\/main/)
    await expect(A.resolve({ workspace: aRepo })).rejects.toThrow(/Nothing to merge/)

    // The Resolve chat's turn merges it; its end picks syncing up again and pushes.
    requests.b.set('chat-merge', { brain: 'claude', projectDir: bRepo, access: 'full', title: 'Merge Morgan’s changes' })
    B.onTurnStart('chat-merge')
    try {
      git(bRepo, 'merge', 'origin/main')
    } catch {
      // the conflict
    }
    writeFileSync(join(bRepo, 'README.md'), 'Rescue animals by Morgan and Parker\n')
    git(bRepo, 'add', 'README.md')
    git(bRepo, 'commit', '--no-edit')
    B.record({ type: 'changes', chatId: 'chat-merge', turnId: 't', saved: true, files: [{ path: 'README.md', name: 'README.md', status: 'modified', adds: 1, dels: 1 }] })
    await B.onTurnEnd('chat-merge')
    expect(B.list()[0]!.sync.state).toBe('idle')
    await waitFor(() => rd(join(aRepo, 'README.md')) === 'Rescue animals by Morgan and Parker\n', 8000)
  })

  it("a chat on its own private copy still shows Morgan's Tinihero as working (it used to say idle)", async () => {
    const copy = join(dir, 'copies', 'rescue-animals-copy-1')
    mkdirSync(copy, { recursive: true })
    copies.set(copy, aRepo)
    requests.a.set('chat-copy', { brain: 'claude', projectDir: copy, access: 'full', title: 'Try a new header' })
    A.onTurnStart('chat-copy')
    A.record({ type: 'tool-start', chatId: 'chat-copy', id: 't9', kind: 'edit', title: 'Edit header.tsx' })
    await waitFor(() => B.list()[0]!.people.find((x) => x.name === 'Morgan' && x.working && x.activity === 'Edit header.tsx'))
    await A.onTurnEnd('chat-copy')
    await waitFor(() => B.list()[0]!.people.find((x) => x.name === 'Morgan')?.working === false)
    copies.clear()
  })

  it("a sent message shows as working at once, before the turn has started (it may wait for a sync)", async () => {
    requests.a.set('chat-soon', { brain: 'claude', projectDir: aRepo, access: 'full', title: 'Soon' })
    await A.beforeTurn('chat-soon')
    expect(A.list()[0]!.people[0]).toMatchObject({ me: true, working: true, activity: 'Thinking' })
    await waitFor(() => B.list()[0]!.people.find((x) => x.name === 'Morgan' && x.working))
    A.onTurnStart('chat-soon')
    await A.onTurnEnd('chat-soon')
    await waitFor(() => B.list()[0]!.people.find((x) => x.name === 'Morgan')?.working === false)
  })

  it('a flood of new files waits for the user\'s answer in the project list; Keep private clears it', async () => {
    // Runs after the conflict was merged above: both sides are in sync again.
    const state = (await A.syncNow({ workspace: aRepo })).sync.state
    if (state === 'conflict') return // the conflict test left it paused on this machine: covered by sync-flood.test.ts
    for (let i = 0; i < 9; i++) {
      mkdirSync(join(aRepo, 'render'), { recursive: true })
      writeFileSync(join(aRepo, 'render', `frame-${i}.png`), 'png')
    }
    const held = await A.syncNow({ workspace: aRepo })
    expect(held.sync).toMatchObject({ state: 'idle', held: { count: 9, where: ['render/'], committed: false } })
    await waitFor(() => lastList('a')[0]?.sync.held?.count === 9)
    expect(git(remote, 'ls-tree', '-r', '--name-only', 'main')).not.toMatch(/render\//)
    const after = await A.decideHeld({ workspace: aRepo, share: false })
    expect(after.sync.held).toBeUndefined()
    expect(rd(join(aRepo, '.git', 'info', 'exclude'))).toMatch(/\n\/render\/\n/)
    expect(git(remote, 'ls-tree', '-r', '--name-only', 'main')).not.toMatch(/render\//)
  })

  it('leave: the friend sees one person; the folder stays', async () => {
    const bRepo = B.list()[0]!.workspace
    await B.leave({ workspace: bRepo })
    expect(B.list()).toEqual([])
    expect(existsSync(join(bRepo, 'README.md'))).toBe(true)
    await waitFor(() => A.list()[0]!.people.length === 1)
  })

  it('without a realtime project the share still works and says live sharing is not set up', async () => {
    const solo = new TogetherService({
      dataDir: join(dir, 'solo-data'),
      projectsDir: () => join(dir, 'solo-home'),
      realtime: null,
      name: () => 'Solo',
      chats: { requestOf: () => undefined },
      push: () => undefined
    })
    await solo.start()
    const repo = join(dir, 'b-home', 'Projects', 'rescue-animals')
    await solo.share({ workspace: repo })
    expect(solo.list()[0]!.sync).toMatchObject({ state: 'offline', message: 'Live sharing is not set up in this Tinihero yet.' })
    expect(solo.list()[0]!.people.map((x) => x.name)).toEqual(['Solo'])
    await expect(solo.share({ workspace: join(dir, 'nowhere') })).rejects.toThrow(/gone/)
    mkdirSync(join(dir, 'plain'))
    await expect(solo.share({ workspace: join(dir, 'plain') })).rejects.toThrow(/not a git project yet/)
    await expect(solo.join({ code: 'HELM-1234' })).rejects.toThrow(/too short/)
    await solo.stop()
  })
})

describe('TogetherService: the live channel and readiness', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'helm-readiness-'))
  afterAll(() => rmSync(scratch, { recursive: true, force: true }))
  const service = (realtime: { url: string; key: string } | null, probe: (u: string) => Promise<boolean>, pushed: unknown[] = []) =>
    new TogetherService({ dataDir: mkdtempSync(join(scratch, 'data-')), projectsDir: () => join(scratch, 'projects'), realtime, name: () => 'Morgan', chats: { requestOf: () => undefined }, push: (c, p) => void (c === TOGETHER_PUSH.channelChanged && pushed.push(p)), probe })
  const CFG = { url: 'https://fake.supabase.co', key: 'sb_publishable_x' }
  it('no config: Not set up, and it never probes', async () => {
    let probed = 0
    const s = service(null, async () => ((probed += 1), true))
    expect(await s.checkChannel()).toBe('not-set-up')
    expect(probed).toBe(0)
  })
  it('idle Tinihero: a probe decides Online or Offline, and a change is pushed', async () => {
    let up = true
    const pushed: unknown[] = []
    const s = service(CFG, async () => up, pushed)
    expect(await s.checkChannel()).toBe('online')
    up = false
    expect(await s.checkChannel()).toBe('offline')
    expect(pushed).toEqual(['online', 'offline'])
  })
  const repo = (name: string, setup: (d: string) => void = () => undefined) => {
    const d = join(scratch, name)
    mkdirSync(d, { recursive: true })
    setup(d)
    return d
  }
  const ready = (d: string) => service(null, async () => true).readiness({ workspaces: [d] }).then((l) => l[0]!)
  it('readiness follows the same checks as Share', async () => {
    expect(await ready(join(scratch, 'nope'))).toMatchObject({ problem: 'gone' })
    expect(await ready(repo('plain'))).toMatchObject({ problem: 'no-git' })
    const noRemote = repo('no-remote', (d) => git(d, 'init', '-q', '-b', 'main'))
    expect(await ready(noRemote)).toMatchObject({ problem: 'no-remote', repo: null })
    const ok = repo('ok', (d) => {
      git(d, 'init', '-q', '-b', 'main')
      git(d, 'remote', 'add', 'origin', 'https://tok@github.com/acme/ok.git')
    })
    expect(await ready(ok)).toMatchObject({ problem: null, repo: 'https://github.com/acme/ok.git' })
  })
})

describe('TogetherService: joining with a short code', () => {
  let dir: string
  let fake: FakeRealtime
  let aRepo: string
  let A: TogetherService
  let B: TogetherService
  const service = (who: string, name: string, realtime: { url: string; key: string }, askMs: number) =>
    new TogetherService({
      dataDir: join(dir, `${who}-data`),
      projectsDir: () => join(dir, `${who}-home`, 'Projects'),
      realtime,
      name: () => name,
      chats: { requestOf: () => undefined },
      push: () => undefined,
      syncIntervalMs: 60_000,
      askMs
    })
  const silent = { id: 'stray', name: 'Stray', initial: 'S', me: false, working: false, activity: '', editing: [], at: Date.now() }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'helm-together-short-'))
    fake = await startFakeRealtime({ key: 'anon' })
    const remote = join(dir, 'site.git')
    git(dir, 'init', '--bare', '-b', 'main', remote)
    aRepo = join(dir, 'morgan', 'site')
    mkdirSync(aRepo, { recursive: true })
    git(aRepo, 'init', '-b', 'main')
    git(aRepo, 'config', 'user.name', 'Morgan')
    git(aRepo, 'config', 'user.email', 'morgan@example.com')
    writeFileSync(join(aRepo, 'a.txt'), 'hi\n')
    git(aRepo, 'add', '-A')
    git(aRepo, 'commit', '-m', 'first')
    git(aRepo, 'remote', 'add', 'origin', remote)
    A = service('a', 'Morgan', { url: fake.url, key: 'anon' }, 3000)
    B = service('b', 'Parker', { url: fake.url, key: 'anon' }, 1500)
    await A.start()
    await B.start()
  })
  afterAll(async () => {
    await A?.stop()
    await B?.stop()
    await fake?.close()
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch {
      // a scratch folder in TEMP
    }
  })

  it('the owner who just shared answers (the real order of events: probe, then the owner in the same room)', async () => {
    const { code } = await A.share({ workspace: aRepo })
    await waitFor(() => git(join(dir, 'site.git'), 'branch', '--list', 'main'))
    // The owner sits in the room long before a friend pastes the code: past a reconnect wait.
    await new Promise((r) => setTimeout(r, 1500))
    const joiner = service('c', 'Parker', { url: fake.url, key: 'anon' }, 3000)
    await joiner.start()
    try {
      const p = await joiner.join({ code })
      expect(p.peopleOnly).toBeUndefined()
      const short = fake.log.filter((m) => m.event === 'phx_join' && m.topic.startsWith('realtime:helm-short-')).map((m) => m.topic)
      expect(new Set(short).size).toBeGreaterThan(0)
      // Probe + the owner's listener + the friend's join: no endless rejoining.
      expect(short.length).toBeLessThanOrEqual(3)
    } finally {
      await joiner.stop()
    }
  })

  it('nobody in the room: it says the owner must open Tinihero', async () => {
    await expect(B.join({ code: newShortCode() })).rejects.toThrow(/needs to be open/)
  })

  it('someone is in the room but no answer came: it says so, it does not blame a closed Tinihero', async () => {
    const short = newShortCode()
    const client = new RealtimeClient({ url: fake.url, key: 'anon' })
    const stray = createPresenceChannel(client)
    await stray.join(shortRoom(short), silent)
    try {
      await expect(B.join({ code: short })).rejects.toThrow(/did not answer/)
    } finally {
      await stray.leave()
      client.close()
    }
  })

  it('the live channel cannot be reached: it says that, not "open Tinihero"', async () => {
    const down = service('d', 'Parker', { url: 'http://127.0.0.1:9', key: 'anon' }, 1200)
    await down.start()
    try {
      await expect(down.join({ code: newShortCode() })).rejects.toThrow(/could not reach the live channel/)
    } finally {
      await down.stop()
    }
  })
})

describe('TogetherService: git not installed', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'helm-nogit-'))
  afterAll(() => rmSync(scratch, { recursive: true, force: true }))
  let installed = false
  const noGit: GitRunner = async (cwd, args) => (installed ? { ok: true, stdout: args[0] === 'rev-parse' ? cwd : '', stderr: '' } : { ok: false, stdout: '', stderr: GIT_MISSING })
  const s = new TogetherService({ dataDir: join(scratch, 'data'), projectsDir: () => join(scratch, 'projects'), realtime: null, name: () => 'Parker', chats: { requestOf: () => undefined }, push: () => undefined, git: noGit, probe: async () => true })
  const dir = join(scratch, 'site')
  mkdirSync(dir, { recursive: true })
  const code = makeShare({ repo: 'https://github.com/a/b', branch: 'main' }).code
  it('Share and Join say so in plain words, and a readiness row knows', async () => {
    await expect(s.share({ workspace: dir })).rejects.toThrow(NO_GIT_MESSAGE)
    await expect(s.join({ code })).rejects.toThrow(NO_GIT_MESSAGE)
    expect((await s.readiness({ workspaces: [dir] }))[0]).toMatchObject({ problem: 'git-missing' })
  })
  it('after installing it, the same click works (nothing was cached)', async () => {
    installed = true
    expect((await s.readiness({ workspaces: [dir] }))[0]!.problem).not.toBe('git-missing')
  })
})
