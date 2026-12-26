// @vitest-environment jsdom
/**
 * Drag a chat in Recent tasks to a new place. A line marks where it would land
 * (upper half of a row = above it), the dragged row dims, and the drop saves the whole list as ids.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ControllerProvider, useController } from '../../state/controller'
import { INITIAL_STATE, newChat, orderedRecentChats, reducer, type AppState } from '../../state/store'
import { setDraggedChat } from '../../state/chat-drag'
import { localFakeBackend } from '../../lib/backend'
import { CHAT_DRAG_TYPE } from '../../lib/split-layout'
import { RecentReorder, useRowReorder } from './reorder'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  setDraggedChat(null)
})

function Row({ id }: { id: string }) {
  const reorder = useRowReorder(id, true)
  return (
    <div
      data-chat-row={id}
      draggable
      {...reorder?.attrs}
      {...reorder?.props}
      onDragStart={(e) => { setDraggedChat(id); reorder?.start(e) }}
      onDragEnd={() => { setDraggedChat(null); reorder?.end() }}
    >
      {id}
      {reorder?.edge && <span data-drop-line={reorder.edge} />}
    </div>
  )
}

let order: () => string[] = () => []
function List() {
  const { state } = useController()
  const ids = orderedRecentChats(state).map((c) => c.id)
  order = () => state.recentOrder
  return (
    <>
      <RecentReorder ids={ids}>{ids.map((id) => <Row key={id} id={id} />)}</RecentReorder>
      <Row id="outside" />
    </>
  )
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-chat-row="${id}"]`)!
const shown = () => [...document.querySelectorAll('[data-chat-row]')].map((r) => r.getAttribute('data-chat-row')).filter((id) => id !== 'outside')

/** A drag event as the browser sends it: the drag's types are readable, each row is 28 px high from y = 100. */
function fire(type: string, id: string, clientY = 0, types: string[] = [CHAT_DRAG_TYPE]): Event {
  const el = row(id)
  el.getBoundingClientRect = () => ({ top: 100, height: 28, left: 0, width: 200, right: 200, bottom: 128, x: 0, y: 100, toJSON: () => ({}) })
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(e, { clientY, dataTransfer: { types, dropEffect: 'none', effectAllowed: 'move', setData: () => {}, setDragImage: () => {} } })
  act(() => { el.dispatchEvent(e) })
  return e
}

async function mount(): Promise<{ a: string; b: string; c: string }> {
  let s: AppState = INITIAL_STATE
  const made = ['A', 'B', 'C'].map((t, i) => newChat(null, s.draft, t, 1000 + i))
  for (const chat of made) s = reducer(s, { type: 'chat/create', chat })
  await act(async () => {
    root.render(
      <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={s}>
        <List />
      </ControllerProvider>
    )
  })
  return { a: made[0]!.id, b: made[1]!.id, c: made[2]!.id }
}

describe('Recent tasks: drag to a new place', () => {
  it('shows the line on the half the pointer is on, dims the dragged row, and the drop reorders', async () => {
    const { a, b, c } = await mount()
    expect(shown()).toEqual([c, b, a])

    fire('dragstart', a)
    expect(row(a).hasAttribute('data-dragging')).toBe(true)

    const over = fire('dragover', c, 105)
    expect(over.defaultPrevented).toBe(true)
    expect(row(c).querySelector('[data-drop-line]')!.getAttribute('data-drop-line')).toBe('before')
    fire('dragover', c, 120)
    expect(row(c).querySelector('[data-drop-line]')!.getAttribute('data-drop-line')).toBe('after')
    fire('dragover', b, 105)
    expect(row(c).querySelector('[data-drop-line]')).toBeNull()
    expect(row(b).getAttribute('data-drop-edge')).toBe('before')

    fire('drop', c, 105)
    fire('dragend', a)
    expect(order()).toEqual([a, c, b])
    expect(shown()).toEqual([a, c, b])
    expect(document.querySelector('[data-drop-line], [data-dragging]')).toBeNull()
  })

  it('a place that changes nothing takes no drop, and neither does something that is not a chat', async () => {
    const { a, b, c } = await mount()
    fire('dragstart', b)
    // b already sits right under c and right above a.
    expect(fire('dragover', c, 120).defaultPrevented).toBe(false)
    expect(fire('dragover', a, 105).defaultPrevented).toBe(false)
    expect(document.querySelector('[data-drop-line]')).toBeNull()
    fire('drop', c, 120)
    expect(order()).toEqual([])
    fire('dragend', b)

    setDraggedChat(null)
    expect(fire('dragover', c, 105, ['Files']).defaultPrevented).toBe(false)
    setDraggedChat(a)
    expect(fire('dragover', c, 105, ['Files']).defaultPrevented).toBe(false)
    expect(shown()).toEqual([c, b, a])
  })

  it('a row outside Recent tasks takes no part', async () => {
    const { a } = await mount()
    expect(row('outside').hasAttribute('data-reorder')).toBe(false)
    fire('dragstart', a)
    expect(fire('dragover', 'outside', 105).defaultPrevented).toBe(false)
  })
})
