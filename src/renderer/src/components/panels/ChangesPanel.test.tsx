// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Chat, TimelineItem } from '../../types'

const controller = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('../../state/controller', () => ({ useController: () => controller.current }))
vi.mock('../../features/copies/api', () => ({ copiesApi: () => null }))
import { ChangesPanel } from './ChangesPanel'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const turn = (o: object = {}) => ({ kind: 'changes', id: 't1', files: [{ path: 'a.ts', name: 'a.ts', adds: 1, dels: 0 }], ...o }) as unknown as TimelineItem
const streaming = (text: string) => ({ kind: 'text', id: 'm', text, done: false }) as unknown as TimelineItem

describe('the open diff of a turn', () => {
  let root: Root
  let turnDiff: ReturnType<typeof vi.fn>
  const show = (timeline: TimelineItem[], dir = '/work') => {
    const chat = { id: 'c', running: true, timeline } as unknown as Chat
    controller.current = { selectedChat: chat, ui: { changesTurn: 't1' }, setUi: () => undefined, host: stableHost, dirOf: () => dir }
  }
  let stableHost: { turnDiff: typeof turnDiff }
  const paint = async () => {
    await act(async () => {
      root.render(createElement(ChangesPanel))
    })
  }

  beforeEach(() => {
    turnDiff = vi.fn(async () => '')
    stableHost = { turnDiff }
    root = createRoot(document.createElement('div'))
  })
  afterEach(() => {
    act(() => root.unmount())
  })

  it('is fetched once while other text streams in', async () => {
    const t = turn()
    for (const text of ['a', 'ab', 'abc', 'abcd']) {
      show([t, streaming(text)])
      await paint()
    }
    expect(turnDiff).toHaveBeenCalledTimes(1)
    expect(turnDiff).toHaveBeenCalledWith('/work', 'c', 't1')
  })
  it('is fetched again when that turn changes, such as Undo', async () => {
    show([turn()])
    await paint()
    show([turn({ undone: true })])
    await paint()
    expect(turnDiff).toHaveBeenCalledTimes(2)
  })
  it('is fetched again when the chat moves to another folder', async () => {
    const t = turn()
    show([t], '/work')
    await paint()
    show([t], '/copy')
    await paint()
    expect(turnDiff).toHaveBeenCalledTimes(2)
    expect(turnDiff).toHaveBeenLastCalledWith('/copy', 'c', 't1')
  })
})
