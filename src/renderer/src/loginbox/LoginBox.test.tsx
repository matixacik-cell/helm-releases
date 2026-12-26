// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { LoginBoxApi, LoginBoxView } from '@shared/logins'
import { LoginBox } from './LoginBox'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
afterEach(() => document.body.replaceChildren())

async function open(view: Partial<LoginBoxView>, reply: { error?: string } = {}) {
  const sent: string[][] = []
  const api = { current: vi.fn(), close: vi.fn(), size: vi.fn(), save: async (...args: string[]) => { sent.push(args); return reply } } as unknown as LoginBoxApi
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<LoginBox api={api} view={{ kind: 'site', place: 'atlas.example', name: 'atlas.example', username: '', theme: 'dark', look: {}, vars: {}, ...view }} />))
  const [user, password] = Array.from(document.querySelectorAll('input'))
  return { api, sent, user: user!, password: password!, submit: () => act(async () => document.querySelector('form')!.requestSubmit()) }
}

it('has the site fixed, the account filled in and the password masked, and goes to the password', async () => {
  const box = await open({ username: 'jo@school.example' })
  expect(document.querySelector('[data-login-place]')?.textContent).toBe('atlas.example')
  expect(box.user.value).toBe('jo@school.example')
  expect([box.password.type, box.password.value]).toEqual(['password', ''])
  expect(document.activeElement).toBe(box.password)
})

it('hands the password over once and keeps nothing of it', async () => {
  const mark = crypto.randomUUID()
  const box = await open({ username: 'jo' }, { error: 'Tinihero can’t save it.' })
  box.password.value = mark
  await box.submit()
  expect(box.sent.length === 1 && box.sent[0]![0] === 'jo' && box.sent[0]![1] === mark).toBe(true)
  expect(box.password.value).toBe('')
  expect(document.body.innerHTML.includes(mark)).toBe(false)
  expect(document.querySelector('[role=alert]')?.textContent).toBe('Tinihero can’t save it.')
})

it('does not send an empty form, closes on Escape and warns about a look-alike', async () => {
  const box = await open({ resembles: 'atlas.com' })
  await box.submit()
  expect(box.sent).toEqual([])
  expect(document.body.textContent).toContain('This isn’t atlas.com.')
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  expect(box.api.close).toHaveBeenCalledOnce()
})
