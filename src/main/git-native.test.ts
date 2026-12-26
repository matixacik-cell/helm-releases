import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { beginTurn, changedFiles, endTurn, findRepo, peekTurn, planUndo, refName, snapshot, undoTurn, type Repo } from './checkpoints'
import { helmToolsName } from './native-tools'
import { parseStatus } from './together/sync'

const binary = join(process.cwd(), 'native', 'helm-tools', 'target', 'release', helmToolsName())
const built = existsSync(binary)

function repoAt(dir: string) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'T')
  git('config', 'user.email', 't@t')
  git('config', 'core.autocrlf', 'false')
  return git
}

describe('save points', () => {
  let dir: string
  let git: ReturnType<typeof repoAt>
  const saved = process.env.HELM_TOOLS_BIN
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'helm-gitnative-'))
    git = repoAt(dir)
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'first')
  })
  afterEach(() => {
    if (saved === undefined) delete process.env.HELM_TOOLS_BIN
    else process.env.HELM_TOOLS_BIN = saved
    rmSync(dir, { recursive: true, force: true })
  })
  const modes = [['git', () => delete process.env.HELM_TOOLS_BIN], ...(built ? ([['helm-tools', () => (process.env.HELM_TOOLS_BIN = binary)]] as const) : [])] as const

  describe.each(modes)('with %s', (_name, use) => {
    beforeEach(() => void use())
    it('a save point is a real commit under its ref, and the repo stays clean', async () => {
      const repo = (await findRepo(dir))!
      const ref = refName('chat', 'turn', 'before')
      const commit = await snapshot(repo, ref)
      expect(git('rev-parse', ref).trim()).toBe(commit)
      expect(git('cat-file', '-t', commit).trim()).toBe('commit')
      expect(git('log', '-1', '--format=%an|%ae|%s', commit).trim()).toBe(`Tinihero|helm@localhost|Tinihero save point ${ref}`)
      expect(git('rev-parse', `${commit}^{tree}`).trim()).toBe(git('rev-parse', 'HEAD^{tree}').trim())
      expect(git('status', '--porcelain')).toBe('')
      git('fsck', '--strict')
    })
    it('a whole turn: changes, undo, and gc leaves it all readable', async () => {
      const cp = await beginTurn('c1', dir)
      writeFileSync(join(dir, 'a.txt'), 'two\n')
      writeFileSync(join(dir, 'new.txt'), 'n\n')
      expect(await peekTurn(cp)).toEqual({ files: 2, adds: 2, dels: 1 })
      const end = await endTurn(cp)
      expect(end.saved).toBe(true)
      expect(end.files.map((f) => [f.path, f.status, f.adds, f.dels])).toEqual([['a.txt', 'modified', 1, 1], ['new.txt', 'added', 1, 0]])
      git('fsck', '--strict')
      git('gc', '-q', '--prune=now')
      const plan = await planUndo(dir, 'c1', cp.turnId)
      expect(plan.restore.map((f) => f.path).sort()).toEqual(['a.txt', 'new.txt'])
      expect((await undoTurn(dir, 'c1', cp.turnId)).restored.sort()).toEqual(['a.txt', 'new.txt'])
      expect(existsSync(join(dir, 'new.txt'))).toBe(false)
    })
    it('a turn that changed nothing leaves no refs', async () => {
      const cp = await beginTurn('c2', dir)
      await endTurn(cp)
      expect(git('for-each-ref', 'refs/helm/')).toBe('')
    })
    it('undo leaves a file changed again since', async () => {
      const cp = await beginTurn('c3', dir)
      writeFileSync(join(dir, 'a.txt'), 'turn\n')
      writeFileSync(join(dir, 'b.txt'), 'b\n')
      await endTurn(cp)
      writeFileSync(join(dir, 'a.txt'), 'later\n')
      const plan = await planUndo(dir, 'c3', cp.turnId)
      expect(plan.skip.map((f) => f.path)).toEqual(['a.txt'])
      expect(plan.restore.map((f) => f.path)).toEqual(['b.txt'])
    })
    it('binary files and odd names are reported', async () => {
      const cp = await beginTurn('c4', dir)
      writeFileSync(join(dir, 'b.bin'), Buffer.from([0, 1, 2]))
      const odd = process.platform === 'win32' ? 'with space.txt' : 'with space\ttab.txt'
      writeFileSync(join(dir, odd), 'x\n')
      writeFileSync(join(dir, 'café.txt'), 'x\n')
      const { files } = await endTurn(cp)
      expect(files.map((f) => f.path).sort()).toEqual(['b.bin', 'café.txt', odd])
      expect(files.find((f) => f.path === 'b.bin')).toMatchObject({ binary: true, status: 'added' })
    })
    it('deleting the repo is noticed, and a folder that gains its own repo too', async () => {
      const sub = join(dir, 'sub')
      mkdirSync(sub)
      expect((await findRepo(sub))!.spec).toBe('sub')
      repoAt(sub)
      expect((await findRepo(sub))!.spec).toBe('.')
      rmSync(join(sub, '.git'), { recursive: true, force: true })
      expect((await findRepo(sub))!.spec).toBe('sub')
    })
    it('a linked worktree keeps its refs and objects in the shared repo', async () => {
      const wt = `${dir}-wt`
      git('worktree', 'add', '-q', wt, '-b', 'side')
      try {
        const repo = (await findRepo(wt))!
        const ref = refName('w', 't', 'before')
        const commit = await snapshot(repo, ref)
        expect(git('rev-parse', ref).trim()).toBe(commit)
        git('fsck', '--strict')
      } finally {
        git('worktree', 'remove', '--force', wt)
      }
    })
  })

  describe.skipIf(!built)('native trees are exactly git\'s', () => {
    const nativeTree = (index: string) => execFileSync(binary, ['git-write-tree', index, join(dir, '.git', 'objects')], { encoding: 'utf8' }).trim()
    const agree = () => expect(nativeTree(join(dir, '.git', 'index'))).toBe(git('write-tree').trim())
    it('nested folders, sort edge cases and names', () => {
      for (const f of ['a.txt', 'a-b', 'a/b', 'a/c/d', 'a0', 'b/x', 'b.d/y', 'café/z', 'with space', 'A']) {
        mkdirSync(join(dir, f, '..'), { recursive: true })
        if (!existsSync(join(dir, f))) writeFileSync(join(dir, f), f)
      }
      git('add', '-A')
      agree()
    })
    it('an empty index', () => {
      git('rm', '-rq', '--cached', '.')
      agree()
    })
    it('index versions 2, 3 and 4', () => {
      mkdirSync(join(dir, 'deep', 'er'), { recursive: true })
      writeFileSync(join(dir, 'deep', 'er', 'one'), '1')
      writeFileSync(join(dir, 'deep', 'er', 'two'), '2')
      git('add', '-A')
      for (const v of ['2', '3', '4']) {
        git('update-index', '--index-version', v)
        agree()
      }
    })
    it('executable, symlink and submodule entries', () => {
      const oid = git('rev-parse', 'HEAD').trim()
      const blob = git('rev-parse', 'HEAD:a.txt').trim()
      git('update-index', '--add', '--cacheinfo', `100755,${blob},run.sh`)
      git('update-index', '--add', '--cacheinfo', `120000,${blob},link`)
      git('update-index', '--add', '--cacheinfo', `160000,${oid},mod`)
      agree()
    })
    it('trees it wrote are in the object store', () => {
      mkdirSync(join(dir, 'p', 'q'), { recursive: true })
      writeFileSync(join(dir, 'p', 'q', 'r'), 'r')
      git('add', '-A')
      const tree = nativeTree(join(dir, '.git', 'index'))
      expect(git('ls-tree', '-r', '--name-only', tree).trim().split('\n')).toEqual(['a.txt', 'p/q/r'])
      git('fsck', '--strict')
    })
    it('refuses what only git knows, so git does it', () => {
      git('update-index', '--add', '--cacheinfo', `100644,${git('rev-parse', 'HEAD:a.txt').trim()},ita`)
      writeFileSync(join(dir, 'ita2'), 'x')
      git('add', '-N', 'ita2')
      expect(() => nativeTree(join(dir, '.git', 'index'))).toThrow()
    })
  })

  it('changedFiles reports the same as the two separate diffs did', async () => {
    const before = git('rev-parse', 'HEAD').trim()
    writeFileSync(join(dir, 'a.txt'), 'two\nthree\n')
    writeFileSync(join(dir, 'b.bin'), Buffer.from([0, 1]))
    git('add', '-A')
    git('commit', '-q', '-m', 'x')
    const repo: Repo = { root: dir, spec: '.', helmManaged: false }
    expect(await changedFiles(repo, before, 'HEAD')).toEqual([
      { path: 'a.txt', name: 'a.txt', status: 'modified', adds: 2, dels: 1 },
      { path: 'b.bin', name: 'b.bin', status: 'added', adds: 0, dels: 0, binary: true }
    ])
  })
  it.runIf(process.platform !== 'win32')('a symlink counts as changed or not, on undo', async () => {
    symlinkSync('a.txt', join(dir, 'link'))
    chmodSync(join(dir, 'a.txt'), 0o644)
    const cp = await beginTurn('c5', dir)
    rmSync(join(dir, 'link'))
    symlinkSync('b.txt', join(dir, 'link'))
    writeFileSync(join(dir, 'b.txt'), 'b')
    await endTurn(cp)
    expect((await planUndo(dir, 'c5', cp.turnId)).restore.map((f) => f.path).sort()).toEqual(['b.txt', 'link'])
  })
})

describe('parseStatus', () => {
  const rec = (...r: string[]) => r.join('\0') + '\0'
  it('branch, tracked changes, new files, unmerged', () => {
    const out = rec('# branch.oid abc', '# branch.head main', '1 .M N... 100644 100644 100644 a b my file.txt', '? new one.txt', 'u UU N... 100644 100644 100644 100644 a b c clash file.ts')
    expect(parseStatus(out)).toEqual({ branch: 'main', tracked: ['my file.txt', 'clash file.ts'], unmerged: ['clash file.ts'], untracked: ['new one.txt'] })
  })
  it('a rename\'s old name is not taken for a record', () => {
    expect(parseStatus(rec('# branch.head x', '2 R. N... 100644 100644 100644 a b R100 new.txt', '? looks-untracked', '? real.txt'))).toMatchObject({ tracked: ['new.txt', '? looks-untracked'], untracked: ['real.txt'] })
  })
  it('a detached HEAD and a clean tree', () => {
    expect(parseStatus(rec('# branch.oid abc', '# branch.head (detached)'))).toEqual({ branch: null, tracked: [], unmerged: [], untracked: [] })
  })
})
