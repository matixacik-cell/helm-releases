import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { FakeEngine } from '@shared/fake-engine'
import { ChatManager } from './chat-manager'
import {
  beginTurn,
  chatsRoot,
  createChatFolder,
  dropChatRefs,
  endTurn,
  GIT,
  planUndo,
  peekTurn,
  slugify,
  turnDiff,
  undoTurn,
  workspaceInfo,
  type TurnCheckpoint
} from './checkpoints'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

// Git for Windows installs with core.autocrlf=true, which rewrites line endings on the way in and out;
// these fixtures compare exact bytes, so both the test's git and the app's run without it.
process.env.GIT_CONFIG_COUNT = '1'
process.env.GIT_CONFIG_KEY_0 = 'core.autocrlf'
process.env.GIT_CONFIG_VALUE_0 = 'false'
const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' }
// The same git the app uses (Apple's on the Mac, the one on PATH on Windows), so these run on both.
const sh = (cwd: string, ...args: string[]) => execFileSync(GIT, args, { cwd, env, encoding: 'utf8' })

function repo(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'helm-cp-')))
  dirs.push(d)
  sh(d, 'init', '-q', '-b', 'main')
  writeFileSync(join(d, 'a.txt'), 'one\ntwo\nthree\n')
  writeFileSync(join(d, 'b.txt'), 'bee\n')
  writeFileSync(join(d, '.gitignore'), 'secret.env\n')
  writeFileSync(join(d, 'secret.env'), 'KEY=1\n')
  sh(d, 'add', '-A')
  sh(d, 'commit', '-q', '-m', 'init')
  return d
}

/** Run one "turn": take the before point, let `work` change files, take the after point. */
async function turn(dir: string, chatId: string, work: () => void) {
  const cp = await beginTurn(chatId, dir)
  work()
  const r = await endTurn(cp)
  return { cp, ...r }
}

const read = (d: string, f: string) => readFileSync(join(d, f), 'utf8')

describe('save points', () => {
  it('reports tracked and non-ignored edits without build artifacts and lockfiles', async () => {
    const d = repo()
    writeFileSync(join(d, 'tracked.log'), 'before\n')
    sh(d, 'add', '--', 'tracked.log')
    sh(d, 'commit', '-qm', 'track the log')
    writeFileSync(join(d, '.gitignore'), 'secret.env\n*.log\n')
    const cp = await beginTurn('count', d)
    for (const dir of ['node_modules', 'dist', '.next', 'src/build']) {
      mkdirSync(join(d, dir), { recursive: true })
      writeFileSync(join(d, dir, 'generated.js'), 'generated\n')
    }
    writeFileSync(join(d, 'package-lock.json'), '{}\n')
    writeFileSync(join(d, 'ignored.log'), 'ignored\n')
    writeFileSync(join(d, 'tracked.log'), 'after\n')
    writeFileSync(join(d, 'new.ts'), 'export {}\n')
    expect(await peekTurn(cp)).toEqual({ files: 2, adds: 2, dels: 1 })
    expect((await endTurn(cp)).files.map((file) => file.path)).toEqual(['new.ts', 'tracked.log'])
  })

  it('reports per-file adds and dels for edits, new files and deletions', async () => {
    const d = repo()
    const { files, saved } = await turn(d, 'c1', () => {
      writeFileSync(join(d, 'a.txt'), 'one\nTWO\nthree\nfour\n')
      writeFileSync(join(d, 'new.txt'), 'x\ny\n')
      unlinkSync(join(d, 'b.txt'))
    })
    expect(saved).toBe(true)
    const by = Object.fromEntries(files.map((f) => [f.name, f]))
    expect(by['a.txt']).toMatchObject({ status: 'modified', adds: 2, dels: 1 })
    expect(by['new.txt']).toMatchObject({ status: 'added', adds: 2, dels: 0 })
    expect(by['b.txt']).toMatchObject({ status: 'deleted', adds: 0, dels: 1 })
    expect(files.length).toBe(3)
  })

  it('never touches the user\'s branch, staging area or ignored files', async () => {
    const d = repo()
    writeFileSync(join(d, 'b.txt'), 'staged by the user\n')
    sh(d, 'add', 'b.txt')
    const head = sh(d, 'rev-parse', 'HEAD')
    const branches = sh(d, 'branch', '--list')
    const statusBefore = sh(d, 'status', '--porcelain')
    const { cp } = await turn(d, 'c1', () => writeFileSync(join(d, 'a.txt'), 'changed\n'))
    expect(sh(d, 'rev-parse', 'HEAD')).toBe(head)
    expect(sh(d, 'branch', '--list')).toBe(branches)
    expect(sh(d, 'diff', '--cached', '--name-only').trim()).toBe('b.txt')
    await undoTurn(d, 'c1', cp.turnId)
    expect(sh(d, 'status', '--porcelain')).toBe(statusBefore)
    expect(sh(d, 'diff', '--cached', '--name-only').trim()).toBe('b.txt')
    expect(read(d, 'secret.env')).toBe('KEY=1\n')
    // Save points live under refs/helm only.
    expect(sh(d, 'for-each-ref', '--format=%(refname)').split('\n').filter((r) => r && !r.startsWith('refs/helm/') && r !== 'refs/heads/main')).toEqual([])
  })

  it('Undo restores edited and deleted files and removes new ones (with their new folders)', async () => {
    const d = repo()
    const { cp } = await turn(d, 'c1', () => {
      writeFileSync(join(d, 'a.txt'), 'rewritten\n')
      unlinkSync(join(d, 'b.txt'))
      mkdirSync(join(d, 'src', 'deep'), { recursive: true })
      writeFileSync(join(d, 'src', 'deep', 'n.ts'), 'export {}\n')
    })
    const r = await undoTurn(d, 'c1', cp.turnId)
    expect(r.skipped).toEqual([])
    expect(r.restored.sort()).toEqual(['a.txt', 'b.txt', 'src/deep/n.ts'])
    expect(read(d, 'a.txt')).toBe('one\ntwo\nthree\n')
    expect(read(d, 'b.txt')).toBe('bee\n')
    expect(existsSync(join(d, 'src'))).toBe(false)
    expect(sh(d, 'status', '--porcelain')).toBe('')
  })

  it('Undo keeps work that was already there before the turn (uncommitted edits, untracked files)', async () => {
    const d = repo()
    writeFileSync(join(d, 'a.txt'), 'my own uncommitted edit\n')
    writeFileSync(join(d, 'draft.md'), 'my notes\n')
    const { cp } = await turn(d, 'c1', () => {
      writeFileSync(join(d, 'a.txt'), 'AI edit\n')
      writeFileSync(join(d, 'b.txt'), 'AI edit too\n')
    })
    await undoTurn(d, 'c1', cp.turnId)
    expect(read(d, 'a.txt')).toBe('my own uncommitted edit\n')
    expect(read(d, 'b.txt')).toBe('bee\n')
    expect(read(d, 'draft.md')).toBe('my notes\n')
  })

  it('Undo leaves alone files that changed again after the turn', async () => {
    const d = repo()
    const { cp } = await turn(d, 'c1', () => {
      writeFileSync(join(d, 'a.txt'), 'AI\n')
      writeFileSync(join(d, 'b.txt'), 'AI\n')
      writeFileSync(join(d, 'n.txt'), 'AI new\n')
    })
    // Later, the user edits a.txt and the new file themselves.
    writeFileSync(join(d, 'a.txt'), 'the user fixed it by hand\n')
    writeFileSync(join(d, 'n.txt'), 'the user kept and changed this\n')
    const plan = await planUndo(d, 'c1', cp.turnId)
    expect(plan.skip.map((f) => f.name).sort()).toEqual(['a.txt', 'n.txt'])
    expect(plan.restore.map((f) => f.name)).toEqual(['b.txt'])
    const r = await undoTurn(d, 'c1', cp.turnId)
    expect(r.skipped.sort()).toEqual(['a.txt', 'n.txt'])
    expect(read(d, 'a.txt')).toBe('the user fixed it by hand\n')
    expect(read(d, 'n.txt')).toBe('the user kept and changed this\n')
    expect(read(d, 'b.txt')).toBe('bee\n')
  })

  it('Undo of an older turn skips files a later turn changed, and a second Undo is a no-op', async () => {
    const d = repo()
    const t1 = await turn(d, 'c1', () => writeFileSync(join(d, 'a.txt'), 'turn 1\n'))
    const t2 = await turn(d, 'c1', () => writeFileSync(join(d, 'a.txt'), 'turn 2\n'))
    expect((await undoTurn(d, 'c1', t1.cp.turnId)).skipped).toEqual(['a.txt'])
    expect(read(d, 'a.txt')).toBe('turn 2\n')
    expect((await undoTurn(d, 'c1', t2.cp.turnId)).restored).toEqual(['a.txt'])
    expect(read(d, 'a.txt')).toBe('turn 1\n')
    const again = await undoTurn(d, 'c1', t2.cp.turnId)
    expect(again.restored).toEqual([])
    expect(read(d, 'a.txt')).toBe('turn 1\n')
  })

  it('only looks inside the chat folder when it is a subfolder of a bigger repo', async () => {
    const d = repo()
    mkdirSync(join(d, 'site'))
    writeFileSync(join(d, 'site', 'index.html'), '<h1>hi</h1>\n')
    sh(d, 'add', '-A')
    sh(d, 'commit', '-q', '-m', 'site')
    const site = join(d, 'site')
    const { cp, files } = await turn(site, 'c1', () => {
      writeFileSync(join(site, 'index.html'), '<h1>hello</h1>\n')
      writeFileSync(join(d, 'a.txt'), 'outside the chat folder\n')
    })
    expect(files.map((f) => f.name)).toEqual(['index.html'])
    expect(files[0]!.path).toBe('site/index.html')
    await undoTurn(site, 'c1', cp.turnId)
    expect(read(site, 'index.html')).toBe('<h1>hi</h1>\n')
    expect(read(d, 'a.txt')).toBe('outside the chat folder\n')
    const diff = await turnDiff(site, 'c1', cp.turnId)
    expect(diff).toContain('-<h1>hi</h1>')
    expect(diff).toContain('+<h1>hello</h1>')
    await expect(turnDiff(site, 'c1', cp.turnId, 'a.txt')).rejects.toThrow(/outside/)
  })

  it('works in a brand-new repo with no commits, and turns with no changes leave no refs', async () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), 'helm-cp-')))
    dirs.push(d)
    sh(d, 'init', '-q', '-b', 'main')
    const quiet = await turn(d, 'c1', () => undefined)
    expect(quiet.files).toEqual([])
    expect(sh(d, 'for-each-ref', 'refs/helm/')).toBe('')
    const { cp, files } = await turn(d, 'c1', () => writeFileSync(join(d, 'index.html'), 'hi\n'))
    expect(files.map((f) => f.status)).toEqual(['added'])
    await undoTurn(d, 'c1', cp.turnId)
    expect(existsSync(join(d, 'index.html'))).toBe(false)
    await dropChatRefs(d, 'c1')
    expect(sh(d, 'for-each-ref', 'refs/helm/')).toBe('')
  })

  it('says so quietly when the folder is not a git repo', async () => {
    const d = mkdtempSync(join(tmpdir(), 'helm-plain-'))
    dirs.push(d)
    const r = await turn(d, 'c1', () => writeFileSync(join(d, 'x.txt'), 'x'))
    expect(r.saved).toBe(false)
    expect(r.note).toMatch(/not a git repo/)
    expect(existsSync(join(d, '.git'))).toBe(false)
  })

  it('refuses unsafe ids', async () => {
    const d = repo()
    await expect(undoTurn(d, '../../x', 't1')).rejects.toThrow(/bad/)
    await expect(beginTurn('a b', d)).rejects.toThrow(/bad/)
  })
})

describe('chat folders', () => {
  it('slugs titles', () => {
    expect(slugify('Make me a website for my bakery, please!')).toBe('make-me-a-website-for')
    expect(slugify('粘贴的文本')).toBe('chat')
  })

  it('creates a dated, git-initialised, Tinihero-marked folder and never reuses one', async () => {
    const base = mkdtempSync(join(tmpdir(), 'helm-chats-'))
    dirs.push(base)
    const now = new Date(2026, 10, 6)
    const a = await createChatFolder('Hello there', base, now)
    const b = await createChatFolder('Hello there', base, now)
    expect(a).toBe(join(base, '2026-11-06-hello-there'))
    expect(b).toBe(join(base, '2026-11-06-hello-there-2'))
    const info = await workspaceInfo(a)
    expect(info).toMatchObject({ exists: true, isRepo: true, helmManaged: true, branch: 'main' })
    expect(await workspaceInfo(join(base, 'nope'))).toMatchObject({ exists: false })
    expect(chatsRoot({ HELM_CHATS_DIR: '/x' })).toBe('/x')
  })
})

describe('ChatManager with save points', () => {
  it('sends a changes event right before turn-done', async () => {
    const d = repo()
    const events: EngineEvent[] = []
    let n = 0
    const mgr = new ChatManager(
      () => new FakeEngine({ stepMs: 0 }),
      (e) => events.push(e),
      {
        saver: {
          begin: (chatId, dir) => beginTurn(chatId, dir),
          end: async (t) => {
            const cp = t as TurnCheckpoint
            // Pretend the brain wrote a file during the turn.
            writeFileSync(join(d, `made-${++n}.txt`), 'hi\n')
            return { turnId: cp.turnId, ...(await endTurn(cp)) }
          }
        }
      }
    )
    await mgr.start({ chatId: 'chat_1', brain: 'claude', projectDir: d, access: 'full' })
    await mgr.send('chat_1', { text: 'go' })
    const tail = events.slice(-2).map((e) => e.type)
    expect(tail).toEqual(['changes', 'turn-done'])
    const ch = events.at(-2) as Extract<EngineEvent, { type: 'changes' }>
    expect(ch.files.map((f) => f.name)).toEqual(['made-1.txt'])
    expect(events.filter((e) => e.type === 'turn-done').length).toBe(1)
    const plan = await planUndo(d, 'chat_1', ch.turnId)
    expect(plan.restore.length).toBe(1)
  })
})
