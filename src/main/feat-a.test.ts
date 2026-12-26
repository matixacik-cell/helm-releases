/**
 * Main-process side of: pasted attachments, silent notifications + Dock badge,
 * steering through ChatManager, and the live "files changed so far" count.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { FakeEngine } from '@shared/fake-engine'
import { attachmentsDir, isImagePath, safeName, saveAttachment, thumbnail, type ImageLoader } from './attachments'
import { ChatManager, LIVE_CHANGES_DEBOUNCE_MS } from './chat-manager'
import { beginTurn, endTurn, peekTurn } from './checkpoints'
import { Notifier, shouldNotify, type NotifyWindow } from './notifications'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const scratch = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'helm-feat-a-')))
  dirs.push(d)
  return d
}

describe('attachments', () => {
  it('safeName keeps the extension and strips folders and odd characters', () => {
    expect(safeName('Screenshot 2026-11-06 at 23.41.png')).toBe('Screenshot 2026-11-06 at 23.41.png')
    expect(safeName('../../etc/passwd')).toBe('passwd.png')
    expect(safeName('.hidden.JPG')).toBe('hidden.jpg')
    expect(safeName('')).toBe('pasted.png')
  })

  it('saves pasted bytes under userData/attachments/<day>, never clobbering an earlier paste', () => {
    const ud = scratch()
    const now = new Date(2026, 10, 6, 23, 41)
    const a = saveAttachment(ud, 'Pasted image.png', new Uint8Array([1, 2, 3]), now)
    const b = saveAttachment(ud, 'Pasted image.png', new Uint8Array([4]), now)
    expect(a).toBe(join(attachmentsDir(ud, now), 'Pasted image.png'))
    expect(b).toBe(join(attachmentsDir(ud, now), 'Pasted image-2.png'))
    expect([...readFileSync(a)]).toEqual([1, 2, 3])
    expect(() => saveAttachment(ud, 'x.png', new Uint8Array(0))).toThrow(/empty/)
  })

  it('thumbnail: images only, scaled to fit the box', () => {
    const d = scratch()
    const png = join(d, 'a.png')
    writeFileSync(png, 'x')
    let asked: unknown
    const loader: ImageLoader = {
      createFromPath: () => ({
        isEmpty: () => false,
        getSize: () => ({ width: 1600, height: 800 }),
        resize: (o) => {
          asked = o
          return { toDataURL: () => 'data:image/png;base64,AAA' }
        }
      })
    }
    expect(thumbnail(loader, png, 160)).toBe('data:image/png;base64,AAA')
    expect(asked).toMatchObject({ width: 160, height: 80 })
    expect(thumbnail(loader, join(d, 'notes.txt'))).toBeNull()
    expect(isImagePath('/x/y.JPEG')).toBe(true)
  })
})

function fakeWindow(focused: boolean): NotifyWindow & { sent: unknown[][]; shown: number } {
  const w = {
    sent: [] as unknown[][],
    shown: 0,
    isDestroyed: () => false,
    isFocused: () => focused,
    isVisible: () => true,
    isMinimized: () => false,
    show: () => void w.shown++,
    restore: () => undefined,
    focus: () => undefined,
    webContents: { send: (...args: unknown[]) => void w.sent.push(args) }
  }
  return w
}

describe('notifications', () => {
  it('only when Tinihero is not the focused app', () => {
    expect(shouldNotify(fakeWindow(true))).toBe(false)
    expect(shouldNotify(fakeWindow(false))).toBe(true)
    expect(shouldNotify(null)).toBe(true)
  })

  it('always silent; never shown while the user looks at Tinihero; a click opens the chat', () => {
    const shown: { title: string; body: string; silent: boolean }[] = []
    let click: () => void = () => undefined
    const win = fakeWindow(true)
    let focused = true
    win.isFocused = () => focused
    const n = new Notifier({
      getWindow: () => win,
      hidden: false,
      clickedChannel: 'helm:notify:clicked',
      showNative: (o, onClick) => {
        shown.push(o)
        click = onClick
        return true
      }
    })
    expect(n.show({ chatId: 'c1', title: 'Fix footer', body: 'Done' })).toBe(false)
    focused = false
    expect(n.show({ chatId: 'c1', title: 'Fix footer', body: 'Done · Worked for 3m' })).toBe(true)
    expect(shown).toEqual([{ title: 'Fix footer', body: 'Done · Worked for 3m', silent: true }])
    click()
    expect(win.shown).toBe(1)
    expect(win.sent).toEqual([['helm:notify:clicked', 'c1']])
  })

  it('hidden test runs record instead of showing, and the badge is the count', () => {
    const badges: string[] = []
    const n = new Notifier({ getWindow: () => null, hidden: true, clickedChannel: 'x', showNative: () => { throw new Error('must not show in tests') }, setDockBadge: (t) => badges.push(t) })
    expect(n.show({ chatId: 'c2', title: 'T', body: 'B' })).toBe(true)
    expect(n.log).toMatchObject([{ chatId: 'c2', title: 'T', body: 'B', silent: true }])
    n.setBadge(3)
    n.setBadge(0)
    expect(badges).toEqual(['3', ''])
  })
})

describe('ChatManager: steer + live changes', () => {
  it('routes steer to the engine and reports when it landed', async () => {
    const events: EngineEvent[] = []
    const fake = new FakeEngine({ stepMs: 5 })
    const mgr = new ChatManager(() => fake, (e) => events.push(e))
    await mgr.start({ chatId: 'c1', brain: 'claude', projectDir: '/tmp/x', access: 'full' })
    expect(await mgr.steer('c1', 's0', { text: 'too early' })).toBe(false)
    const turn = mgr.send('c1', { text: 'go' })
    await new Promise((r) => setTimeout(r, 20))
    expect(await mgr.steer('c1', 's1', { text: 'also blue' })).toBe(true)
    await turn
    expect(events.filter((e) => e.type === 'steered')).toEqual([{ type: 'steered', chatId: 'c1', steerId: 's1' }])
    expect(await mgr.steer('nope', 's2', { text: 'x' })).toBe(false)
  })

  it('counts files changed so far after edits, writes and commands (debounced), never after reads', async () => {
    const events: EngineEvent[] = []
    let peeks = 0
    const fake = new FakeEngine({
      stepMs: 0,
      script: [
        { do: 'tool', kind: 'read', title: 'Read a' },
        { do: 'tool', kind: 'edit', title: 'Edited a' },
        { do: 'pause', ms: LIVE_CHANGES_DEBOUNCE_MS + 150 },
        { do: 'tool', kind: 'write', title: 'Wrote b' },
        { do: 'text', text: 'done' }
      ]
    })
    const mgr = new ChatManager(() => fake, (e) => events.push(e), {
      saver: {
        begin: async () => 'turn',
        end: async () => ({ turnId: 't1', files: [], saved: true }),
        peek: async () => ({ files: ++peeks, adds: 10 * peeks, dels: 1 })
      }
    })
    await mgr.start({ chatId: 'c1', brain: 'claude', projectDir: '/tmp/x', access: 'full' })
    await mgr.send('c1', { text: 'go' })
    // The second write ended right before turn-done: its count is dropped with the turn.
    expect(events.filter((e) => e.type === 'changes-live')).toEqual([{ type: 'changes-live', chatId: 'c1', files: 1, adds: 10, dels: 1 }])
    expect(peeks).toBe(1)
  })
})

describe('peekTurn', () => {
  it('counts the running turn’s changes without making refs or touching the user\'s index', async () => {
    const d = scratch()
    const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' }
    const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: d, env, encoding: 'utf8' })
    git('init', '-q', '-b', 'main')
    writeFileSync(join(d, 'a.txt'), 'one\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'init')
    const cp = await beginTurn('chat1', d)
    writeFileSync(join(d, 'a.txt'), 'one\ntwo\nthree\n')
    writeFileSync(join(d, 'new.html'), '<h1>hi</h1>\n')
    const refsBefore = git('for-each-ref', '--format=%(refname)')
    expect(await peekTurn(cp)).toEqual({ files: 2, adds: 3, dels: 0 })
    expect(git('for-each-ref', '--format=%(refname)')).toBe(refsBefore)
    expect(git('status', '--porcelain')).toBe(' M a.txt\n?? new.html\n')
    const end = await endTurn(cp)
    expect(end.files.map((f) => f.name).sort()).toEqual(['a.txt', 'new.html'])
    expect(existsSync(join(d, 'new.html'))).toBe(true)
  })
})
