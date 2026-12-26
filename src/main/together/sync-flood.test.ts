/**
 * The flood guard and the stuck push on real scratch repos (a bare "GitHub", Morgan's clone, Parker's clone).
 * What happened for real: a skill wrote a 130 MB Chrome profile into a shared project, Helm committed it,
 * and a push with a 60 s limit died and restarted forever under a plain "Syncing…".
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { gitProblem, runGit, type GitResult, type GitRunner } from './git'
import { GitSync, keptMessage, retryWaitMs, stuckMessage, type SyncStatus } from './sync'

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim()

describe('plain words', () => {
  it('a stuck send says how much, who is waiting and why', () => {
    expect(stuckMessage({ bytes: 130 * 1024 * 1024, others: ['Parker'], why: 'slow', limitMs: 23 * 60_000 })).toBe("Can't send 130 MB to GitHub, so the share is stuck. Parker is not getting your changes. It did not finish in 23 min.")
    expect(stuckMessage({ bytes: 4 * 1024 * 1024, others: ['Parker', 'Ana'], why: 'too-big' })).toBe("Can't send 4 MB to GitHub, so the share is stuck. Parker and Ana are not getting your changes. GitHub refuses a file over 100 MB.")
    expect(stuckMessage({ bytes: 0, others: [], why: 'other', detail: 'pack-objects died' })).toBe("Can't send your changes to GitHub, so the share is stuck. Nobody is getting your changes. Git said: pack-objects died")
    expect(stuckMessage({ bytes: 2048, others: ['Parker'], why: 'network' })).toMatch(/Tinihero cannot reach GitHub\.$/)
  })
  it('kept files are named by folder, not by their thousands of files', () => {
    expect(keptMessage(['.taste-skill/chrome-cons/run-1/Default/a', '.taste-skill/chrome-cons/run-1/Default/b', '.env'])).toBe("Kept .taste-skill/, .env on this computer (private, a tool's leftovers, or too big to share).")
    expect(keptMessage([])).toBe('')
  })
  it('GitHub refusing a big file is its own problem, and the waits grow: 1, 2, 4, 8, 15 minutes', () => {
    expect(gitProblem('remote: error: GH001: Large files detected. You may want to try Git Large File Storage.\n ! [remote rejected] main -> main (pre-receive hook declined)')).toBe('too-big')
    expect(gitProblem("remote: error: File model.bin is 136.00 MB; this exceeds GitHub's file size limit of 100.00 MB")).toBe('too-big')
    expect(gitProblem('error: RPC failed; HTTP 413 curl 22 The requested URL returned error: 413')).toBe('too-big')
    expect([1, 2, 3, 4, 5, 9].map((n) => retryWaitMs(n) / 60_000)).toEqual([1, 2, 4, 8, 15, 15])
  })
})

describe('GitSync: junk, floods and a push that cannot finish', () => {
  let dir: string
  let remote: string
  let a: string
  let b: string
  /** What the fake "slow GitHub" does to a push: null = the real push. */
  let pushAs: ((cwd: string) => Promise<GitResult>) | null = null
  const calls: { cwd: string; args: string[]; timeoutMs?: number }[] = []
  const runner: GitRunner = (cwd, args, o) => {
    calls.push({ cwd, args, ...(o?.timeoutMs ? { timeoutMs: o.timeoutMs } : {}) })
    // Only Morgan's pushes meet the fake "slow GitHub"; Parker's go through.
    if (args[0] === 'push' && pushAs && cwd === a) return pushAs(cwd)
    return runGit(cwd, args, o)
  }
  const pushes = (cwd: string) => calls.filter((c) => c.cwd === cwd && c.args[0] === 'push')
  const statuses = new Map<string, SyncStatus[]>()
  let clock = 0
  const LIMITS = { maxFiles: 5, maxBytes: 64 * 1024 }
  const make = (root: string, author: string, others: string[], extra: { mayMove?: () => boolean; pushLimitMs?: (b: number) => number } = {}) =>
    new GitSync({ root, branch: 'main', git: runner, author: () => author, others: () => others, now: () => Date.now() + clock, limits: LIMITS, onStatus: (s) => statuses.set(root, [...(statuses.get(root) ?? []), s]), ...extra })
  const write = (repo: string, file: string, text: string) => {
    mkdirSync(join(repo, file, '..'), { recursive: true })
    writeFileSync(join(repo, file), text)
  }
  const onRemote = () => git(remote, 'ls-tree', '-r', '--name-only', 'main').split('\n')
  const remoteHead = () => git(remote, 'rev-parse', 'main')
  const untracked = (repo: string) => git(repo, 'status', '--porcelain', '--untracked-files=all').split('\n').filter((l) => l.startsWith('??')).map((l) => l.slice(3))

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'helm-together-flood-'))
    remote = join(dir, 'remote.git')
    git(dir, 'init', '--bare', '-b', 'main', remote)
    const seed = join(dir, 'seed')
    git(dir, 'init', '-b', 'main', seed)
    git(seed, 'config', 'user.name', 'Seed')
    git(seed, 'config', 'user.email', 'seed@example.com')
    write(seed, 'README.md', 'first version\n')
    git(seed, 'add', '-A')
    git(seed, 'commit', '-m', 'First version')
    git(seed, 'remote', 'add', 'origin', remote)
    git(seed, 'push', 'origin', 'main')
    a = join(dir, 'morgan')
    b = join(dir, 'parker')
    git(dir, 'clone', remote, a)
    git(dir, 'clone', remote, b)
    for (const [r, n] of [
      [a, 'Morgan'],
      [b, 'Parker']
    ] as const) {
      git(r, 'config', 'user.name', n)
      git(r, 'config', 'user.email', `${n.toLowerCase()}@example.com`)
    }
  })
  afterAll(() => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch {
      // a scratch folder in TEMP
    }
  })
  beforeEach(() => {
    pushAs = null
    calls.length = 0
    statuses.clear()
  })

  it("a skill's Chrome profile and scratch folder stay on this computer; the user's own new file goes out", async () => {
    const sa = make(a, 'Morgan', ['Parker'])
    // What the taste skill really left in the user's project.
    for (let i = 0; i < 12; i++) write(a, `.taste-skill/chrome-cons/run-3302-mwawtgws/Default/Cache/Cache_Data/f_${i}`, 'x'.repeat(2000))
    write(a, '.taste-skill/chrome-cons/run-3302-mwawtgws/Local State', '{}')
    write(a, '.taste-skill/consistency/report.json', '{}')
    // Any other tool's profile, in a folder with an innocent name.
    write(a, 'shots/browser-data/Local State', '{}')
    write(a, 'shots/browser-data/First Run', '')
    for (let i = 0; i < 8; i++) write(a, `shots/browser-data/Default/blob_${i}`, 'y'.repeat(500))
    write(a, 'tools/__pycache__/gen.cpython-314.pyc', 'pyc')
    write(a, 'src/hero.tsx', 'export const hero = 1\n')
    const s = await sa.run()
    expect(s.state).toBe('idle')
    expect(s.held).toBeUndefined()
    expect(s.message).toMatch(/^Kept .* on this computer \(private, a tool's leftovers, or too big to share\)\.$/)
    expect(onRemote().sort()).toEqual(['README.md', 'src/hero.tsx'])
    // Still there, still untracked: nothing was deleted.
    expect(untracked(a).length).toBe(12 + 1 + 1 + 2 + 8 + 1)
    for (const d of ['.taste-skill', 'shots', 'tools']) rmSync(join(a, d), { recursive: true, force: true })
  })

  it('a flood of new files is held, not committed silently; the rest still syncs; Share them sends it', async () => {
    const sa = make(a, 'Morgan', ['Parker'])
    for (let i = 0; i < 12; i++) write(a, `assets/icons/icon-${i}.svg`, '<svg/>\n')
    write(a, 'notes.md', 'notes\n')
    const s = await sa.run()
    expect(s).toMatchObject({ state: 'idle', held: { count: 12, where: ['assets/icons/'], committed: false } })
    expect(onRemote()).toContain('notes.md')
    expect(onRemote().some((f) => f.startsWith('assets/'))).toBe(false)
    // It keeps saying so on every sync until the user answers.
    expect((await sa.run()).held).toMatchObject({ count: 12 })
    sa.decide(true)
    expect(sa.status.held).toBeUndefined()
    const after = await sa.run({ interactive: true })
    expect(after.state).toBe('idle')
    expect(after.held).toBeUndefined()
    expect(onRemote().filter((f) => f.startsWith('assets/icons/')).length).toBe(12)
    // One more file in the folder the user said yes to: no question again.
    write(a, 'assets/icons/icon-99.svg', '<svg/>\n')
    for (let i = 0; i < 6; i++) write(a, `assets/icons/more-${i}.svg`, '<svg/>\n')
    expect((await sa.run()).held).toBeUndefined()
    expect(onRemote().filter((f) => f.startsWith('assets/icons/')).length).toBe(19)
  })

  it("Keep private hides them through git's own local ignore file: no question again, nothing shared, nothing deleted", async () => {
    const sa = make(a, 'Morgan', ['Parker'])
    for (let i = 0; i < 9; i++) write(a, `render out/frame [${i}].png`, 'png')
    write(a, 'big.bin', 'z'.repeat(70 * 1024))
    const s = await sa.run()
    expect(s.held).toMatchObject({ count: 10, committed: false })
    expect(s.held!.where.sort()).toEqual(['big.bin', 'render out/'])
    const head = remoteHead()
    sa.decide(false)
    const after = await sa.run()
    expect(after).toMatchObject({ state: 'idle' })
    expect(after.held).toBeUndefined()
    expect(remoteHead()).toBe(head)
    expect(readFileSync(join(a, '.git', 'info', 'exclude'), 'utf8')).toMatch(/# Kept on this computer by Tinihero \(Work together\)[^\n]*\n(\/big\.bin\n\/render out\/\n|\/render out\/\n\/big\.bin\n)/)
    expect(git(a, 'status', '--porcelain', '--untracked-files=all')).toBe('')
    expect(existsSync(join(a, 'render out', 'frame [3].png'))).toBe(true)
    expect((await sa.run()).held).toBeUndefined()
  })

  it('a flood already saved but not sent (an older Tinihero, or by hand) stops before the push; pulling goes on; Leave them out sends the rest', async () => {
    const sa = make(a, 'Morgan', ['Parker'])
    const sb = make(b, 'Parker', ['Morgan'])
    await sb.run()
    // Helm 0.1.9 committed the skill's Chrome profile in three commits over a day.
    write(a, 'src/page.tsx', 'export default 1\n')
    for (let i = 0; i < 7; i++) write(a, `.taste-skill/chrome-cons/run-3302-mwawtgws/Default/Cache/f_${i}`, 'c'.repeat(3000))
    git(a, 'add', '-A')
    git(a, 'commit', '-m', 'Morgan via Tinihero: Make the hero')
    for (let i = 0; i < 6; i++) write(a, `.taste-skill/chrome-cons/run-3302-mwawtgws/GrShaderCache/data_${i}`, 'g'.repeat(9000))
    write(a, '.taste-skill/consistency/report.json', '{}')
    git(a, 'add', '-A')
    git(a, 'commit', '-m', 'Morgan: manual edits')
    write(a, 'src/page.tsx', 'export default 2\n')
    git(a, 'commit', '-am', 'Morgan via Tinihero: Fix the hero')
    const before = remoteHead()

    const s = await sa.run()
    expect(s.state).toBe('error')
    expect(s.held).toMatchObject({ count: 14, committed: true, where: ['.taste-skill/chrome-cons/run-3302-mwawtgws/'] })
    expect(s.message).toMatch(/^Not sent: your saved changes add 14 new files \(\d+ KB\), mostly in \.taste-skill\/chrome-cons\/run-3302-mwawtgws\/\. That is a lot for one share, so Tinihero is asking first\.$/)
    expect(pushes(a).length).toBe(0)
    expect(remoteHead()).toBe(before)

    // Parker keeps working: the user's change still arrives, and the words stay (no "Syncing…" in between).
    write(b, 'parker.md', 'from parker\n')
    expect((await sb.run()).state).toBe('idle')
    statuses.set(a, [])
    const again = await sa.run()
    expect(existsSync(join(a, 'parker.md'))).toBe(true)
    expect(again).toMatchObject({ state: 'error', held: { committed: true, count: 14 } })
    expect(statuses.get(a)!.map((x) => x.state)).toEqual(['error'])
    expect(pushes(a).length).toBe(0)

    sa.decide(false)
    const after = await sa.run({ interactive: true })
    expect(after).toMatchObject({ state: 'idle' })
    expect(after.held).toBeUndefined()
    const files = onRemote()
    expect(files).toContain('src/page.tsx')
    expect(files).toContain('parker.md')
    expect(files.some((f) => f.startsWith('.taste-skill/'))).toBe(false)
    expect(git(remote, 'show', 'main:src/page.tsx')).toBe('export default 2')
    // One commit instead of three, with the user's last title; nothing forced, Parker's commit under it.
    expect(git(remote, 'log', '--format=%s', '-2', 'main').split('\n')).toEqual(['Morgan via Tinihero: Fix the hero (+2 more)', 'Parker: manual edits'])
    expect(calls.some((c) => c.args[0] === 'push' && c.args.some((x) => /--force|^-f$|^\+/.test(x)))).toBe(false)
    // Nothing lost: the files are on disk, and the old commits are still reachable.
    expect(existsSync(join(a, '.taste-skill/chrome-cons/run-3302-mwawtgws/Default/Cache/f_3'))).toBe(true)
    const kept = git(a, 'for-each-ref', '--format=%(refname)', 'refs/helm/together/').split('\n')
    expect(kept.length).toBe(1)
    expect(git(a, 'ls-tree', '-r', '--name-only', kept[0]!)).toContain('.taste-skill/chrome-cons/run-3302-mwawtgws/Default/Cache/f_3')
    expect(git(a, 'log', '--format=%s', '-3', kept[0]!).split('\n')).toEqual(['Morgan via Tinihero: Fix the hero', 'Morgan: manual edits', 'Morgan via Tinihero: Make the hero'])
    // The profile is hidden by the local ignore file; the one other leftover is plain junk that no sync picks up.
    expect(untracked(a)).toEqual(['.taste-skill/consistency/report.json'])
    expect((await sa.run()).held).toBeUndefined()
    expect((await sb.run()).state).toBe('idle')
    expect(readFileSync(join(b, 'src/page.tsx'), 'utf8').trim()).toBe('export default 2')
    rmSync(join(a, '.taste-skill'), { recursive: true, force: true })
  })

  it('Send anyway sends a saved flood as it is', async () => {
    const sa = make(a, 'Morgan', ['Parker'])
    for (let i = 0; i < 9; i++) write(a, `public/photos/p${i}.jpg`, 'jpg')
    git(a, 'add', '-A')
    git(a, 'commit', '-m', 'photos')
    expect((await sa.run()).held).toMatchObject({ committed: true, count: 9, where: ['public/photos/'] })
    sa.decide(true)
    expect((await sa.run({ interactive: true })).state).toBe('idle')
    expect(onRemote().filter((f) => f.startsWith('public/photos/')).length).toBe(9)
  })

  it('a push that cannot finish: one quiet second try, then plain words that stay; Tinihero waits longer between tries, pulling goes on, Try again sends', async () => {
    const sb = make(b, 'Parker', ['Morgan'])
    await sb.run()
    const sa = make(a, 'Morgan', ['Parker'], { pushLimitMs: () => 60_000 })
    await sa.run()
    // GitHub never answers: the push runs into its time limit.
    pushAs = async () => ({ ok: false, stdout: '', stderr: '', timedOut: true })
    write(a, 'src/slow.ts', 'export const slow = 1\n')
    statuses.set(a, [])
    const s = await sa.run()
    expect(pushes(a).length).toBe(2)
    expect(pushes(a)[0]!.timeoutMs).toBe(60_000)
    expect(s.state).toBe('error')
    expect(s.stuck).toMatchObject({ tries: 2 })
    expect(s.message).toBe("Can't send your changes to GitHub, so the share is stuck. Parker is not getting your changes. It did not finish in 1 min.")
    // The next ticks: no new push yet (it waits a minute, then two...), the words stay, and never a bare "Syncing…".
    statuses.set(a, [])
    await sa.run()
    await sa.run()
    expect(pushes(a).length).toBe(2)
    expect(statuses.get(a)!.map((x) => x.state)).toEqual(['error', 'error'])
    expect(sa.status.stuck).toMatchObject({ tries: 2 })
    // Parker's work still comes in while the send is stuck.
    write(b, 'from-parker.md', 'hi\n')
    await sb.run()
    await sa.run()
    expect(existsSync(join(a, 'from-parker.md'))).toBe(true)
    expect(sa.status.state).toBe('error')
    // After the wait Helm tries again on its own (one try: no double try once it is on screen).
    clock += 2 * 60_000 + 1000
    await sa.run()
    expect(pushes(a).length).toBe(3)
    expect(sa.status.stuck).toMatchObject({ tries: 3 })
    // Try again (the user's click) does not wait, and with GitHub back it goes through.
    pushAs = null
    const ok = await sa.run({ interactive: true })
    expect(ok.state).toBe('idle')
    expect(ok.stuck).toBeUndefined()
    expect(onRemote()).toContain('src/slow.ts')
    clock = 0
  })

  it('the time limit of a push follows its size, and a long send says what it is doing', async () => {
    const sa = make(a, 'Morgan', ['Parker'])
    await sa.run()
    // 6 MB of noise in one commit the user made themselves (under no flood limit here: the user said yes to the folder).
    const noise = Buffer.alloc(6 * 1024 * 1024)
    for (let i = 0; i < noise.length; i += 4) noise.writeUInt32LE((Math.imul(i + 1, 2654435761) ^ (i >>> 3)) >>> 0, i)
    mkdirSync(join(a, 'media'), { recursive: true })
    writeFileSync(join(a, 'media', 'clip.bin'), noise)
    expect((await sa.run()).held).toMatchObject({ count: 1, where: ['media/clip.bin'] })
    sa.decide(true)
    statuses.set(a, [])
    calls.length = 0
    const s = await sa.run()
    expect(s.state).toBe('idle')
    const limit = pushes(a)[0]!.timeoutMs!
    // About 6 MB at 100 KB/s on top of the minute: far more than the old fixed 60 s.
    expect(limit).toBeGreaterThan(100_000)
    expect(limit).toBeLessThan(140_000)
    expect(statuses.get(a)!.some((x) => x.state === 'syncing' && /^Sending \d+(\.\d)? MB to GitHub\. This can take a few minutes\.$/.test(x.message ?? ''))).toBe(true)
  })

  it('a turn does not wait for a long send, and nothing moves files under a turn that started meanwhile', async () => {
    const sa = make(a, 'Morgan', ['Parker'], { mayMove: () => !turn })
    let turn = false
    let release: (r: GitResult) => void = () => undefined
    pushAs = () => new Promise<GitResult>((resolve) => (release = resolve))
    write(a, 'src/long.ts', 'export const long = 1\n')
    const first = sa.run()
    await expect.poll(() => pushes(a).length).toBe(1)
    // Sending: busy, but no longer touching the user's files.
    expect(sa.busy).toBe(true)
    expect(sa.moving).toBe(false)
    // A turn starts; a friend's "pushed" nudge queues another sync.
    turn = true
    const queued = sa.run()
    const before = calls.length
    release({ ok: false, stdout: '', stderr: ' ! [rejected] main -> main (fetch first)' })
    await first
    await queued
    // Rejected as "behind": the second fetch + rebase must not run under the turn, and neither does the queued sync.
    expect(calls.slice(before).filter((c) => c.args[0] === 'fetch' || c.args[0] === 'rebase' || c.args[0] === 'commit').length).toBe(0)
    turn = false
    pushAs = null
    expect((await sa.run()).state).toBe('idle')
    expect(onRemote()).toContain('src/long.ts')
  })
})
