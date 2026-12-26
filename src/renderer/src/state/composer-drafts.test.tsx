// @vitest-environment jsdom
/** Half-typed messages: the store, and the real composer keeping and clearing them. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localFakeBackend } from '../lib/backend'
import { Composer } from '../components/Composer'
import { ControllerProvider } from './controller'
import { claimNewTaskDraft, clearDraft, draftOf, draftsOnCall, flushDrafts, newTaskDraftKey, resetDrafts, saveCaret, saveDraft, startSavingDrafts } from './composer-drafts'
import { addQuote, quotesOf, resetQuotes } from './quotes'
import { INITIAL_STATE } from './store'
import type { Chat } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const chat = (id: string): Chat => ({ id, projectId: null, dir: '/work', title: id, brain: 'claude', access: 'full', timeline: [], running: false, needsYou: false, createdAt: 0, updatedAt: 0 })

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
const store = new Map<string, string>()

beforeEach(() => {
  resetDrafts()
  resetQuotes()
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
})

describe('the drafts store', () => {
  it('keeps each chat apart and forgets an empty draft', () => {
    saveDraft('a', { text: 'one' })
    saveDraft('b', { text: 'two' })
    expect(draftOf('a')?.text).toBe('one')
    saveDraft('a', { text: '' })
    expect(draftOf('a')).toBeNull()
    expect(draftOf('b')?.text).toBe('two')
  })

  it('a draft of only files or an intent chip still counts', () => {
    saveDraft('a', { text: '', files: [{ path: '/x.png', name: 'x.png', image: true }] })
    saveDraft('b', { text: '', intent: 'sites' })
    expect(draftOf('a')).not.toBeNull()
    expect(draftOf('b')).not.toBeNull()
  })

  it('survives a restart, without the big previews, and drops chats that are gone', () => {
    startSavingDrafts(() => true)
    saveDraft('c1', { text: 'half a thought', caret: 4, files: [{ path: '/x.png', name: 'x.png', image: true, thumb: 'data:image/png;base64,AAAA' }], quotes: [{ id: 'q', text: 'a quote' }] })
    saveDraft('gone', { text: 'old' })
    saveDraft('draft', { text: 'new task idea' })
    flushDrafts()
    expect(store.get('helm.drafts.v1')).not.toContain('base64')
    resetDrafts()
    resetQuotes()
    startSavingDrafts((id) => id === 'c1')
    expect(draftOf('c1')).toMatchObject({ text: 'half a thought', caret: 4 })
    expect(draftOf('c1')?.files?.[0]?.thumb).toBeUndefined()
    expect(quotesOf('c1').map((q) => q.text)).toEqual(['a quote'])
    expect(draftOf('draft')?.text).toBe('new task idea')
    expect(draftOf('gone')).toBeNull()
  })

  it('on a Live call a half-typed password stays off the disk, and nothing else does', () => {
    startSavingDrafts(() => true)
    draftsOnCall(true)
    saveDraft('c1', { text: 'sunflow' })
    saveDraft('c2', { text: 'my password is sunfl' })
    saveDraft('c3', { text: 'find me a train to Vienna' })
    flushDrafts()
    draftsOnCall(false)
    expect(store.get('helm.drafts.v1')).not.toContain('sunfl')
    expect(store.get('helm.drafts.v1')).toContain('Vienna')
    expect(draftOf('c1')?.text).toBe('sunflow')
  })

  it('a second empty pane gets its own draft, not saved', () => {
    startSavingDrafts(() => true)
    const release = claimNewTaskDraft('p1')
    expect(newTaskDraftKey('p1')).toBe('draft')
    const other = newTaskDraftKey('p2')
    expect(other).toBe('draft:p2')
    saveDraft(other, { text: 'pane only' })
    flushDrafts()
    expect(store.get('helm.drafts.v1')).not.toContain('pane only')
    release()
    expect(newTaskDraftKey('p2')).toBe('draft')
  })

  it('the cursor is kept', () => {
    saveDraft('a', { text: 'hello' })
    saveCaret('a', 2)
    expect(draftOf('a')?.caret).toBe(2)
    clearDraft('a')
    expect(draftOf('a')).toBeNull()
  })
})

describe('the composer', () => {
  const show = (chatId: string | null, c?: Chat) =>
    act(async () => {
      root.render(
        <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={{ ...INITIAL_STATE, chats: { c1: chat('c1'), c2: chat('c2') }, selectedChatId: 'c1' }}>
          <Composer key={chatId ?? 'new'} chatId={chatId} brain="claude" access="full" running={c?.running ?? false} placeholder="x" />
        </ControllerProvider>
      )
    })
  const box = () => container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!
  const type = (value: string, caret = value.length) =>
    act(async () => {
      const el = box()
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.focus()
      el.setSelectionRange(caret, caret)
      // React's onSelect follows the keyboard and mouse.
      el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'ArrowLeft' }))
    })

  it('type, switch, come back: text and cursor are there', async () => {
    await show('c1')
    await type('fix the header please', 7)
    await show('c2')
    expect(box().value).toBe('')
    await show('c1')
    expect(box().value).toBe('fix the header please')
    expect(box().selectionStart).toBe(7)
  })

  it('New Task keeps its own draft too', async () => {
    await show(null)
    await type('a new idea')
    await show('c1')
    expect(box().value).toBe('')
    await show(null)
    expect(box().value).toBe('a new idea')
  })

  it('a quote chip stays with its chat', async () => {
    await show('c1')
    act(() => void addQuote('c1', 'the bit he asked about'))
    await show('c2')
    await show('c1')
    expect(container.textContent).toContain('the bit he asked about')
  })

  it('sending clears it, also for a New Task whose composer goes away', async () => {
    await show('c1')
    await type('send me')
    await act(async () => box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(draftOf('c1')).toBeNull()
    await show(null)
    await type('new task message')
    expect(draftOf('draft')?.text).toBe('new task message')
    await act(async () => box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(draftOf('draft')).toBeNull()
  })
})
