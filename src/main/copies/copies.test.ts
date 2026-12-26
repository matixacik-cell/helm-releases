import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { conflictFixMessage, MAX_COPIES } from '@shared/copies'
import { beginTurn, endTurn } from '../checkpoints'
import { CopyService } from './service'
import { bringBack, copyWork, createChatCopy, finishFix, folderSize, previewBringBack, removeChatCopy, saveEditsAndBringBack, startFix } from './worktree'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const scratch = (p: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), p)))
  dirs.push(d)
  return d
}

const genv = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' }
const sh = (cwd: string, ...args: string[]) => execFileSync('/usr/bin/git', args, { cwd, env: genv, encoding: 'utf8' })
const LINES = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n'

function repo(): string {
  const d = scratch('helm-copy-repo-')
  sh(d, 'init', '-q', '-b', 'main')
  sh(d, 'config', 'user.name', 'Morgan')
  sh(d, 'config', 'user.email', 'morgan@example.test')
  writeFileSync(join(d, 'a.txt'), LINES)
  writeFileSync(join(d, '.gitignore'), '.env\n')
  writeFileSync(join(d, '.env'), 'KEY=1\n')
  sh(d, 'add', '-A')
  sh(d, 'commit', '-q', '-m', 'init')
  return d
}

let n = 0
const make = async (r: string, root: string, title = 'Add the footer') => createChatCopy({ id: `c${++n}`, dir: r, title }, root)
const edit = (dir: string, content: string, file = 'a.txt') => writeFileSync(join(dir, file), content)
const branches = (r: string) => sh(r, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean).sort()
const log = (r: string, ...more: string[]) => sh(r, 'log', '--format=%s', ...more).split('\n').filter(Boolean)

describe('making a copy', () => {
  it('makes a worktree on helm/chat/<slug> from HEAD, without the user\'s unsaved edits', async () => {
    const r = repo()
    edit(r, 'unsaved\n')
    const c = await make(r, scratch('helm-copy-wt-'))
    expect(c.branch).toBe('helm/chat/add-the-footer')
    expect(c.cwd).toBe(c.path)
    expect(c.path).toMatch(/chat-add-the-footer$/)
    expect(readFileSync(join(c.cwd, 'a.txt'), 'utf8')).toBe(LINES)
    expect(c.base).toBe(sh(r, 'rev-parse', 'HEAD').trim())
    expect(sh(r, 'status', '--porcelain')).toContain('a.txt')
  })

  it('never reuses a name: -2, -3', async () => {
    const r = repo()
    const root = scratch('helm-copy-wt-')
    const a = await make(r, root, 'Same title')
    const b = await make(r, root, 'Same title')
    expect(a.branch).toBe('helm/chat/same-title')
    expect(b.branch).toBe('helm/chat/same-title-2')
    expect(a.path).not.toBe(b.path)
  })

  it('a chat in a subfolder works in the same subfolder of its copy', async () => {
    const r = repo()
    execFileSync('mkdir', ['-p', join(r, 'web')])
    writeFileSync(join(r, 'web', 'i.txt'), 'x\n')
    sh(r, 'add', '-A')
    sh(r, 'commit', '-q', '-m', 'web')
    const c = await createChatCopy({ id: 'csub', dir: join(r, 'web'), title: 'Sub' }, scratch('helm-copy-wt-'))
    expect(c.spec).toBe('web')
    expect(c.cwd).toBe(join(c.path, 'web'))
  })

  it('brings ignored .env files along, and they never get committed', async () => {
    const r = repo()
    const c = await make(r, scratch('helm-copy-wt-'))
    expect(readFileSync(join(c.path, '.env'), 'utf8')).toBe('KEY=1\n')
    edit(c.path, 'changed\n')
    await bringBack(c, 't')
    expect(sh(r, 'ls-files')).not.toContain('.env')
  })

  it('refuses a folder that is not git, and a repo with no commits, in plain words', async () => {
    await expect(createChatCopy({ id: 'cx', dir: scratch('helm-plain-'), title: 'x' }, scratch('helm-copy-wt-'))).rejects.toThrow(/not a git project/)
    const empty = scratch('helm-empty-')
    sh(empty, 'init', '-q', '-b', 'main')
    await expect(createChatCopy({ id: 'cy', dir: empty, title: 'x' }, scratch('helm-copy-wt-'))).rejects.toThrow(/no commits yet/)
  })
})

describe('status comes from git', () => {
  it('no-changes -> not-yet -> brought-back -> not-yet again after more work', async () => {
    const r = repo()
    const c = await make(r, scratch('helm-copy-wt-'))
    expect((await copyWork(c)).status).toBe('no-changes')
    edit(c.path, 'one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n')
    const w = await copyWork(c)
    expect(w).toMatchObject({ status: 'not-yet', files: 1, adds: 1, dels: 1, target: 'main' })
    expect((await bringBack(c, 'Add the footer')).ok).toBe(true)
    expect((await copyWork(c)).status).toBe('brought-back')
    edit(c.path, 'one\ntwo\nthree\nfour\nfive\nsix\nSEVEN!\n')
    expect((await copyWork(c)).status).toBe('not-yet')
  })

  it('work the brain committed itself counts as not brought back', async () => {
    const r = repo()
    const c = await make(r, scratch('helm-copy-wt-'))
    edit(c.path, 'committed by the brain\n')
    sh(c.path, 'add', '-A')
    sh(c.path, 'commit', '-q', '-m', 'brain commit')
    expect((await copyWork(c)).status).toBe('not-yet')
  })
})

describe('bring back', () => {
  it('a clean merge into the user\'s current branch, with a backup ref and the user\'s own name', async () => {
    const r = repo()
    const c = await make(r, scratch('helm-copy-wt-'))
    edit(c.path, 'one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n')
    edit(c.path, 'new file\n', 'new.txt')
    const before = sh(r, 'rev-parse', 'HEAD').trim()
    const p = await previewBringBack(c)
    expect(p.state).toBe('ready')
    expect(p.files.map((f) => f.path).sort()).toEqual(['a.txt', 'new.txt'])
    expect(sh(r, 'status', '--porcelain')).toBe('') // preview touched nothing
    const res = await bringBack(c, 'Add the footer')
    expect(res).toMatchObject({ ok: true, target: 'main', files: 2 })
    expect(readFileSync(join(r, 'a.txt'), 'utf8')).toContain('SEVEN')
    expect(readFileSync(join(r, 'new.txt'), 'utf8')).toBe('new file\n')
    expect(log(r, '-1')[0]).toBe('Bring back from Tinihero: Add the footer')
    expect(sh(r, 'log', '-1', '--format=%an <%ae>').trim()).toBe('Morgan <morgan@example.test>')
    const refs = sh(r, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/helm/copies/')
    expect(refs).toContain(`/head-`)
    expect(refs).toContain(before)
    expect(refs).toContain(`/project-`)
  })

  it('merges with the user\'s other commits made since, and never touches the user\'s other branches', async () => {
    const r = repo()
    sh(r, 'branch', 'feature')
    const featureTip = sh(r, 'rev-parse', 'feature').trim()
    const c = await make(r, scratch('helm-copy-wt-'))
    edit(c.path, 'one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n')
    edit(r, 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n')
    sh(r, 'commit', '-qam', 'his edit')
    expect((await bringBack(c, 't')).ok).toBe(true)
    expect(readFileSync(join(r, 'a.txt'), 'utf8')).toBe('ONE\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n')
    expect(sh(r, 'rev-parse', 'feature').trim()).toBe(featureTip)
    expect(branches(r)).toEqual(['feature', 'helm/chat/add-the-footer', 'main'])
  })

  it('a conflict writes nothing and names the files', async () => {
    const r = repo()
    const c = await make(r, scratch('helm-copy-wt-'))
    edit(c.path, 'from the copy\n')
    edit(r, 'from main\n')
    sh(r, 'commit', '-qam', 'his')
    const head = sh(r, 'rev-parse', 'HEAD').trim()
    const res = await bringBack(c, 't')
    expect(res).toMatchObject({ ok: false, state: 'conflict', conflicts: ['a.txt'] })
    expect(sh(r, 'rev-parse', 'HEAD').trim()).toBe(head)
    expect(readFileSync(join(r, 'a.txt'), 'utf8')).toBe('from main\n')
    expect(readFileSync(join(c.path, 'a.txt'), 'utf8')).toBe('from the copy\n')
    expect(sh(r, 'status', '--porcelain')).toBe('')
  })

  it('the user\'s unsaved edits in the way stop it; a file it does not touch does not', async () => {
    const r = repo()
    const c = await make(r, scratch('helm-copy-wt-'))
    edit(c.path, 'one\ntwo\nthree\nfour\nfive\nsix\nSEVEN\n')
    edit(r, 'his unsaved work\n')
    const res = await bringBack(c, 't')
    expect(res).toMatchObject({ ok: false, state: 'dirty', dirty: ['a.txt'] })
    expect(readFileSync(join(r, 'a.txt'), 'utf8')).toBe('his unsaved work\n')
    sh(r, 'checkout', '--', 'a.txt')
    writeFileSync(join(r, 'other.txt'), 'untouched by the copy\n')
    expect((await bringBack(c, 't')).ok).toBe(true)
    expect(readFileSync(join(r, 'other.txt'), 'utf8')).toBe('untouched by the copy\n')
    expect(sh(r, 'status', '--porcelain')).toContain('other.txt') // still the user's, still unsaved
  })

  it('Save my edits commits only the files in the way, then brings back', async () => {
    const r = repo()
    const c = await make(r, scratch('helm-copy-wt-'))
    edit(c.path, 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\n')
    edit(r, 'one\ntwo\nthree\nfour\nfive\nsix\nmine\n')
    writeFileSync(join(r, 'keep.txt'), 'not in the way\n')
    const res = await saveEditsAndBringBack(c, 't')
    expect(res.ok).toBe(true)
    expect(readFileSync(join(r, 'a.txt'), 'utf8')).toBe('ONE\ntwo\nthree\nfour\nfive\nsix\nmine\n')
    expect(log(r)).toContain('Saved before bringing back changes from Tinihero')
    expect(sh(r, 'status', '--porcelain')).toBe('?? keep.txt\n')
  })

  it('refuses a detached HEAD and a merge in progress, in plain words', async () => {
    const r = repo()
    const c = await make(r, scratch('helm-copy-wt-'))
    edit(c.path, 'changed\n')
    sh(r, 'checkout', '-q', '--detach')
    expect(await bringBack(c, 't')).toMatchObject({ ok: false, state: 'blocked', reason: expect.stringMatching(/not on a branch/) })
    sh(r, 'checkout', '-q', 'main')
    sh(r, 'branch', 'side')
    sh(r, 'checkout', '-q', 'side')
    edit(r, 'side\n')
    sh(r, 'commit', '-qam', 'side')
    sh(r, 'checkout', '-q', 'main')
    edit(r, 'main\n')
    sh(r, 'commit', '-qam', 'main')
    expect(() => sh(r, 'merge', 'side')).toThrow()
    expect(await bringBack(c, 't')).toMatchObject({ ok: false, state: 'blocked', reason: expect.stringMatching(/middle of a merge/) })
  })

  it('nothing to bring is "empty"', async () => {
    const r = repo()
    expect((await previewBringBack(await make(r, scratch('helm-copy-wt-')))).state).toBe('empty')
  })
})

describe('Let Tinihero fix it', () => {
  it('merges in the COPY only; after the markers are gone Bring back is clean', async () => {
    const r = repo()
    const c = await make(r, scratch('helm-copy-wt-'))
    edit(c.path, 'from the copy\n')
    edit(r, 'from main\n')
    sh(r, 'commit', '-qam', 'his')
    const head = sh(r, 'rev-parse', 'HEAD').trim()
    const files = await startFix(c, 't', 'main')
    expect(files).toEqual(['a.txt'])
    expect(readFileSync(join(c.path, 'a.txt'), 'utf8')).toContain('<<<<<<<')
    expect(sh(r, 'rev-parse', 'HEAD').trim()).toBe(head)
    expect(readFileSync(join(r, 'a.txt'), 'utf8')).toBe('from main\n')
    expect(await finishFix(c, files)).toEqual(['a.txt']) // markers still there: not finished
    edit(c.path, 'both sides kept\n')
    expect(await finishFix(c, files)).toEqual([])
    expect((await previewBringBack(c)).state).toBe('ready')
    expect((await bringBack(c, 't')).ok).toBe(true)
    expect(readFileSync(join(r, 'a.txt'), 'utf8')).toBe('both sides kept\n')
  })

  it('tells the brain the files and not to commit', () => {
    const m = conflictFixMessage('main', ['a.txt'])
    expect(m).toContain('- a.txt')
    expect(m).toContain('do not commit')
  })
})

describe('everything else inside a copy', () => {
  it('save points and Undo-style diffs work there', async () => {
    const r = repo()
    const c = await make(r, scratch('helm-copy-wt-'))
    const cp = await beginTurn('chat1', c.cwd)
    edit(c.cwd, 'edited in the copy\n')
    const end = await endTurn(cp)
    expect(end.saved).toBe(true)
    expect(end.files.map((f) => f.path)).toEqual(['a.txt'])
    expect(sh(r, 'status', '--porcelain')).toBe('')
  })
})

describe('removing', () => {
  it('removes the folder and branch, keeps a backup with unsaved work, leaves the user\'s branches', async () => {
    const r = repo()
    const root = scratch('helm-copy-wt-')
    const c = await make(r, root)
    edit(c.path, 'unsaved in the copy\n')
    await removeChatCopy(c, 'chat1', root)
    expect(existsSync(c.path)).toBe(false)
    expect(branches(r)).toEqual(['main'])
    const refs = sh(r, 'for-each-ref', '--format=%(refname)', 'refs/helm/copies/').split('\n').filter(Boolean)
    const files = refs.find((x) => x.includes('/files-'))
    expect(files).toBeDefined()
    expect(sh(r, 'show', `${files}:a.txt`)).toBe('unsaved in the copy\n')
  })

  it('refuses anything that is not a helm/chat branch', async () => {
    const r = repo()
    const c = await make(r, scratch('helm-copy-wt-'))
    await expect(removeChatCopy({ ...c, branch: 'main' }, 'chat1')).rejects.toThrow('not a chat copy')
    expect(branches(r)).toContain('main')
  })
})

describe('auto-clean', { timeout: 60_000 }, () => {
  async function fill(s: CopyService, r: string, count: number, work: (i: number) => 'none' | 'brought' | 'open') {
    const out = []
    for (let i = 0; i < count; i++) {
      const c = await s.create({ chatId: `chat${i}`, dir: r, title: `Task ${i}` })
      const kind = work(i)
      if (kind !== 'none') edit(c.cwd, `task ${i}\n`, `t${i}.txt`)
      if (kind === 'brought') expect((await s.bringBack(c.id)).ok).toBe(true)
      out.push(c)
    }
    return out
  }

  it('at 16: removes the oldest brought-back copy, and only that', async () => {
    const r = repo()
    const root = scratch('helm-copy-wt-')
    const s = new CopyService({ root: () => root })
    const all = await fill(s, r, MAX_COPIES, (i) => (i < 3 ? 'brought' : 'open'))
    expect((await s.list()).length).toBe(MAX_COPIES)
    const extra = await s.create({ chatId: 'chat-new', dir: r, title: 'Sixteenth' })
    const left = await s.list()
    expect(left.length).toBe(MAX_COPIES)
    expect(left.map((x) => x.id)).toContain(extra.id)
    expect(left.map((x) => x.id)).not.toContain(all[0]!.id)
    expect(left.map((x) => x.id)).toContain(all[1]!.id)
    expect(extra.overLimit).toBeUndefined()
    expect(existsSync(all[0]!.cwd)).toBe(false)
  })

  it('never removes work that was not brought back: it asks instead', async () => {
    const r = repo()
    const root = scratch('helm-copy-wt-')
    const s = new CopyService({ root: () => root, maxCopies: 3 })
    const all = await fill(s, r, 3, () => 'open')
    const extra = await s.create({ chatId: 'chat-new', dir: r, title: 'Fourth' })
    expect(extra.overLimit).toBe(4)
    expect((await s.list()).length).toBe(4)
    for (const c of all) expect(existsSync(c.cwd)).toBe(true)
  })

  it('never removes the copy of a chat that is working', async () => {
    const r = repo()
    const root = scratch('helm-copy-wt-')
    const s = new CopyService({ root: () => root, maxCopies: 2 })
    const all = await fill(s, r, 2, () => 'brought')
    s.onTurnStart('chat0')
    await s.create({ chatId: 'chat-new', dir: r, title: 'Third' })
    expect(existsSync(all[0]!.cwd)).toBe(true)
    expect(existsSync(all[1]!.cwd)).toBe(false)
  })
})

describe('the service', { timeout: 30_000 }, () => {
  it('Remove refuses unbrought work unless the user said so', async () => {
    const r = repo()
    const root = scratch('helm-copy-wt-')
    const parked: string[] = []
    const s = new CopyService({ root: () => root, parkChat: (id) => void parked.push(id) })
    const c = await s.create({ chatId: 'chat1', dir: r, title: 'Keep me' })
    edit(c.cwd, 'work\n')
    await expect(s.remove(c.id)).rejects.toThrow(/not brought back/)
    expect(existsSync(c.cwd)).toBe(true)
    await s.remove(c.id, true)
    expect(existsSync(c.cwd)).toBe(false)
    expect(parked).toEqual(['chat1'])
  })

  it('a deleted chat keeps a copy that holds work; an empty one goes', async () => {
    const r = repo()
    const root = scratch('helm-copy-wt-')
    const s = new CopyService({ root: () => root })
    const kept = await s.create({ chatId: 'chat1', dir: r, title: 'Has work' })
    edit(kept.cwd, 'work\n')
    expect(await s.release(kept.id)).toEqual({ kept: true })
    expect(existsSync(kept.cwd)).toBe(true)
    expect((await s.get(kept.id))?.chatGone).toBe(true)
    const empty = await s.create({ chatId: 'chat2', dir: r, title: 'Nothing here' })
    expect(await s.release(empty.id)).toEqual({ kept: false })
    expect(existsSync(empty.cwd)).toBe(false)
    expect(await s.get(empty.id)).toBeNull()
  })

  it('a removed copy is remade at the same place on the next send', async () => {
    const r = repo()
    const root = scratch('helm-copy-wt-')
    const s = new CopyService({ root: () => root })
    const c = await s.create({ chatId: 'chat1', dir: r, title: 'Comes back' })
    edit(c.cwd, 'x\n')
    expect((await s.bringBack(c.id)).ok).toBe(true)
    await s.remove(c.id)
    expect(existsSync(c.cwd)).toBe(false)
    const again = await s.ensure(c.id)
    expect(again).toMatchObject({ cwd: c.cwd, branch: c.branch, recreated: true })
    expect(readFileSync(join(c.cwd, 'a.txt'), 'utf8')).toBe('x\n') // the user's project now has the brought-back work
    expect((await s.ensure(c.id)).recreated).toBe(false)
  })

  it('a turn ending finishes a fix; a stopped fix stays open', async () => {
    const r = repo()
    const root = scratch('helm-copy-wt-')
    const s = new CopyService({ root: () => root })
    const c = await s.create({ chatId: 'chat1', dir: r, title: 'Fix me' })
    edit(c.cwd, 'copy\n')
    edit(r, 'main\n')
    sh(r, 'commit', '-qam', 'his')
    expect((await s.preview(c.id)).state).toBe('conflict')
    const fix = await s.startFix(c.id)
    expect(fix.files).toEqual(['a.txt'])
    expect((await s.preview(c.id)).state).toBe('fixing')
    expect((await s.get(c.id))?.fix?.unresolved).toEqual(['a.txt']) // a turn that never runs still leaves a Try again
    await s.onTurnEnd('chat1') // markers still there
    expect((await s.get(c.id))?.fix?.unresolved).toEqual(['a.txt'])
    edit(c.cwd, 'both\n')
    await s.onTurnEnd('chat1')
    const info = await s.get(c.id)
    expect(info?.fix).toBeUndefined()
    expect(info?.fixedAt).toBeGreaterThan(0)
    expect((await s.bringBack(c.id)).ok).toBe(true)
    expect(readFileSync(join(r, 'a.txt'), 'utf8')).toBe('both\n')
  })

  it('a working chat cannot be brought back or removed', async () => {
    const r = repo()
    const root = scratch('helm-copy-wt-')
    const s = new CopyService({ root: () => root })
    const c = await s.create({ chatId: 'chat1', dir: r, title: 'Busy' })
    s.onTurnStart('chat1')
    await expect(s.bringBack(c.id)).rejects.toThrow(/still working/)
    await expect(s.remove(c.id, true)).rejects.toThrow(/still working/)
  })

  it('remembers copies across a restart, maps a copy to its workspace', async () => {
    const r = repo()
    const root = scratch('helm-copy-wt-')
    let saved: never[] = []
    const s = new CopyService({ root: () => root, persist: (all) => (saved = all as never[]) })
    const c = await s.create({ chatId: 'chat1', dir: r, title: 'Remember' })
    const s2 = new CopyService({ root: () => root, restore: saved })
    expect((await s2.get(c.id))?.branch).toBe(c.branch)
    expect(s2.workspaceOf(c.cwd)).toBe(r)
    expect(s2.workspaceOf('/somewhere/else')).toBeUndefined()
    expect(await folderSize(c.cwd)).toBeGreaterThan(0)
  })
})
