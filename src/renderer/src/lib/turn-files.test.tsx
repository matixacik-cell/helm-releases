// @vitest-environment jsdom
/** The guard: a turn that makes hundreds of files never fills a chat with cards, in any place that shows them. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { MAX_TURN_CARDS } from '@shared/artifacts'
import type { FileChange } from '@shared/engine'
import { ChatView } from '../components/ChatView'
import { TaskMonitor } from '../features/monitor/Panel'
import { ControllerProvider } from '../state/controller'
import { INITIAL_STATE } from '../state/store'
import type { Chat, TimelineItem } from '../types'
import { localFakeBackend } from './backend'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
for (const k of ['ResizeObserver', 'IntersectionObserver'] as const)
  (globalThis as Record<string, unknown>)[k] ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } }
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never
Element.prototype.scrollTo ??= function () {}
Element.prototype.animate ??= (() => ({ finished: Promise.resolve(), cancel() {} })) as never

const f = (name: string): FileChange => ({ path: name, name, status: 'added', adds: 1, dels: 0, bytes: 600 })
const site = [f('index.html'), f('styles.css'), ...Array.from({ length: 300 }, (_, i) => f(`public/logos/tool-${i}.svg`))]
// No folder holds enough of these to be a set.
const scattered = [f('index.html'), ...Array.from({ length: 300 }, (_, i) => f(`tool${i}/logo.svg`))]
const turn = (files: FileChange[]): TimelineItem[] => [
  { kind: 'user', id: 'u', text: 'Build me a website with the logo of every tool.', at: 1 },
  { kind: 'text', id: 't', text: 'The site is ready.', done: true },
  { kind: 'changes', id: 'c', files, saved: false }
]

let chats = 0
async function draw(what: 'chat' | 'dot' | 'monitor', timeline: TimelineItem[]) {
  const id = `c${++chats}` // What was opened in a chat is remembered by its id.
  const chat: Chat = { id, projectId: null, dir: '/w', title: 'T', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: 0, updatedAt: 0, timeline, monitor: { open: true } }
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend()} host={{}} initialState={{ ...INITIAL_STATE, chats: { [id]: chat }, selectedChatId: id }}>
      {what === 'monitor' ? <TaskMonitor /> : <ChatView chat={chat} dotConversation={what === 'dot'} />}
    </ControllerProvider>
  ))
  const rows = () => [...host.querySelectorAll<HTMLElement>(what === 'monitor' ? '[data-monitor="artifacts"] [data-row="artifact"], [data-monitor="artifacts"] [data-monitor-row="artifact"]' : '[data-artifact-card], [data-artifact-set]')]
  return { host, rows, done: () => (act(() => root.unmount()), host.remove()) }
}

it.each(['chat', 'dot', 'monitor'] as const)('300 logos and a page are two things (%s)', async (what) => {
  const { rows, done } = await draw(what, turn(site))
  expect(rows()).toHaveLength(2)
  expect(rows()[0]!.textContent + rows()[1]!.textContent).toMatch(/index\.html/)
  expect(rows()[0]!.textContent + rows()[1]!.textContent).toMatch(/300 SVG files in public\/logos/)
  done()
})

it.each(['chat', 'dot', 'monitor'] as const)('300 pictures in 300 folders stay under the limit, the page still shows (%s)', async (what) => {
  const { host, rows, done } = await draw(what, turn(scattered))
  expect(rows()).toHaveLength(MAX_TURN_CARDS)
  expect(rows().some((row) => row.textContent!.includes('index.html'))).toBe(true)
  if (what !== 'monitor') {
    const more = host.querySelector<HTMLButtonElement>('[data-more-files]')!
    expect(more.textContent).toBe('and 297 more files')
    expect(host.querySelector('[data-more-file]')).toBeNull()
    await act(async () => more.click())
    // A page at a time, down to the last one.
    expect(host.querySelectorAll('[data-more-file]')).toHaveLength(30)
    for (let i = 0; i < 3; i++) await act(async () => host.querySelector<HTMLButtonElement>('[data-show-more]')!.click())
    expect(host.querySelectorAll('[data-more-file]')).toHaveLength(297)
    expect(rows()).toHaveLength(MAX_TURN_CARDS)
  } else expect(host.querySelector('[data-monitor="artifacts"] [data-show-more]')!.getAttribute('data-show-more')).toBe('297')
  done()
})

it.each(['chat', 'dot'] as const)('300 pictures ChatGPT made: the first few, the others open from one row (%s)', async (what) => {
  const pictures = Array.from({ length: 300 }, (_, i): TimelineItem => ({ kind: 'generated-image', id: `g${i}`, path: `/p/${i}.png` }))
  const { host, done } = await draw(what, [{ kind: 'user', id: 'u', text: 'Draw', at: 1 }, ...pictures, { kind: 'user', id: 'u2', text: 'One more', at: 2 }, { kind: 'generated-image', id: 'last', path: '/p/last.png' }])
  expect(host.querySelectorAll('[data-generated-image-card]')).toHaveLength(MAX_TURN_CARDS + 1)
  const more = host.querySelector<HTMLButtonElement>('[data-more-files]')!
  expect(more.textContent).toBe('and 296 more pictures')
  await act(async () => more.click())
  await act(async () => host.querySelector<HTMLButtonElement>('[data-more-file="7.png"]')!.click())
  expect(document.querySelector('[data-picture-counter]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('8 / 301')
  done()
})

it('a document and two pictures are three cards', async () => {
  const { host, rows, done } = await draw('chat', turn([f('Notes.docx'), f('front.png'), f('inside.png')]))
  expect(rows().map((row) => row.dataset.artifactCard)).toEqual(['Notes.docx', 'front.png', 'inside.png'])
  expect(host.querySelector('[data-more-files]')).toBeNull()
  done()
})
