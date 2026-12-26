// @vitest-environment jsdom
/** Allow / Deny answered once: a quick second click, or the other button, sends nothing more. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ApprovalCard } from './ApprovalCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('a second quick click sends nothing, and the answered card is its one line', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const onAnswer = vi.fn()
  const item = { kind: 'approval', id: 'a', title: 'Edit index.html', toolKind: 'edit', state: 'waiting' } as const
  await act(async () => root.render(<ApprovalCard item={item} brain="claude" onAnswer={onAnswer} />))
  const [deny, allow] = [...host.querySelectorAll('button')] as [HTMLButtonElement, HTMLButtonElement]
  await act(async () => { allow.click(); allow.click(); deny.click() })
  expect(onAnswer.mock.calls).toEqual([[true]])
  await act(async () => root.render(<ApprovalCard item={{ ...item, state: 'allowed' }} brain="claude" onAnswer={onAnswer} />))
  expect(host.textContent).toBe('You allowedEdit index.html')
  await act(async () => root.unmount())
})
