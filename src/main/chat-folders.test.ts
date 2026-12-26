/**
 * No-folder chats: lazy day/slug folders, git only with files, cleanup, migration.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { FakeEngine } from '@shared/fake-engine'
import type { EngineChat, EmitEvent, StartChatOptions, UserMessage, Engine } from '@shared/engine'
import { ChatFolders, chatFolderState, claudeProjectKey, isChatFolder, migrateFlatChatFolders, readFolderMoves } from './chat-folders'
import { beginTurn, endTurn, findRepo } from './checkpoints'
import { ChatManager } from './chat-manager'

const scratch = () => mkdtempSync(join(tmpdir(), 'helm-chats-'))
const at = new Date(2026, 10, 7, 12)

describe('ChatFolders', () => {
  it('reserves <day>/<slug> without making it, never the same path twice', () => {
    const root = scratch()
    const f = new ChatFolders(() => root, join(root, '..', `reg-${Date.now()}.json`))
    const a = f.reserve('Hi there!', at)
    const b = f.reserve('hi there', at)
    expect(a).toBe(join(root, '2026-11-07', 'hi-there'))
    expect(b).toBe(join(root, '2026-11-07', 'hi-there-2'))
    expect(existsSync(a)).toBe(false)
    expect(readdirSync(root)).toEqual([])
    expect(f.isLazy(a)).toBe(true)
    expect(isChatFolder(root, join(root, 'not-a-day', 'x'))).toBe(false)
    expect(isChatFolder(root, root)).toBe(false)
    expect(isChatFolder(root, '/Users/you/my-project')).toBe(false)
  })

  it('ensure / release: an empty folder and its empty day folder go; one with files stays', () => {
    const root = scratch()
    const f = new ChatFolders(() => root, join(root, '..', `reg-${Date.now()}-2.json`))
    const a = f.reserve('a', at)
    f.ensure(a)
    expect(existsSync(a)).toBe(true)
    expect(f.release(a)).toBe(true)
    expect(readdirSync(root)).toEqual([])
    const b = f.reserve('b', at)
    f.ensure(b)
    writeFileSync(join(b, 'index.html'), '<h1>hi</h1>')
    expect(f.release(b)).toBe(false)
    expect(existsSync(b)).toBe(true)
  })

  it('delete: empty or save-points-only folders go; files only with "also delete its files"', () => {
    const root = scratch()
    const f = new ChatFolders(() => root, join(root, '..', `reg-${Date.now()}-3.json`))
    const a = f.reserve('a', at)
    mkdirSync(join(a, '.git'), { recursive: true })
    expect(chatFolderState(root, a)).toEqual({ managed: true, exists: true, hasFiles: false })
    expect(f.remove(a, false)).toEqual({ removed: true, keptFiles: false })
    const b = f.reserve('b', at)
    mkdirSync(b, { recursive: true })
    writeFileSync(join(b, 'x.txt'), 'x')
    expect(f.remove(b, false)).toEqual({ removed: false, keptFiles: true })
    expect(existsSync(join(b, 'x.txt'))).toBe(true)
    expect(f.remove(b, true)).toEqual({ removed: true, keptFiles: false })
    expect(readdirSync(root)).toEqual([])
    // Never outside Helm's chats folder.
    const mine = scratch()
    writeFileSync(join(mine, 'keep.txt'), 'k')
    expect(f.remove(mine, true).removed).toBe(false)
    expect(existsSync(join(mine, 'keep.txt'))).toBe(true)
  })

  it('launch sweep: empty chat folders and empty day folders go, the rest stays', () => {
    const root = scratch()
    const f = new ChatFolders(() => root, join(root, '..', `reg-${Date.now()}-4.json`))
    mkdirSync(join(root, '2026-11-01', 'empty'), { recursive: true })
    mkdirSync(join(root, '2026-11-02', 'full'), { recursive: true })
    writeFileSync(join(root, '2026-11-02', 'full', 'a.txt'), 'a')
    mkdirSync(join(root, 'Something-else'), { recursive: true })
    f.sweep()
    expect(readdirSync(root).sort()).toEqual(['2026-11-02', 'Something-else'])
  })

  it('migration: flat <date>-<slug> folders move into day folders; Claude sessions are copied', () => {
    const root = scratch()
    const projects = scratch()
    const old = join(root, '2026-11-06-hi')
    mkdirSync(join(old, '.git'), { recursive: true })
    writeFileSync(join(old, 'a.txt'), 'a')
    mkdirSync(join(projects, claudeProjectKey(old)))
    writeFileSync(join(projects, claudeProjectKey(old), 's1.jsonl'), '{}\n')
    const movesFile = join(scratch(), 'moves.json')
    const moves = migrateFlatChatFolders(root, movesFile, projects)
    const to = join(root, '2026-11-06', 'hi')
    expect(moves).toEqual([{ from: old, to }])
    expect(existsSync(join(to, 'a.txt'))).toBe(true)
    expect(existsSync(old)).toBe(false)
    expect(existsSync(join(projects, claudeProjectKey(to), 's1.jsonl'))).toBe(true)
    expect(existsSync(join(projects, claudeProjectKey(old), 's1.jsonl'))).toBe(true)
    expect(readFolderMoves(movesFile)).toEqual(moves)
    expect(migrateFlatChatFolders(root, movesFile, projects)).toEqual([])
    expect(claudeProjectKey('/Users/you/Helm/Chats/2026-11-07/hi')).toBe('-Users-you-Helm-Chats-2026-11-07-hi')
  })
})

describe('lazy save points', () => {
  it('a talk-only turn makes no repo; the first turn with a file makes one and a save point from "empty"', async () => {
    const root = scratch()
    const dir = join(root, '2026-11-07', 'site')
    mkdirSync(dir, { recursive: true })
    const t1 = await beginTurn('c1', dir, { lazy: true })
    expect(t1.lazyDir).toBe(dir)
    expect(await endTurn(t1)).toEqual({ files: [], saved: false })
    expect(existsSync(join(dir, '.git'))).toBe(false)
    const t2 = await beginTurn('c1', dir, { lazy: true })
    writeFileSync(join(dir, 'index.html'), '<h1>hi</h1>\n')
    const r = await endTurn(t2)
    expect(r.saved).toBe(true)
    expect(r.files.map((f) => [f.path, f.status])).toEqual([['index.html', 'added']])
    expect((await findRepo(dir))?.helmManaged).toBe(true)
    // From now on it is a normal repo with normal save points.
    const t3 = await beginTurn('c1', dir, { lazy: true })
    expect(t3.lazyDir).toBeUndefined()
    expect(t3.before).toBeTruthy()
  })
})

/** An engine whose chats remember starts/disposes and can write a file during a turn. */
function recordingEngine(write?: (dir: string, emit: EmitEvent, chatId: string) => void): { engine: Engine; starts: number; disposes: number } {
  const rec = { starts: 0, disposes: 0, engine: undefined as unknown as Engine }
  const fake = new FakeEngine({ stepMs: 0 })
  rec.engine = {
    brain: 'claude',
    health: () => fake.health(),
    async startChat(opts: StartChatOptions, emit: EmitEvent): Promise<EngineChat> {
      rec.starts++
      const inner = await fake.startChat(opts, emit)
      return {
        ...inner,
        chatId: inner.chatId,
        send: async (m: UserMessage) => {
          write?.(opts.projectDir, emit, opts.chatId)
          await inner.send(m)
        },
        dispose: async () => {
          rec.disposes++
          await inner.dispose()
        },
        cancel: () => inner.cancel(),
        respond: (a, b) => inner.respond(a, b),
        compact: () => inner.compact()
      } as EngineChat
    }
  }
  return rec
}

describe('ChatManager + lazy folders', () => {
  it('"hi": the folder exists only during the turn; the brain is parked and resumes next time', async () => {
    const root = scratch()
    const folders = new ChatFolders(() => root, join(root, '..', `reg-${Date.now()}-5.json`))
    const rec = recordingEngine()
    const mgr = new ChatManager(() => rec.engine, () => undefined, { lazyFolders: folders })
    const dir = folders.reserve('hi', at)
    await mgr.start({ chatId: 'c', brain: 'claude', projectDir: dir, access: 'full' })
    await mgr.send('c', { text: 'hi' })
    expect(readdirSync(root)).toEqual([])
    expect(rec.disposes).toBe(1)
    await mgr.send('c', { text: 'again' })
    expect(rec.starts).toBe(2)
    expect(readdirSync(root)).toEqual([])
  })
  describe('Compress (the brain needs its folder like any turn)', () => {
    function setup(n: number) {
      const root = scratch()
      const folders = new ChatFolders(() => root, join(root, '..', `reg-${Date.now()}-c${n}.json`))
      const seen: boolean[] = []
      const busy: number[] = []
      const rec = recordingEngine()
      const engine = {
        ...rec.engine,
        startChat: async (opts: Parameters<typeof rec.engine.startChat>[0], emit: Parameters<typeof rec.engine.startChat>[1]) => {
          const chat = await rec.engine.startChat(opts, emit)
          return { ...chat, send: chat.send, dispose: chat.dispose, cancel: chat.cancel, compact: async () => {
              seen.push(existsSync(opts.projectDir))
              busy.push(mgr.runningTurns)
            } } as typeof chat
        }
      } as typeof rec.engine
      const mgr: ChatManager = new ChatManager(() => engine, () => undefined, { lazyFolders: folders, computerWarmMs: 30 })
      return { root, folders, seen, busy, rec, mgr }
    }
    it('a chat reopened after Tinihero restarted: its folder was tidied away, Compress brings it back, then it rests again', async () => {
      const { root, folders, seen, rec, mgr } = setup(1)
      const dir = folders.reserve('hi', at)
      await mgr.start({ chatId: 'c', brain: 'claude', projectDir: dir, access: 'full' })
      expect(existsSync(dir)).toBe(false)
      await mgr.compact('c')
      expect(seen).toEqual([true])
      expect(rec.disposes).toBe(1)
      expect(readdirSync(root)).toEqual([])
    })
    it('a parked chat too', async () => {
      const { root, folders, seen, mgr } = setup(2)
      const dir = folders.reserve('hi', at)
      await mgr.start({ chatId: 'c', brain: 'claude', projectDir: dir, access: 'full' })
      await mgr.send('c', { text: 'hi' })
      expect(readdirSync(root)).toEqual([])
      await mgr.compact('c')
      expect(seen).toEqual([true])
      expect(readdirSync(root)).toEqual([])
    })
    describe('the last turn\'s brain is still stopping when the next thing arrives', () => {
      const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))
      function race(n: number) {
        const root = scratch()
        const folders = new ChatFolders(() => root, join(root, '..', `reg-${Date.now()}-r${n}.json`))
        const rec = recordingEngine()
        let stopped!: () => void
        const stopping = new Promise<void>((r) => (stopped = r))
        let finish!: () => void
        const working = new Promise<void>((r) => (finish = r))
        let firstBrain = true
        let disposing = false
        const engine = {
          ...rec.engine,
          startChat: async (opts: Parameters<typeof rec.engine.startChat>[0], emit: Parameters<typeof rec.engine.startChat>[1]) => {
            const chat = await rec.engine.startChat(opts, emit)
            const mine = firstBrain
            firstBrain = false
            return {
              ...chat,
              dispose: async () => {
                if (mine) {
                  disposing = true
                  await stopping
                }
                await chat.dispose()
              },
              compact: () => working,
              send: async (m: Parameters<typeof chat.send>[0]) => {
                if (!mine) await working
                else await chat.send(m)
              }
            } as typeof chat
          }
        } as typeof rec.engine
        const mgr: ChatManager = new ChatManager(() => engine, () => undefined, { lazyFolders: folders })
        return { root, folders, mgr, stopped, finish, isDisposing: () => disposing }
      }
      for (const [what, next] of [
        ['Compress', (m: ChatManager) => m.compact('c')],
        ['the next message', (m: ChatManager) => m.send('c', { text: 'again' })]
      ] as const) {
        it(`${what}: the folder stays while it works, and is tidied up after`, async () => {
          const { root, folders, mgr, stopped, finish, isDisposing } = race(what === 'Compress' ? 1 : 2)
          const dir = folders.reserve('hi', at)
          await mgr.start({ chatId: 'c', brain: 'claude', projectDir: dir, access: 'full' })
          const first = mgr.send('c', { text: 'hi' })
          while (!isDisposing()) await tick(2)
          const second = next(mgr)
          await tick()
          stopped()
          await first
          await tick()
          expect(existsSync(dir)).toBe(true)
          finish()
          await second
          await tick()
          expect(readdirSync(root)).toEqual([])
        })
      }
      it('a removal still being retried stops once the folder is needed again', async () => {
        const root = scratch()
        const folders = new ChatFolders(() => root, join(root, '..', `reg-${Date.now()}-r3.json`))
        const dir = folders.reserve('hi', at)
        folders.ensure(dir)
        expect(await folders.releaseSoon(dir, () => false)).toBe(false)
        expect(existsSync(dir)).toBe(true)
        expect(await folders.releaseSoon(dir)).toBe(true)
      })
    })
    it('counts as a running turn, so closing Tinihero mid-way is treated as busy', async () => {
      const { folders, busy, mgr } = setup(3)
      const dir = folders.reserve('hi', at)
      await mgr.start({ chatId: 'c', brain: 'claude', projectDir: dir, access: 'full' })
      await mgr.compact('c')
      expect(busy).toEqual([1])
      expect(mgr.runningTurns).toBe(0)
    })
    it('typing in another chat does not rest one in the middle of a Compress', async () => {
      const { folders, seen, rec, mgr } = setup(5)
      for (const c of ['a', 'b']) await mgr.start({ chatId: c, brain: 'claude', projectDir: folders.reserve(c, at), access: 'full' })
      await mgr.send('a', { text: 'hi' }, undefined, undefined, Date.now())
      const inner = (mgr as unknown as { chats: Map<string, { compact: () => Promise<void> }> }).chats.get('a')!
      const real = inner.compact
      let during = -1
      inner.compact = async () => {
        await mgr.send('b', { text: 'hi' }, undefined, undefined, Date.now())
        during = rec.disposes
        await real()
      }
      await mgr.compact('a')
      expect(during).toBe(0)
      expect(seen).toEqual([true])
    })
    it('a warm computer chat cannot be put to rest in the middle of a Compress', async () => {
      const { folders, rec, mgr } = setup(4)
      const dir = folders.reserve('hi', at)
      await mgr.start({ chatId: 'c', brain: 'claude', projectDir: dir, access: 'full' })
      let fired = false
      ;(mgr as unknown as { warmTimers: Map<string, NodeJS.Timeout> }).warmTimers.set('c', setTimeout(() => (fired = true), 5))
      await mgr.compact('c')
      await new Promise((r) => setTimeout(r, 25))
      expect(fired).toBe(false)
      expect(rec.disposes).toBe(1) // the normal rest after the Compress
    })
  })

  it('a turn that used the computer stays warm: the next message reuses the brain; after a while it rests as usual', async () => {
    const root = scratch()
    const folders = new ChatFolders(() => root, join(root, '..', `reg-${Date.now()}-7.json`))
    const rec = recordingEngine((_d, emit, chatId) => emit({ type: 'tool-start', chatId, id: 't1', kind: 'computer', title: 'Looked at Notes' }))
    const mgr = new ChatManager(() => rec.engine, () => undefined, { lazyFolders: folders, computerWarmMs: 40 })
    const dir = folders.reserve('use notes', at)
    await mgr.start({ chatId: 'c', brain: 'claude', projectDir: dir, access: 'full' })
    await mgr.send('c', { text: 'open notes' })
    expect(rec.disposes).toBe(0)
    await mgr.send('c', { text: 'now type hello' })
    expect(rec.starts).toBe(1)
    expect(rec.disposes).toBe(0)
    await new Promise((r) => setTimeout(r, 120))
    expect(rec.disposes).toBe(1)
    expect(readdirSync(root)).toEqual([])
  })
  it('a chat the user types in keeps its brain for the next message; typing in another one rests it, and so does time', async () => {
    const root = scratch()
    const folders = new ChatFolders(() => root, join(root, '..', `reg-${Date.now()}-8.json`))
    const rec = recordingEngine()
    const mgr = new ChatManager(() => rec.engine, () => undefined, { lazyFolders: folders, computerWarmMs: 60 })
    for (const c of ['a', 'b']) await mgr.start({ chatId: c, brain: 'claude', projectDir: folders.reserve(c, at), access: 'full' })
    const type = (c: string) => mgr.send(c, { text: 'hi' }, undefined, undefined, Date.now())
    await type('a')
    await type('a')
    expect([rec.starts, rec.disposes]).toEqual([2, 0])
    await type('b')
    await vi.waitFor(() => expect(rec.disposes).toBe(1))
    await vi.waitFor(() => expect(rec.disposes).toBe(2))
    expect(readdirSync(root)).toEqual([])
    await type('a')
    expect(rec.starts).toBe(3)
  })
  it('"make index.html": exactly one day/slug folder stays, the brain keeps running', async () => {
    const root = scratch()
    const folders = new ChatFolders(() => root, join(root, '..', `reg-${Date.now()}-6.json`))
    const rec = recordingEngine((d) => writeFileSync(join(d, 'index.html'), 'x'))
    const mgr = new ChatManager(() => rec.engine, () => undefined, { lazyFolders: folders })
    const dir = folders.reserve('make index', at)
    await mgr.start({ chatId: 'c', brain: 'claude', projectDir: dir, access: 'full' })
    await mgr.send('c', { text: 'make index.html' })
    expect(readdirSync(root)).toEqual(['2026-11-07'])
    expect(readdirSync(join(root, '2026-11-07'))).toEqual(['make-index'])
    expect(rec.disposes).toBe(0)
  })
})
