// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RowKeyContext, RowViewContext, rowMemoryFor, useFresh, useKeepRow, useRowState, type RowView } from './row-memory'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let box: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})
afterEach(() => {
  act(() => root.unmount())
  box.remove()
  vi.restoreAllMocks()
})

const view = (over: Partial<RowView> = {}): RowView => ({ shownAt: -10_000, openRows: new Set(), played: new Set(), ui: new Map(), keep: () => undefined, ...over })
const inRow = (v: RowView | null, key: string, child: React.ReactNode) => <RowViewContext.Provider value={v}><RowKeyContext.Provider value={key}>{child}</RowKeyContext.Provider></RowViewContext.Provider>

function Toggle() {
  const [on, setOn] = useRowState('fold', false)
  return <button onClick={() => setOn(!on)}>{on ? 'open' : 'shut'}</button>
}
const text = () => box.textContent
const click = () => act(async () => box.querySelector('button')!.click())
const draw = (node: React.ReactNode) => act(async () => root.render(node))

describe('what the user opened', () => {
  it('comes back when the row returns to the page', async () => {
    const v = view()
    await draw(inRow(v, 'r', <Toggle />))
    await click()
    expect(text()).toBe('open')
    await draw(null)
    await draw(inRow(v, 'r', <Toggle />))
    expect(text()).toBe('open')
  })
  it('belongs to that row only', async () => {
    const v = view()
    await draw(inRow(v, 'r', <Toggle />))
    await click()
    await draw(null)
    await draw(inRow(v, 'other', <Toggle />))
    expect(text()).toBe('shut')
  })
  it('outside the chat list it is plain state', async () => {
    await draw(inRow(null, '', <Toggle />))
    await click()
    expect(text()).toBe('open')
    await draw(null)
    await draw(inRow(null, '', <Toggle />))
    expect(text()).toBe('shut')
  })
})

function Fresh({ slot }: { slot?: string }) {
  return <i>{useFresh(slot) ? 'fresh' : 'still'}</i>
}

describe('entrances', () => {
  it('a row that arrives while the user watches plays one, once', async () => {
    const v = view()
    await draw(inRow(v, 'r', <Fresh />))
    expect(text()).toBe('fresh')
    await draw(null)
    await draw(inRow(v, 'r', <Fresh />))
    expect(text()).toBe('still')
  })
  it('a row that was in the chat when it opened never does, however late it is first drawn', async () => {
    await draw(inRow(view({ openRows: new Set(['r']) }), 'r', <Fresh />))
    expect(text()).toBe('still')
  })
  it('the first moments after a chat opens do not count as live', async () => {
    await draw(inRow(view({ shownAt: performance.now() }), 'r', <Fresh />))
    expect(text()).toBe('still')
  })
  it('two parts of one row each have their own', async () => {
    const v = view()
    await draw(inRow(v, 'r', <><Fresh /><Fresh slot="reply" /></>))
    expect(text()).toBe('freshfresh')
  })
  it('outside the chat list everything is new', async () => {
    await draw(inRow(null, '', <Fresh />))
    expect(text()).toBe('fresh')
  })
})

function Keeper({ active }: { active: boolean }) {
  useKeepRow(active)
  return null
}

describe('a row that must stay', () => {
  it('is held while active and let go after', async () => {
    const keep = vi.fn()
    const v = view({ keep })
    await draw(inRow(v, 'r', <Keeper active={false} />))
    expect(keep).not.toHaveBeenCalled()
    await draw(inRow(v, 'r', <Keeper active />))
    expect(keep).toHaveBeenLastCalledWith('r', true)
    await draw(inRow(v, 'r', <Keeper active={false} />))
    expect(keep).toHaveBeenLastCalledWith('r', false)
  })
})

describe('what a chat remembers', () => {
  it('is the same object when the user comes back', () => {
    const a = rowMemoryFor('chat-a')
    a.px.set('r', 120)
    expect(rowMemoryFor('chat-a').px.get('r')).toBe(120)
  })
  it('only the most recent chats are kept', () => {
    const first = rowMemoryFor('oldest')
    first.px.set('r', 1)
    for (let i = 0; i < 30; i++) rowMemoryFor(`filler-${i}`)
    expect(rowMemoryFor('oldest').px.has('r')).toBe(false)
  })
})
