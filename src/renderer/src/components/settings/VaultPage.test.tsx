// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { VaultRequest, VaultView } from '@shared/logins'
import { VaultPage } from './VaultPage'

vi.mock('../../state/controller', () => ({ useController: () => ({ flags: {} }) }))
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
const button = (label: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent === label || b.getAttribute('aria-label') === label)!
const click = async (label: string) => act(async () => button(label).click())
afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('searches, replaces without revealing a password, confirms deletion and offers Trash after import', async () => {
  const view: VaultView = { logins: [{ id: 'a', place: 'atlas.example', kind: 'site', username: 'jo', label: 'Work' }], details: [] }
  const actions: string[] = []
  const mark = crypto.randomUUID()
  let saved = false
  vi.stubGlobal('helm', { vault: async (req: VaultRequest) => {
    actions.push(req.action)
    if (req.action === 'login') saved = req.password === mark
    if (req.action === 'import') return { ...view, imported: { added: 2, existing: 1, skipped: 0 } }
    return view
  } })
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  try {
    await act(async () => root.render(<VaultPage logins />))
    expect(document.body.textContent).toContain('••••••••')
    const search = document.querySelector('input')!
    for (const q of ['no-such-site', 'Work']) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, q)
        search.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(document.body.textContent?.includes('No matching logins')).toBe(q !== 'Work')
    }
    await click('Replace')
    const input = document.querySelector<HTMLInputElement>('input[type=password]')!
    expect(input.value.length).toBe(0)
    input.value = mark
    await click('Save changes')
    expect(saved).toBe(true)
    expect(input.value.length).toBe(0)
    expect(document.body.innerHTML.includes(mark)).toBe(false)
    await click('Delete atlas.example')
    expect(actions.includes('delete')).toBe(false)
    await click('Delete')
    expect(actions.includes('delete')).toBe(true)
    await click('Import CSV')
    expect(document.body.textContent).toContain('2 added, 1 already saved')
    await click('Move file to Trash')
    expect(actions.at(-1)).toBe('trash')
  } finally { act(() => root.unmount()) }
})
