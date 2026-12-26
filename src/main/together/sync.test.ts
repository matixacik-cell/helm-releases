import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { gitProblem, heldBack, runGit, type GitRunner } from './git'
import { GitSync, MSG_ASK_OWNER, commitMessage, conflictMessage, integration, planSync, resolvePrompt, shouldSync, type SyncStatus } from './sync'

/** File text with LF endings (Git for Windows checks files out with CRLF). */
const rd = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim()

describe('sync decisions', () => {
  const base = { othersPresent: true, turnRunning: false, state: 'idle' as const }
  it('syncs every tick only while someone else is in; Sync now and sharing always run', () => {
    expect(shouldSync({ ...base, reason: 'tick' })).toBe('run')
    expect(shouldSync({ ...base, reason: 'tick', othersPresent: false })).toBe('skip')
    expect(shouldSync({ ...base, reason: 'turn', othersPresent: false })).toBe('skip')
    expect(shouldSync({ ...base, reason: 'now', othersPresent: false })).toBe('run')
    expect(shouldSync({ ...base, reason: 'share', othersPresent: false })).toBe('run')
  })
  it('never under a running turn (its end syncs), and a conflict stops the timer', () => {
    expect(shouldSync({ ...base, reason: 'tick', turnRunning: true })).toBe('skip')
    expect(shouldSync({ ...base, reason: 'now', turnRunning: true })).toBe('wait')
    expect(shouldSync({ ...base, reason: 'nudge', turnRunning: true })).toBe('wait')
    expect(shouldSync({ ...base, reason: 'tick', state: 'conflict' })).toBe('skip')
    expect(shouldSync({ ...base, reason: 'nudge', state: 'conflict' })).toBe('skip')
    expect(shouldSync({ ...base, reason: 'now', state: 'conflict' })).toBe('run')
  })
  it('plans: wrong branch and half-done merges stop; otherwise commit first when dirty', () => {
    const s = { branch: 'main', midOperation: false, unmerged: [], dirty: true }
    expect(planSync(s, 'main')).toEqual({ commit: true })
    expect(planSync({ ...s, dirty: false }, 'main')).toEqual({ commit: false })
    expect(planSync({ ...s, branch: 'feature' }, 'main')).toEqual({ stop: 'wrong-branch' })
    expect(planSync({ ...s, branch: null }, 'main')).toEqual({ stop: 'wrong-branch' })
    expect(planSync({ ...s, midOperation: true }, 'main')).toEqual({ stop: 'conflict' })
    expect(planSync({ ...s, unmerged: ['a'] }, 'main')).toEqual({ stop: 'conflict' })
    expect([integration(0, 0), integration(2, 0), integration(0, 3), integration(1, 1)]).toEqual(['none', 'none', 'fast-forward', 'rebase'])
  })
  it('plain commit messages and problems', () => {
    expect(commitMessage('Morgan', ['Make the header sticky'])).toBe('Morgan via Tinihero: Make the header sticky')
    expect(commitMessage('Morgan', [])).toBe('Morgan: manual edits')
    expect(commitMessage('Morgan', ['a', 'b', 'c'])).toBe('Morgan via Tinihero: c (+2 more)')
    expect(gitProblem("remote: Permission to a/b.git denied to parker.\nfatal: unable to access 'https://github.com/a/b.git/': The requested URL returned error: 403")).toBe('permission')
    expect(gitProblem("fatal: could not read Username for 'https://github.com': terminal prompts disabled")).toBe('sign-in')
    expect(gitProblem('remote: Repository not found.')).toBe('permission')
    expect(gitProblem(' ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs')).toBe('behind')
    // Two pushes at the same instant: the remote could not lock the branch.
    expect(gitProblem("remote: error: cannot lock ref 'refs/heads/main': is at c90b but expected 08ef\n!\trefs/heads/main:refs/heads/main\t[remote rejected] (failed to update ref)")).toBe('behind')
    expect(gitProblem('remote: error: GH006: Protected branch update failed for refs/heads/main.\n ! [remote rejected] main -> main (protected branch hook declined)')).toBe('other')
    expect(gitProblem("fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com")).toBe('network')
    expect(gitProblem("fatal: couldn't find remote ref main")).toBe('missing-branch')
    expect(conflictMessage(['Parker'], ['README.md'])).toBe('Parker and you both changed README.md. Tinihero paused syncing until they are merged.')
    expect(resolvePrompt({ branch: 'main', remote: 'origin', files: ['a.ts'], others: ['Parker'] })).toMatch(/git merge origin\/main[\s\S]*Do not push[\s\S]*what you kept from each side/)
  })
  it('keeps secrets, installs and OS junk out of automatic commits', () => {
    for (const f of ['.env', '.env.local', 'app/.env.production', 'key.pem', 'id_rsa', 'node_modules/x/index.js', '.DS_Store', 'service-account-prod.json', 'credentials.json']) expect(heldBack(f)).toBe(true)
    for (const f of ['.env.example', 'src/env.ts', 'README.md', 'keys/notes.md', 'app/page.tsx']) expect(heldBack(f)).toBe(false)
  })
})

describe('GitSync on real scratch repos', () => {
  let dir: string
  let remote: string
  let a: string
  let b: string
  const calls: string[][] = []
  const recording: GitRunner = (cwd, args, o) => {
    calls.push(args)
    return runGit(cwd, args, o)
  }
  const statuses = new Map<string, SyncStatus[]>()
  const make = (root: string, author: string, others = ['Friend']) =>
    new GitSync({
      root,
      branch: 'main',
      git: recording,
      author: () => author,
      others: () => others,
      onStatus: (s) => statuses.set(root, [...(statuses.get(root) ?? []), s])
    })
  const write = (repo: string, file: string, text: string) => {
    mkdirSync(join(repo, file, '..'), { recursive: true })
    writeFileSync(join(repo, file), text)
  }
  const remoteLog = () => git(remote, 'log', '--format=%s', 'main').split('\n')

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'helm-together-sync-'))
    remote = join(dir, 'remote.git')
    git(dir, 'init', '--bare', '-b', 'main', remote)
    const seed = join(dir, 'seed')
    git(dir, 'init', '-b', 'main', seed)
    git(seed, 'config', 'user.name', 'Seed')
    git(seed, 'config', 'user.email', 'seed@example.com')
    write(seed, 'README.md', 'line one\nline two\n')
    git(seed, 'add', '-A')
    git(seed, 'commit', '-m', 'first')
    git(seed, 'remote', 'add', 'origin', remote)
    git(seed, 'push', 'origin', 'main')
    a = join(dir, 'a')
    b = join(dir, 'b')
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
    // Windows can hold a just-closed file a moment longer: retry, and never fail the run over cleanup.
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch {
      // a scratch folder in TEMP
    }
  })

  it("a Tinihero turn's changes go out as 'Morgan via Tinihero: <title>'; the friend fast-forwards", async () => {
    const sa = make(a, 'Morgan', ['Parker'])
    write(a, 'app/page.tsx', 'export default 1\n')
    sa.noteTurn('Make the header sticky')
    const s = await sa.run()
    expect(s).toMatchObject({ state: 'idle' })
    expect(s.lastAt).toBeGreaterThan(0)
    expect(remoteLog()[0]).toBe('Morgan via Tinihero: Make the header sticky')
    const sb = make(b, 'Parker', ['Morgan'])
    expect((await sb.run()).state).toBe('idle')
    expect(rd(join(b, 'app/page.tsx'))).toBe('export default 1\n')
    expect(statuses.get(a)?.map((x) => x.state)).toEqual(['syncing', 'idle'])
  })

  it('manual edits are committed first (nothing stashed); both sides rebase into one straight line', async () => {
    const sa = make(a, 'Morgan')
    const sb = make(b, 'Parker')
    write(b, 'notes.md', 'from parker\n')
    expect((await sb.run()).state).toBe('idle')
    write(a, 'other.md', 'from morgan\n')
    expect((await sa.run()).state).toBe('idle')
    expect(remoteLog().slice(0, 2)).toEqual(['Morgan: manual edits', 'Parker: manual edits'])
    // Straight history: no merge commits.
    expect(git(remote, 'log', '--merges', '--format=%s', 'main')).toBe('')
    expect(git(a, 'status', '--porcelain')).toBe('')
  })

  it('secret-looking new files stay on this computer, untracked, with a note', async () => {
    const sb = make(b, 'Parker')
    write(b, '.env', 'KEY=secret\n')
    write(b, 'docs/plan.md', 'plan\n')
    const s = await sb.run()
    expect(s.state).toBe('idle')
    expect(s.message).toMatch(/Kept \.env on this computer/)
    expect(git(remote, 'ls-tree', '-r', '--name-only', 'main')).not.toMatch(/\.env/)
    expect(git(remote, 'ls-tree', '-r', '--name-only', 'main')).toMatch(/docs\/plan\.md/)
    rmSync(join(b, '.env'))
  })

  it("a conflict stops syncing, undoes the half rebase (nothing lost), and picks up once it is merged", async () => {
    const sa = make(a, 'Morgan', ['Parker'])
    const sb = make(b, 'Parker', ['Morgan'])
    await sa.run()
    await sb.run()
    write(a, 'README.md', 'line one by morgan\nline two\n')
    write(b, 'README.md', 'line one by parker\nline two\n')
    expect((await sa.run()).state).toBe('idle')
    const c = await sb.run()
    expect(c).toMatchObject({ state: 'conflict', conflictFiles: ['README.md'] })
    expect(c.message).toBe('Morgan and you both changed README.md. Tinihero paused syncing until they are merged.')
    expect(existsSync(join(b, '.git', 'rebase-merge'))).toBe(false)
    // A queued run (a friend's nudge mid-sync) does not start again over the conflict.
    const seen = statuses.get(b)!.length
    const [first, queued] = await Promise.all([sb.run(), sb.run()])
    expect([first.state, queued.state]).toEqual(['conflict', 'conflict'])
    expect(statuses.get(b)!.length - seen).toBe(2) // syncing, conflict: one run
    expect(git(b, 'status', '--porcelain')).toBe('')
    expect(git(b, 'log', '-1', '--format=%s')).toBe('Parker: manual edits')
    expect(rd(join(b, 'README.md'))).toContain('by parker')
    expect(await sb.resolved()).toBe(false)

    // What the Resolve chat does: merge, keep both, commit.
    try {
      git(b, 'merge', `origin/main`)
    } catch {
      // conflict expected
    }
    expect(await sb.resolved()).toBe(false)
    write(b, 'README.md', 'line one by morgan and parker\nline two\n')
    git(b, 'add', 'README.md')
    git(b, 'commit', '--no-edit')
    expect(await sb.resolved()).toBe(true)
    expect((await sb.run()).state).toBe('idle')
    expect((await sa.run()).state).toBe('idle')
    expect(rd(join(a, 'README.md'))).toBe('line one by morgan and parker\nline two\n')
  }, 20_000)

  it('never on another branch: switching branches stops it with a plain line, nothing committed there', async () => {
    const sb = make(b, 'Parker')
    git(b, 'checkout', '-b', 'experiment')
    write(b, 'x.md', 'x\n')
    const s = await sb.run()
    expect(s).toMatchObject({ state: 'error' })
    expect(s.message).toMatch(/You are on experiment\. Tinihero syncs main only/)
    expect(git(b, 'log', '-1', '--format=%s')).not.toMatch(/manual edits/)
    rmSync(join(b, 'x.md'))
    git(b, 'checkout', 'main')
  })

  it('calls run one at a time and coalesce; never --force, never another branch on the remote', async () => {
    const sa = make(a, 'Morgan')
    write(a, 'y.md', 'y\n')
    const [r1, r2, r3] = await Promise.all([sa.run(), sa.run(), sa.run()])
    expect([r1.state, r2.state, r3.state]).toEqual(['idle', 'idle', 'idle'])
    const flat = calls.map((c) => c.join(' '))
    expect(flat.some((c) => /--force|\s-f(\s|$)|\+refs\/heads\/[^:]+:refs\/heads/.test(c) && c.startsWith('push'))).toBe(false)
    expect(flat.filter((c) => c.startsWith('push')).every((c) => c.endsWith('refs/heads/main:refs/heads/main'))).toBe(true)
    expect(git(remote, 'branch', '--format=%(refname:short)')).toBe('main')
  })

  it("a push GitHub refuses for permissions says: Ask the owner to add you on GitHub.", async () => {
    const hooks = join(remote, 'hooks')
    writeFileSync(join(hooks, 'pre-receive'), '#!/bin/sh\necho "Permission to acme/rescue-animals.git denied to parker." >&2\nexit 1\n')
    chmodSync(join(hooks, 'pre-receive'), 0o755)
    try {
      const sb = make(b, 'Parker')
      await sb.run()
      write(b, 'z.md', 'z\n')
      const s = await sb.run()
      expect(s).toMatchObject({ state: 'error', message: MSG_ASK_OWNER })
    } finally {
      rmSync(join(hooks, 'pre-receive'))
    }
  })
})
