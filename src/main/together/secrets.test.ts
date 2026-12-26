/** Private files and the share, on real scratch repos (a bare "GitHub", Morgan's clone, Parker's clone). Every key here is made up. */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runGit, type GitRunner } from './git'
import { publishToGitHub } from './github-publish'
import { isPrivate, leaveSecretsOut, parseRaw } from './secrets'
import { GitSync } from './sync'

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim()
const MARK = 'madeup0'
// Put together here, so this file has no key shape in it.
const KEY = ['sk', 'ant', MARK.repeat(5)].join('-')

let dir: string
let remote: string
let a: string
let b: string
const write = (repo: string, file: string, text: string) => {
  mkdirSync(join(repo, file, '..'), { recursive: true })
  writeFileSync(join(repo, file), text)
}
const as = (repo: string, name: string) => {
  git(repo, 'config', 'user.name', name)
  git(repo, 'config', 'user.email', `${name.toLowerCase()}@example.com`)
}
const sync = (root: string, git: GitRunner = runGit) => new GitSync({ root, branch: 'main', git, author: () => 'Morgan', others: () => ['Parker'], onStatus: () => undefined })
/** Everything the bare repo got, of every commit and file: where the made-up key or a private value would show. */
const leaked = () =>
  git(remote, 'rev-list', '--objects', '--all')
    .split('\n')
    .map((l) => l.split(' ')[0]!)
    .some((sha) => git(remote, 'cat-file', '-t', sha) === 'blob' && git(remote, 'cat-file', 'blob', sha).includes(MARK))
const files = (ref = 'main') => git(remote, 'ls-tree', '-r', '--name-only', ref).split('\n')
const staged = (repo: string) => git(repo, 'diff', '--cached', '--name-only').split('\n').filter(Boolean)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-secrets-'))
  remote = join(dir, 'remote.git')
  git(dir, 'init', '--bare', '-b', 'main', remote)
  a = join(dir, 'morgan')
  b = join(dir, 'parker')
  git(dir, 'init', '-b', 'main', a)
  as(a, 'Morgan')
  write(a, 'README.md', 'first\n')
  write(a, 'config.js', 'export const key = process.env.KEY\n')
  // An old project that already shares its .env: its new values stay here.
  write(a, 'old/.env', 'PORT=1\n')
  git(a, 'add', '-A')
  git(a, 'commit', '-m', 'First version')
  git(a, 'remote', 'add', 'origin', remote)
  git(a, 'push', 'origin', 'main')
  git(dir, 'clone', remote, b)
  as(b, 'Parker')
})
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))

describe('what counts as private', () => {
  it('by name or by a credential in it, and not what only looks close', () => {
    const is = (file: string, text: string) => {
      write(a, file, text)
      return isPrivate(a, file)
    }
    expect(is('.env.local', 'A=1')).toBe(true)
    expect(is('certs/site.pem', 'x')).toBe(true)
    for (const text of [KEY, `const k = "${KEY}"`, `sk-${'0a'.repeat(16)}`, `ghp_${'a1'.repeat(18)}`, `-----BEGIN ${'RSA PRIVATE'} KEY-----`, `sk_${'live'}_${'a1'.repeat(12)}`, `id=AKIA${'A1'.repeat(8)};`]) expect(is('src/x.ts', `first line\n${text}\n`), text).toBe(true)
    for (const text of ['class="sk-example-loading-spinner-with-a-long-name"', `disk-${'0a'.repeat(16)}`, 'sk-ant-...', '-----BEGIN PUBLIC KEY-----', `AIza${'a1'.repeat(18)}`]) expect(is('src/x.ts', text), text).toBe(false)
    expect(isPrivate(a, 'gone/.env')).toBe(false)
  })
  it("reads git's raw lines, a merge's too", () => {
    const [x, y] = ['1'.repeat(40), '2'.repeat(40)]
    const zero = '0'.repeat(40)
    expect(parseRaw(`:000000 100644 ${zero} ${x} A\0a b.txt\0\0\n:100644 000000 ${x} ${zero} D\0gone\0::100644 100644 100755 ${x} ${x} ${y} MM\0m.txt\0:000000 160000 ${zero} ${x} A\0sub\0`)).toEqual([
      { mode: '100644', sha: x, path: 'a b.txt' },
      { mode: '100755', sha: y, path: 'm.txt' }
    ])
  })
})

describe('what is remembered', () => {
  it('a file changed to the same size and the same date is read again', async () => {
    const file = join(a, 'src/k.ts')
    write(a, 'src/k.ts', 'x'.repeat(KEY.length))
    const old = new Date(Date.now() - 60_000)
    utimesSync(file, old, old)
    // Older than the few seconds in which nothing is remembered.
    await new Promise((r) => setTimeout(r, 3200))
    expect(isPrivate(a, 'src/k.ts')).toBe(false)
    writeFileSync(file, KEY)
    utimesSync(file, old, old)
    expect(statSync(file).mtimeMs).toBe(old.getTime())
    expect(isPrivate(a, 'src/k.ts')).toBe(true)
  })

  it('saved files are read once, and a key that came in between is still found, also as a file it knows', async () => {
    const reads: string[] = []
    const seen: GitRunner = (cwd, args, o) => {
      if (args[0] === 'cat-file') reads.push(o!.stream!.input)
      return runGit(cwd, args, o)
    }
    const save = () => {
      git(a, 'add', '-A')
      git(a, 'commit', '-m', 'By hand')
      return leaveSecretsOut({ cwd: a, git: seen })
    }
    write(a, 'hand.js', `by hand ${dir}\n`)
    expect(await save()).toEqual([])
    expect(await leaveSecretsOut({ cwd: a, git: seen })).toEqual([])
    expect(reads).toEqual([`${git(a, 'rev-parse', 'HEAD:hand.js')}\n`])
    write(a, 'ai.js', `${KEY} ${dir}\n`)
    expect(await save()).toEqual(['ai.js'])
    expect(reads).toHaveLength(2)
    write(a, 'again.js', `${KEY} ${dir}\n`)
    rmSync(join(a, 'ai.js'))
    expect(await save()).toEqual(['again.js'])
    expect(reads).toHaveLength(2)
    expect(git(a, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').sort()).toEqual(['README.md', 'config.js', 'hand.js', 'old/.env'])
  })

  it('a file Tinihero just looked at goes out without another read', async () => {
    let reads = 0
    write(a, 'new.js', `new ${dir}\n`)
    write(a, 'README.md', `edited ${dir}\n`)
    const s = await sync(a, (cwd, args, o) => runGit(cwd, args, (args[0] === 'cat-file' && reads++, o))).run()
    expect(s.state).toBe('idle')
    expect(files()).toContain('new.js')
    expect(reads).toBe(0)
  })
})

describe('a sync', () => {
  it('never commits or sends them, new, staged or edited; the rest goes out and the staging stays', async () => {
    write(a, 'notes.txt', `my key: ${KEY}\n`)
    write(a, '.env', `KEY=${MARK}\n`)
    write(a, 'staged.js', `const k = '${KEY}'\n`)
    git(a, 'add', '.env', 'staged.js')
    write(a, 'config.js', `export const key = '${KEY}'\n`)
    write(a, 'old/.env', `PORT=${MARK}\n`)
    write(a, 'README.md', 'second\n')
    write(a, 'src/page.js', 'page\n')
    const before = git(a, 'ls-files', '-s', '.env', 'staged.js')
    const s = await sync(a).run()
    expect(s.state).toBe('idle')
    expect(s.held).toBeUndefined()
    expect(files().sort()).toEqual(['README.md', 'config.js', 'old/.env', 'src/page.js'])
    expect(git(remote, 'show', 'main:README.md')).toBe('second')
    expect(leaked()).toBe(false)
    expect(git(a, 'ls-files', '-s', '.env', 'staged.js')).toBe(before)
    expect(staged(a).sort()).toEqual(['.env', 'staged.js'])
    expect(readFileSync(join(a, 'config.js'), 'utf8')).toContain(KEY)
    // Nothing else to share: no empty commits on every sync.
    const head = git(remote, 'rev-parse', 'main')
    expect((await sync(a).run()).state).toBe('idle')
    expect(git(remote, 'rev-parse', 'main')).toBe(head)
  })

  it("pulls and rebases with a private edit in the way, and gives it back as it was", async () => {
    write(a, 'config.js', `export const key = '${KEY}'\n`)
    git(a, 'add', 'config.js')
    write(a, 'config.js', `export const key = '${KEY}' // later\n`)
    const before = git(a, 'ls-files', '-s', 'config.js')
    write(b, 'parker.md', 'one\n')
    await sync(b).run()
    expect((await sync(a).run()).state).toBe('idle')
    write(b, 'parker.md', 'two\n')
    await sync(b).run()
    write(a, 'README.md', 'mine\n')
    expect((await sync(a).run()).state).toBe('idle')
    expect(readFileSync(join(a, 'parker.md'), 'utf8').trim()).toBe('two')
    expect(readFileSync(join(a, 'config.js'), 'utf8')).toContain('// later')
    expect(git(a, 'ls-files', '-s', 'config.js')).toBe(before)
    expect(git(a, 'stash', 'list')).toBe('')
    expect(git(remote, 'show', 'main:README.md')).toBe('mine')
    expect(leaked()).toBe(false)
  })

  it('takes them out of saved commits that were not sent, also when a later commit removed the file; the commits stay', async () => {
    write(a, '.env', `KEY=${MARK}\n`)
    write(a, 'one.js', 'one\n')
    git(a, 'add', '-A')
    git(a, 'commit', '-m', 'Add one', '--author', 'Ana <ana@example.com>')
    write(a, 'config.js', `export const key = '${KEY}'\n`)
    write(a, 'gone.txt', KEY)
    git(a, 'add', '-A')
    git(a, 'commit', '-m', 'Add a key\n\nWith two lines')
    write(a, 'config.js', 'export const key = env.KEY\n')
    git(a, 'rm', '-q', '--cached', 'gone.txt')
    rmSync(join(a, 'gone.txt'))
    git(a, 'commit', '-am', 'Take the key out')
    const old = git(a, 'rev-parse', 'HEAD')
    const s = await sync(a).run()
    expect(s.state).toBe('idle')
    expect(leaked()).toBe(false)
    expect(files().sort()).toEqual(['README.md', 'config.js', 'old/.env', 'one.js'])
    expect(git(remote, 'show', 'main:config.js')).toBe('export const key = env.KEY')
    expect(git(remote, 'log', '--format=%an: %s', 'main').split('\n')).toEqual(['Morgan: Take the key out', 'Morgan: Add a key', 'Ana: Add one', 'Morgan: First version'])
    expect(git(remote, 'log', '-1', '--skip=1', '--format=%b', 'main')).toBe('With two lines')
    // On this computer nothing is lost: the file, and the old commits.
    expect(readFileSync(join(a, '.env'), 'utf8')).toContain(MARK)
    expect(git(a, 'status', '--porcelain', '--untracked-files=all')).toBe('?? .env')
    expect(git(a, 'for-each-ref', '--format=%(objectname)', 'refs/helm/together/')).toBe(old)
  })

  it('a merge he made himself is sent as a merge, without the key it brought in', async () => {
    git(a, 'checkout', '-q', '-b', 'side')
    write(a, 'side.js', 'side\n')
    write(a, 'server.key', MARK)
    git(a, 'add', '-A')
    git(a, 'commit', '-m', 'Side')
    git(a, 'checkout', '-q', 'main')
    write(a, 'main.js', 'main\n')
    git(a, 'add', '-A')
    git(a, 'commit', '-m', 'Main')
    git(a, 'merge', '-q', '--no-edit', 'side')
    expect((await sync(a).run()).state).toBe('idle')
    expect(leaked()).toBe(false)
    expect(files().sort()).toEqual(['README.md', 'config.js', 'main.js', 'old/.env', 'side.js'])
    expect(git(remote, 'log', '-1', '--format=%P', 'main').split(' ')).toHaveLength(2)
  })

  it('sends nothing when the check itself fails', async () => {
    write(a, 'more.js', `more ${dir}\n`)
    git(a, 'add', '-A')
    git(a, 'commit', '-m', 'By hand')
    const head = git(remote, 'rev-parse', 'main')
    const none = { ok: false, stdout: '', stderr: 'fatal: broken' }
    const broken: Record<string, GitRunner> = {
      'the reading': (cwd, args, o) => (args[0] === 'cat-file' ? Promise.resolve(none) : runGit(cwd, args, o)),
      'the reading, without a word': (cwd, args, o) => (args[0] === 'cat-file' ? Promise.resolve({ ...none, ok: true, stderr: '' }) : runGit(cwd, args, o)),
      'a file git has lost': (cwd, args, o) => runGit(cwd, args, o?.stream ? { ...o, stream: { ...o.stream, input: `${'1'.repeat(40)}\n` } } : o),
      'the list of saved files': (cwd, args, o) => (args.includes('--raw') ? Promise.resolve(none) : runGit(cwd, args, o))
    }
    for (const [what, runner] of Object.entries(broken)) {
      const s = await sync(a, runner).run()
      expect(s.state, what).toBe('error')
      expect(git(remote, 'rev-parse', 'main'), what).toBe(head)
    }
    expect((await sync(a).run()).state).toBe('idle')
    expect(files()).toContain('more.js')
  })

  it('the first upload of a branch checks its whole history', async () => {
    git(remote, 'update-ref', '-d', 'refs/heads/main')
    git(a, 'update-ref', '-d', 'refs/remotes/origin/main')
    write(a, 'id_rsa', MARK)
    git(a, 'add', '-A')
    git(a, 'commit', '-m', 'Oops')
    git(a, 'rm', '-q', 'id_rsa')
    git(a, 'commit', '-m', 'Remove it')
    expect((await sync(a).publishBranch()).state).toBe('idle')
    expect(leaked()).toBe(false)
    // By name an .env is private too, and GitHub does not have this one yet.
    expect(files().sort()).toEqual(['README.md', 'config.js'])
    expect(existsSync(join(a, 'old/.env'))).toBe(true)
  })
})

describe('Put it on GitHub', () => {
  /** `gh repo create --push`, onto a scratch bare repo. */
  const publish = (workspace: string) => {
    remote = join(dir, 'new.git')
    git(dir, 'init', '--bare', '-b', 'main', remote)
    const gh = async (cwd: string) => {
      git(cwd, 'remote', 'add', 'origin', remote)
      git(cwd, 'push', '-q', 'origin', 'HEAD')
      return { ok: true, stdout: '', stderr: '' }
    }
    return publishToGitHub({ workspace, git: runGit, gh, authorName: 'Morgan', onStep: () => undefined })
  }
  const fresh = () => {
    const w = join(dir, 'site')
    git(dir, 'init', '-q', '-b', 'main', w)
    as(w, 'Morgan')
    return w
  }
  it('a first commit leaves out what he had staged, and leaves it staged', async () => {
    const w = fresh()
    write(w, 'index.html', 'hi\n')
    write(w, '.env', MARK)
    write(w, 'app.js', KEY)
    write(w, 'notes.md', KEY)
    git(w, 'add', '.env', 'app.js')
    const { held } = await publish(w)
    expect(held.sort()).toEqual(['.env', 'app.js', 'notes.md'])
    expect(files()).toEqual(['index.html'])
    expect(leaked()).toBe(false)
    expect(staged(w).sort()).toEqual(['.env', 'app.js'])
  })
  it('works when a staged key is all there is', async () => {
    const w = fresh()
    write(w, '.env', MARK)
    git(w, 'add', '.env')
    expect((await publish(w)).held).toEqual(['.env'])
    expect(leaked()).toBe(false)
    expect(staged(w)).toEqual(['.env'])
  })
  it('a project with history goes up without the key an old commit had', async () => {
    const w = fresh()
    write(w, 'index.html', 'hi\n')
    write(w, 'app.js', KEY)
    git(w, 'add', '-A')
    git(w, 'commit', '-m', 'One')
    git(w, 'rm', '-q', 'app.js')
    git(w, 'commit', '-m', 'Two')
    expect((await publish(w)).held).toEqual(['app.js'])
    expect(files()).toEqual(['index.html'])
    expect(git(remote, 'log', '--format=%s', 'main').split('\n')).toEqual(['Two', 'One'])
    expect(leaked()).toBe(false)
  })
})
