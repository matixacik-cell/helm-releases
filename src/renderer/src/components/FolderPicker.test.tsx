// @vitest-environment jsdom
/** The folder button under the message box, driven the way the user does: click, type, arrows, Enter, Escape. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ComposerFooter } from './Composer'
import { ControllerProvider, useController } from '../state/controller'
import { INITIAL_STATE, type AppState } from '../state/store'
import { localFakeBackend } from '../lib/backend'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PROJECTS = [
  { id: 'a', name: 'ZZ-TEST tower', path: '/tmp/zz/Games/tower', color: '#ff2c60' },
  { id: 'b', name: 'ZZ-TEST bakery', path: '/tmp/zz/Sites/bakery', color: '#4c8df6' }
] as AppState['projects']

let host: HTMLDivElement
let root: Root
let ctl: ReturnType<typeof useController>
const openIn = vi.fn(async () => undefined)
const picker = vi.fn(async (): Promise<string | null> => null)
const projectIcon = vi.fn(async (): Promise<unknown> => null)
function Footer({ inChat }: { inChat: boolean }) {
  ctl = useController()
  return <ComposerFooter chat={inChat ? ctl.state.chats.c0! : null} />
}
async function mount(inChat = false) {
  const chat = { id: 'c0', title: 'ZZ-TEST chat', createdAt: 1, updatedAt: 1, projectId: 'a', dir: '/tmp/zz/Games/tower', brain: 'claude', access: 'full', timeline: [], running: false, needsYou: false }
  const state = { ...INITIAL_STATE, projects: PROJECTS, activeProjectId: null, ...(inChat ? { chats: { c0: chat }, selectedChatId: 'c0' } : {}) } as unknown as AppState
  await act(async () => {
    root.render(<ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{ openIn, openProjectFolder: picker, projectIcon } as never} initialState={state}><Footer inChat={inChat} /></ControllerProvider>)
  })
}
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  openIn.mockClear()
  picker.mockReset().mockResolvedValue(null)
  projectIcon.mockReset().mockResolvedValue(null)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
})

const button = () => document.querySelector<HTMLButtonElement>('[data-folder-button]')!
const search = () => document.querySelector<HTMLInputElement>('.folder-search')!
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-folder-row]')]
const labels = () => rows().map((r) => r.textContent)
const lit = () => rows().filter((r) => r.hasAttribute('data-active')).map((r) => r.textContent)
const open = () => act(async () => button().click())
const press = (key: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
const type = (text: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), text)
  search().dispatchEvent(new Event('input', { bubbles: true }))
})

describe('the folder picker', () => {
  it('opens with the cursor in the search box, no folder first and checked, names only with the path as a tip', async () => {
    await mount()
    await open()
    expect(document.activeElement).toBe(search())
    expect(labels()).toEqual(['No folder', 'ZZ-TEST tower', 'ZZ-TEST bakery', 'Choose a folder…'])
    expect(rows().map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', null])
    expect(rows()[1]!.title).toBe('/tmp/zz/Games/tower')
    expect(lit()).toEqual([])
  })

  it('arrows light a row and Enter picks it; the cursor never leaves the search box', async () => {
    await mount()
    await open()
    await press('ArrowDown')
    await press('ArrowDown')
    await press('ArrowDown')
    expect(lit()).toEqual(['ZZ-TEST bakery'])
    await press('ArrowUp')
    expect(lit()).toEqual(['ZZ-TEST tower'])
    expect(document.activeElement).toBe(search())
    expect(document.getElementById(search().getAttribute('aria-activedescendant')!)?.textContent).toBe('ZZ-TEST tower')
    await press('Enter')
    expect(ctl.state.activeProjectId).toBe('a')
    expect(button().getAttribute('aria-label')).toBe('Folder: ZZ-TEST tower')
    expect(button().getAttribute('aria-expanded')).toBe('false')
  })

  it('typing filters by path too, lights the first match, and says when nothing is found', async () => {
    await mount()
    await open()
    await type('sites')
    expect(labels()).toEqual(['ZZ-TEST bakery', 'Choose a folder…'])
    expect(lit()).toEqual(['ZZ-TEST bakery'])
    await type('nowhere')
    expect(labels()).toEqual(['Choose a folder…'])
    expect(document.querySelector('.folder-empty')?.textContent).toBe('No matching folders.')
    await press('Enter')
    expect(button().getAttribute('aria-expanded')).toBe('true')
    await type('sites')
    await press('Enter')
    expect(ctl.state.activeProjectId).toBe('b')
  })

  it('Escape closes it, changes nothing and gives the button the focus back', async () => {
    await mount()
    await open()
    await press('ArrowDown')
    await press('Escape')
    expect(button().getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(button())
    expect(ctl.state.activeProjectId).toBe(null)
  })

  it('the cloud says Coming soon, and this computer brings the folders back', async () => {
    await mount()
    await open()
    await act(async () => document.querySelector<HTMLElement>('[data-folder-place="cloud"]')!.click())
    expect(document.querySelector('[data-folder-picker] [role="status"]')?.textContent).toBe('Cloud sessionsComing soon.')
    expect(rows()).toHaveLength(0)
    await act(async () => document.querySelector<HTMLElement>('[data-folder-place="local"]')!.click())
    expect(rows()).toHaveLength(4)
  })

  it('Choose a folder opens the system window at once, and the new chat is in what he picks', async () => {
    await mount()
    picker.mockResolvedValue('/tmp/zz/Sites/ZZ-TEST shop')
    projectIcon.mockResolvedValue({ kind: 'emoji', emoji: '🛒' })
    await open()
    await act(async () => rows().at(-1)!.click())
    expect(picker).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[role="dialog"][aria-modal="true"]')).toBeNull()
    expect(button().getAttribute('aria-expanded')).toBe('false')
    expect(button().getAttribute('aria-label')).toBe('Folder: ZZ-TEST shop')
    expect(ctl.state.selectedChatId).toBeNull()
    // The icon the project brings itself.
    expect(ctl.state.projects.at(-1)).toMatchObject({ name: 'ZZ-TEST shop', path: '/tmp/zz/Sites/ZZ-TEST shop', icon: { kind: 'emoji', emoji: '🛒' } })
  })

  it('Cancel in the system window changes nothing', async () => {
    await mount()
    const before = ctl.state
    await open()
    await act(async () => rows().at(-1)!.click())
    expect(picker).toHaveBeenCalledTimes(1)
    expect(ctl.state.projects).toBe(before.projects)
    expect(ctl.state.activeProjectId).toBe(null)
  })

  it('a folder already in the list is selected, never added twice', async () => {
    await mount()
    picker.mockResolvedValue('/tmp/zz/Sites/bakery/')
    await open()
    await act(async () => rows().at(-1)!.click())
    expect(ctl.state.projects).toHaveLength(2)
    expect(ctl.state.activeProjectId).toBe('b')
  })

  it('two presses open one window, and one that cannot open says so', async () => {
    await mount()
    let answer = (_: string | null) => {}
    picker.mockImplementationOnce(() => new Promise((r) => (answer = r)))
    await act(async () => { void ctl.chooseFolder(); void ctl.chooseFolder() })
    expect(picker).toHaveBeenCalledTimes(1)
    await act(async () => answer(null))
    picker.mockRejectedValueOnce(new Error('no'))
    await act(async () => ctl.chooseFolder())
    expect(ctl.toast).toMatch(/could not open the folder window/)
  })

  it('only adds it to the list where a page asked for it', async () => {
    await mount()
    picker.mockResolvedValue('/tmp/zz/Sites/ZZ-TEST shop')
    await act(async () => ctl.setUi({ page: 'together' }))
    await act(async () => ctl.chooseFolder({ stay: true }))
    expect(ctl.state.projects).toHaveLength(3)
    expect(ctl.ui.page).toBe('together')
  })

  it('inside a chat it shows the folder or starts a new task, and cannot change this one', async () => {
    await mount(true)
    await open()
    const items = [...document.querySelectorAll<HTMLElement>('.folder-menu [role="menuitem"]')]
    expect(items.map((i) => i.textContent)).toEqual([expect.stringMatching(/^Show in /), 'New task in another folder…'])
    expect(search()).toBeNull()
    await act(async () => items[0]!.click())
    expect(openIn).toHaveBeenCalledWith('/tmp/zz/Games/tower', 'finder')
  })

  it('inside a chat, another folder is picked the same way: a new chat there, this one stays where it is', async () => {
    await mount(true)
    const another = () => act(async () => [...document.querySelectorAll<HTMLElement>('.folder-menu [role="menuitem"]')][1]!.click())
    await open()
    await another()
    expect(ctl.state.selectedChatId).toBe('c0')
    picker.mockResolvedValue('/tmp/zz/Sites/bakery')
    await open()
    await another()
    expect(ctl.state.selectedChatId).toBeNull()
    expect(ctl.state.activeProjectId).toBe('b')
    expect(ctl.state.chats.c0).toMatchObject({ projectId: 'a', dir: '/tmp/zz/Games/tower' })
  })
})
