// @vitest-environment jsdom
/**
 * A dot's approval card answered: the row the user clicked shows pressed, the card stays mounted and
 * closes (AnswerFold) into one quiet line ("Sent" / "Not sent"), never swapped for another card in one frame. Reduce motion: the
 * line at once.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider } from '../../state/controller'
import { INITIAL_STATE } from '../../state/store'
import type { Chat, TimelineItem } from '../../types'
import { DotApproval, answeredWords } from './SetupProposal'
import { approvalChoice } from './choices'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
type Approval = Extract<TimelineItem, { kind: 'approval' }>

const item: Approval = { kind: 'approval', id: 'ap1', title: 'Send an email to Jess', detail: 'The invoice is attached.', toolKind: 'other', state: 'waiting' } as Approval
const chat: Chat = { id: 'dot_jeff', projectId: null, dir: '/d', title: 'Jeff', brain: 'claude', access: 'full', timeline: [item], running: true, needsYou: true, createdAt: 0, updatedAt: 0 }
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.useFakeTimers()
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  delete document.documentElement.dataset.motion
})
const show = (it: Approval) => act(async () => {
  root.render(<ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={{ ...INITIAL_STATE, chats: { [chat.id]: { ...chat, timeline: [it] } } }}><DotApproval chat={chat} item={it} /></ControllerProvider>)
})
const q = (s: string) => host.querySelector(s)

describe('a dot’s approval card folds into one quiet line', () => {
  it('marked and closing (the same card, still mounted), then "Sent"', async () => {
    // jsdom has no animations: one that ends when the test says so.
    const running: { onfinish?: (() => void) | null; cancel: () => void }[] = []
    Element.prototype.animate = (() => { const a = { cancel() {} }; running.push(a); return a }) as never
    await show(item)
    const card = q('[data-choice-option="0"]')
    await act(async () => (q('[data-choice-option="0"]') as HTMLButtonElement).click())
    // The very same row, marked, in a card that no longer takes a click; the line is already there.
    expect(q('[data-choice-option="0"]')).toBe(card)
    expect(card?.className).toContain('is-on')
    expect(q('[data-answer-card]')?.hasAttribute('inert')).toBe(true)
    expect(q('[data-dot-approval-line]')?.textContent).toContain('Sent')
    // Main's answer arrives: still the same line, no second card.
    await show({ ...item, state: 'allowed' })
    await act(async () => running.forEach((a) => a.onfinish?.()))
    expect(q('[data-choice-option]')).toBeNull()
    expect(host.querySelectorAll('[data-dot-approval-line]')).toHaveLength(1)
  })

  it('Reduce motion: the line at once', async () => {
    document.documentElement.dataset.motion = 'reduce'
    await show(item)
    await act(async () => (q('[data-choice-option="2"]') as HTMLButtonElement).click())
    await act(async () => void vi.advanceTimersByTime(0))
    expect(q('[data-dot-approval-line]')?.textContent).toContain('Not sent')
  })

  it('the words follow the card’s own buttons', () => {
    const post = approvalChoice({ title: 'Post on LinkedIn' })
    expect(answeredWords(post, 'allow')).toBe('Posted')
    expect(answeredWords(approvalChoice({ title: 'Run deploy' }), 'deny')).toBe('Not allowed')
    expect(answeredWords(approvalChoice({ title: 'Send a message' }), 'change')).toBe('Changes asked')
  })
})
