// @vitest-environment jsdom
/**
 * The empty message box always shows grey words that are never sent. The real composer: empty, a lone newline
 * (Shift+Enter), a space, after sending, switching chats; the home box's examples; and Dots' box.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider } from '../../state/controller'
import { resetDrafts, saveDraft } from '../../state/composer-drafts'
import { INITIAL_STATE } from '../../state/store'
import type { Chat } from '../../types'
import { Composer } from '../Composer'
import { boxText, looksEmpty } from './box-text'
import { ComposerHint, chatExample, EXAMPLE_EVERY_MS, HINT_ROLL_MS, HOME_EXAMPLES, homeHint } from './ComposerHint'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const chat = (id: string): Chat => ({ id, projectId: null, dir: '/work', title: id, brain: 'claude', access: 'full', timeline: [], running: false, needsYou: false, createdAt: 0, updatedAt: 0 })
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const store = new Map<string, string>()

beforeEach(() => {
  resetDrafts()
  store.clear()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  delete document.documentElement.dataset.motion
})

// The words on show now (during a change the old line is still leaving beside it, data-hint-leaving).
const hint = () => container.querySelector('[data-composer-hint]') ? container.querySelector('[data-composer-hint] [data-hint-line]')?.textContent ?? '' : null
const box = () => container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!
const type = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), value)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
const show = (chatId: string | null, examples?: readonly string[]) =>
  act(async () => {
    root.render(
      <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={{ ...INITIAL_STATE, chats: { c1: chat('c1'), c2: chat('c2') }, selectedChatId: 'c1' }}>
        <Composer key={chatId ?? 'new'} chatId={chatId} brain="claude" access="full" running={false} placeholder={chatId ? 'Continue this task...' : homeHint('Tinihero')} {...(examples ? { examples } : {})} />
      </ControllerProvider>
    )
  })

// In a chat the default look shows an example ask with the Tab key (the redesign's chat box), the first one in a new task.
const CHAT_HINT = chatExample(0)

describe('the empty message box always says something', () => {
  it('the words, and the box itself carries them for screen readers', async () => {
    await show('c1')
    expect(hint()).toBe(CHAT_HINT)
    expect(box().getAttribute('aria-placeholder')).toBe(CHAT_HINT)
    // The words are not in the box: nothing to send.
    expect(box().value).toBe('')
  })

  it('a lone newline, spaces or a tab still show them (the native placeholder vanished here); real text hides them', async () => {
    await show('c1')
    for (const blank of ['\n', '   ', '\t\n ']) {
      await type(blank)
      expect(hint()).toBe(CHAT_HINT)
      // Nothing is kept, so there is one cursor position: arrow keys, Home and End have nowhere to go (the user saw the
      // cursor drawn through the hint's first letter). Where it is drawn: scripts/e2e-empty-box.mjs.
      expect(box().value).toBe('')
      expect(box().selectionStart).toBe(0)
    }
    await type('fix the header')
    expect(hint()).toBeNull()
    await type('')
    expect(hint()).toBe(CHAT_HINT)
  })

  it('switching chats and coming back to an empty box', async () => {
    await show('c1')
    await type('\n')
    await show('c2')
    expect(hint()).toBe(CHAT_HINT)
    await show('c1')
    expect(hint()).toBe(CHAT_HINT)
  })

  it('a draft of spaces from an earlier version comes back empty; spaces around words stay', async () => {
    saveDraft('c1', { text: '  ', caret: 2 })
    await show('c1')
    expect(box().value).toBe('')
    expect(hint()).toBe(CHAT_HINT)
    await type('fix ')
    expect(box().value).toBe('fix ')
    expect(boxText('\n\u00a0 ')).toBe('')
    expect(boxText(' a\n')).toBe(' a\n')
  })

  it('hold to talk: the modifier let go first, the Space still down types no blanks', async () => {
    vi.stubGlobal('helm', { ...(window as { helm?: object }).helm, dictation: undefined })
    await show('c1')
    await act(async () => box().focus())
    const key = (name: 'keydown' | 'keyup', init: KeyboardEventInit) => {
      const e = new KeyboardEvent(name, { bubbles: true, cancelable: true, ...init })
      box().dispatchEvent(e)
      return e.defaultPrevented
    }
    expect(key('keydown', { code: 'Space', key: '\u00a0', altKey: true })).toBe(true)
    key('keyup', { code: 'AltLeft', key: 'Alt' })
    expect(key('keydown', { code: 'Space', key: ' ', repeat: true })).toBe(true)
    key('keyup', { code: 'Space', key: ' ' })
    // The next Space is a real one.
    expect(key('keydown', { code: 'Space', key: ' ' })).toBe(false)
    vi.unstubAllGlobals()
  })

  it('home: "Ask Tinihero anything", then the examples every 4 s with a roll, never while the user types', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    await show(null, HOME_EXAMPLES)
    expect(hint()).toBe('Ask Tinihero anything')
    await act(async () => void vi.advanceTimersByTime(EXAMPLE_EVERY_MS))
    expect(hint()).toBe(HOME_EXAMPLES[0])
    expect(container.querySelector('[data-composer-hint] .composer-hint-roll')).not.toBeNull()
    await type('build')
    await act(async () => void vi.advanceTimersByTime(EXAMPLE_EVERY_MS * 3))
    expect(hint()).toBeNull()
    await type('')
    expect(hint()).toBe('Ask Tinihero anything')
  })

  it('a clean roll, never a blank frame: old and new line in the same render, in a one-line window', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    await show(null, HOME_EXAMPLES)
    await act(async () => void vi.advanceTimersByTime(EXAMPLE_EVERY_MS))
    // The very render that changed the words holds both.
    const win = container.querySelector<HTMLElement>('[data-composer-hint] [data-hint-window]')!
    expect(win.className).toContain('composer-hint-window')
    const track = win.querySelector<HTMLElement>('[data-hint-track]')!
    expect(track.className).toContain('composer-hint-roll')
    const kids = [...track.children].map((k) => k.textContent)
    expect(kids).toEqual(['Ask Tinihero anything', HOME_EXAMPLES[0]])
    await act(async () => void vi.advanceTimersByTime(HINT_ROLL_MS + 50))
    expect(container.querySelector('[data-hint-leaving]')).toBeNull()
    expect(container.querySelector('[data-hint-track]')!.className).not.toContain('composer-hint-roll')
    expect(hint()).toBe(HOME_EXAMPLES[0])
  })

  it('Reduce motion: the words still change, as a plain crossfade (glass.css)', async () => {
    document.documentElement.dataset.motion = 'reduce'
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    await show(null, HOME_EXAMPLES)
    await act(async () => void vi.advanceTimersByTime(EXAMPLE_EVERY_MS))
    expect(hint()).toBe(HOME_EXAMPLES[0])
    // The crossfade itself is CSS: src/main/composer-hint-motion.test.ts.
  })

  it('a hidden window runs no timer: the words wait until it is back', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    await show(null, HOME_EXAMPLES)
    await act(async () => void vi.advanceTimersByTime(EXAMPLE_EVERY_MS * 3))
    expect(hint()).toBe('Ask Tinihero anything')
    hidden.mockReturnValue(false)
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    await act(async () => void vi.advanceTimersByTime(EXAMPLE_EVERY_MS))
    expect(hint()).toBe(HOME_EXAMPLES[0])
    hidden.mockRestore()
  })

  it('the app name in the hint', () => {
    expect(homeHint('Tinihero')).toBe('Ask Tinihero anything')
    expect(looksEmpty(' \n')).toBe(true)
    expect(looksEmpty(' a')).toBe(false)
  })

  it('the hint on its own (Dots uses it too): hidden when told so', async () => {
    await act(async () => root.render(<div className="relative"><ComposerHint text="Message Jeff" show={false} /></div>))
    expect(hint()).toBeNull()
    await act(async () => root.render(<div className="relative"><ComposerHint text="Message Jeff" show /></div>))
    expect(hint()).toBe('Message Jeff')
  })
})
