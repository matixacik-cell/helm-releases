// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { ChatView } from '../components/ChatView'
import { chatPictures } from '../features/pictures/chat-pictures'
import { ControllerProvider } from '../state/controller'
import { INITIAL_STATE } from '../state/store'
import type { Chat, TimelineItem, ToolStep } from '../types'
import { localFakeBackend } from './backend'
import { picturesInSteps, withStepPictures } from './step-pictures'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
for (const k of ['ResizeObserver', 'IntersectionObserver'] as const)
  (globalThis as Record<string, unknown>)[k] ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } }
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never
Element.prototype.scrollTo ??= function () {}
Element.prototype.animate ??= (() => ({ finished: Promise.resolve(), cancel() {} })) as never

const CHROME = 'Google Chrome'
const step = (id: string, title: string, from?: number, to?: number, more: Partial<ToolStep> = {}): ToolStep =>
  ({ id, kind: 'computer', title, status: 'ok', ...(from !== undefined ? { startedAt: from } : {}), ...(to !== undefined ? { endedAt: to } : {}), ...more })
const tools = (id: string, ...steps: ToolStep[]): TimelineItem => ({ kind: 'tools', id, steps, startedAt: steps[0]?.startedAt, endedAt: steps.at(-1)?.endedAt } as TimelineItem)
const screen = (id: string, at: number, app = CHROME): TimelineItem => ({ kind: 'screen', id, shot: { id, app, label: app, width: 1024, height: 747, at } })
const user = (id: string): TimelineItem => ({ kind: 'user', id, text: 'Go', at: 1 })
const text = (id: string): TimelineItem => ({ kind: 'text', id, text: 'Done.', done: true })
const placed = (items: readonly TimelineItem[]) => Object.fromEntries(items.flatMap((i) => (i.kind === 'tools' ? i.steps : [])).filter((s) => s.pictures).map((s) => [s.id, s.pictures!.map((p) => p.key)]))

describe('a picture belongs to the step that took it', () => {
  it('goes to the step running at that moment, and the steps it kept apart are one list again', () => {
    const items = [
      user('u1'),
      tools('g1', step('a', `Clicked in ${CHROME}`, 10, 20), step('b', `Took a screenshot of ${CHROME}`, 30, 40)),
      screen('s1', 35),
      tools('g2', step('c', `Typed in ${CHROME}`, 50, 60), step('d', `Took a screenshot of ${CHROME}`, 70, 80)),
      screen('s2', 75),
      text('t1'),
      { kind: 'worked', id: 'w1', ms: 100 } as TimelineItem
    ]
    const before = JSON.stringify(items)
    const out = picturesInSteps(items)
    expect(out.map((i) => i.id)).toEqual(['u1', 'g1', 't1', 'w1'])
    expect(out[1]).toMatchObject({ startedAt: 10, endedAt: 80, steps: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] })
    expect(placed(out)).toEqual({ b: ['screen:s1'], d: ['screen:s2'] })
    // The stored chat is not touched, and the viewer still steps through every picture in order.
    expect(JSON.stringify(items)).toBe(before)
    expect(chatPictures(out)).toEqual(chatPictures(items))
  })

  it('a click and a screenshot running together: the screenshot step has it', () => {
    const both = tools('g', step('shot', `Took a screenshot of ${CHROME}`, 10, 40), step('click', `Clicked in ${CHROME}`, 11, 41))
    expect(placed(picturesInSteps([user('u'), both, screen('s', 30)]))).toEqual({ shot: ['screen:s'] })
    const apps = tools('g', step('n', 'Took a screenshot of Notes', 10, 40), step('c', `Took a screenshot of ${CHROME}`, 10, 40))
    expect(placed(picturesInSteps([user('u'), apps, screen('s1', 30), screen('s2', 31, 'Notes')]))).toEqual({ c: ['screen:s1'], n: ['screen:s2'] })
  })

  it('old chats: steps without times, and a picture no step in its turn explains', () => {
    const old = [user('u'), tools('g', step('a', `Took a screenshot of ${CHROME}`), step('b', `Took a screenshot of ${CHROME}`)), screen('s1', 5), screen('s2', 6)]
    expect(Object.values(placed(picturesInSteps(old))).flat().sort()).toEqual(['screen:s1', 'screen:s2'])
    const alone = picturesInSteps([...old, user('u2'), screen('s3', 9, 'Notes'), text('t')])
    expect(alone.at(-2)).toMatchObject({ kind: 'tools', steps: [{ title: 'Took a screenshot of Notes', status: 'ok', pictures: [{ key: 'screen:s3' }] }] })
  })

  it('a screenshot file an older version saved goes to its step; lists split by words or another kind of step stay apart', () => {
    const shot = step('r', 'Took a screenshot', 10, 20, { kind: 'other', tool: 'mcp__helm-roblox__screen_capture' })
    const out = picturesInSteps([user('u'), tools('g1', step('x', 'Clicked in Notes', 1, 2)), tools('g2', shot), { kind: 'roblox-shot', id: 'rs', path: '/p/1.png', at: 15 }, text('t'), tools('g3', step('y', 'Ran tests', 30, 40, { kind: 'bash' }))])
    expect(out.map((i) => i.id)).toEqual(['u', 'g1', 'g2', 't', 'g3'])
    expect(placed(out)).toEqual({ r: ['saved:rs'] })
  })

  it('gives the same objects back while nothing changed, so rows do not redraw', () => {
    const plain = { timeline: [user('u'), tools('g', step('a', 'Clicked', 1, 2))] }
    expect(withStepPictures(plain)).toBe(plain)
    const items = [user('u'), tools('g', step('a', `Took a screenshot of ${CHROME}`, 1, 9)), screen('s', 5), text('t')]
    const a = picturesInSteps(items)
    const b = picturesInSteps([...items, text('t2')])
    expect(b.slice(0, 3).every((item, i) => item === a[i])).toBe(true)
  })
})

async function draw(timeline: TimelineItem[], dots = false) {
  const chat: Chat = { id: 'c1', projectId: null, dir: '/w', title: 'T', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: 0, updatedAt: 0, timeline }
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend()} host={{}} initialState={{ ...INITIAL_STATE, chats: { c1: chat }, selectedChatId: 'c1' }}>
      <ChatView chat={chat} dotConversation={dots} />
    </ControllerProvider>
  ))
  return { host, done: () => (act(() => root.unmount()), host.remove()) }
}
const pictureRows = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>('button[data-picture-key]')]
const counter = () => document.querySelector('[data-picture-counter]')?.textContent?.replace(/\s+/g, ' ').trim()

it.each([false, true])('draws no card between the messages: the step opens the picture, also with the keyboard (dots: %s)', async (dots) => {
  const { host, done } = await draw([
    user('u1'), tools('g1', step('a', `Clicked in ${CHROME}`, 10, 20), step('b', `Took a screenshot of ${CHROME}`, 30, 40)), screen('s1', 35),
    tools('g2', step('c', `Took a screenshot of ${CHROME}`, 50, 60)), screen('s2', 55), text('t1'), { kind: 'worked', id: 'w1', ms: 47_000 }
  ], dots)
  expect(host.querySelector('img, [data-screen-card]')).toBeNull()
  const worked = host.querySelector<HTMLButtonElement>('[data-worked-toggle]')!
  expect(worked.textContent).toContain('3 steps')
  await act(async () => worked.click())
  const rows = pictureRows(host)
  expect(rows.map((r) => r.dataset.pictureKey)).toEqual(['screen:s1', 'screen:s2'])
  expect(rows[1]!.getAttribute('aria-label')).toBe(`Took a screenshot of ${CHROME}. Open the picture`)
  // A real button: Tab reaches it, Enter and Space click it.
  expect(rows[1]!.tabIndex).toBe(0)
  await act(async () => rows[1]!.click())
  expect(counter()).toBe('2 / 2')
  done()
})

it('a saved screenshot with no step of its own in an old, unfinished turn still opens', async () => {
  const { host, done } = await draw([user('u1'), text('t1'), { kind: 'roblox-shot', id: 'rs', path: '/p/1.png', at: 15 }])
  expect(host.querySelector('[data-chat-scroller] img')).toBeNull()
  await act(async () => host.querySelector<HTMLButtonElement>('[data-steps-toggle]')!.click())
  await act(async () => pictureRows(host)[0]!.click())
  expect(counter() ?? '').not.toContain('2')
  expect(document.querySelector('[data-picture-viewer]')).not.toBeNull()
  done()
})
