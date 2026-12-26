// @vitest-environment jsdom
/** The Add workspace sheet through the real controller: it comes first, and only a folder can be added. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PathKind } from '@shared/ipc'
import { localFakeBackend } from '../lib/backend'
import { DROP_FILE_MESSAGE } from '../lib/add-workspace'
import { ControllerProvider, useController, type Controller, type HostBridge } from '../state/controller'
import { INITIAL_STATE } from '../state/store'
import { AddWorkspaceSheet } from './AddWorkspaceSheet'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const disk: Record<string, PathKind> = { '/new/bakery': 'folder', '/x/site': 'folder', '/new/a.txt': 'file' }
const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)))
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)
const addButton = () => $<HTMLButtonElement>('[data-add-workspace-confirm]')

async function mount(picker: string | null = '/new/bakery') {
  const openProjectFolder = vi.fn(async () => picker)
  const host: HostBridge = { openProjectFolder, pathKind: async (p) => disk[p] ?? 'missing', pathForFile: (f) => f.name }
  let ctl!: Controller
  function Grab() {
    ctl = useController()
    return null
  }
  const initialState = { ...INITIAL_STATE, projects: [{ id: 'p1', name: 'My Site', path: '/x/site', color: '#fff' }] }
  await act(async () => {
    root.render(
      <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={host} initialState={initialState}>
        <Grab />
        <AddWorkspaceSheet />
      </ControllerProvider>
    )
  })
  await act(async () => get().openAddWorkspace())
  function get() {
    return ctl
  }
  return { get, openProjectFolder }
}

function fire(type: string, target: Element, names: string[]) {
  const e = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files: names.map((name) => ({ name })), dropEffect: 'none' } })
  return act(async () => void target.dispatchEvent(e))
}
const drop = async (name: string) => {
  await fire('drop', $('[data-add-workspace]')!, [name])
  await settle()
}
const click = (el: Element) => act(async () => (el as HTMLElement).click())
const key = (k: string) => act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))

describe('Add workspace sheet', () => {
  it('opens first: no native picker, nothing added, Add disabled', async () => {
    const m = await mount()
    expect($('[data-add-workspace-zone="empty"]')).toBeTruthy()
    expect(m.openProjectFolder).not.toHaveBeenCalled()
    expect(addButton()!.disabled).toBe(true)
    await key('Enter')
    expect(m.get().state.projects).toHaveLength(1)
  })

  it('Select folder uses the picker, collapses the zone and prefills the name', async () => {
    const m = await mount()
    await click($('[data-add-workspace-select]')!)
    await settle()
    expect(m.openProjectFolder).toHaveBeenCalledTimes(1)
    expect($('[data-add-workspace-zone="chosen"]')).toBeTruthy()
    expect($('[data-add-workspace-path]')!.textContent).toBe('/new/bakery')
    expect($<HTMLInputElement>('[aria-label="Workspace name"]')!.value).toBe('bakery')
    expect(addButton()!.disabled).toBe(false)
    await key('Enter')
    const added = m.get().state.projects.find((p) => p.path === '/new/bakery')
    expect(added?.name).toBe('bakery')
    expect(m.get().state.activeProjectId).toBe(added?.id)
    expect($('[data-add-workspace]')).toBeNull()
  })

  it('a cancelled picker changes nothing', async () => {
    const m = await mount(null)
    await click($('[data-add-workspace-select]')!)
    await settle()
    expect($('[data-add-workspace-zone="empty"]')).toBeTruthy()
    expect(m.get().state.projects).toHaveLength(1)
  })

  it('a dropped folder is taken; a dropped file gets the plain message', async () => {
    await mount()
    await drop('/new/a.txt')
    expect($('[data-add-workspace-message]')!.textContent).toBe(DROP_FILE_MESSAGE)
    expect(addButton()!.disabled).toBe(true)
    await drop('/new/bakery')
    expect($('[data-add-workspace-message]')!.textContent).toBe('')
    expect($('[data-add-workspace-path]')!.textContent).toBe('/new/bakery')
  })

  it('highlights while a drag is over it, including over children', async () => {
    await mount()
    const sheet = $('[data-add-workspace]')!
    const zone = () => $('[data-add-workspace-zone]')!
    await fire('dragenter', sheet, ['x'])
    await fire('dragenter', zone(), ['x'])
    await fire('dragleave', sheet, ['x'])
    expect(zone().hasAttribute('data-over')).toBe(true)
    await fire('dragleave', zone(), ['x'])
    expect(zone().hasAttribute('data-over')).toBe(false)
  })

  it('a folder that is already a workspace offers Open it, never a duplicate', async () => {
    const m = await mount()
    await drop('/x/site')
    expect($('[data-add-workspace-message]')!.textContent).toContain('My Site')
    expect(addButton()).toBeNull()
    await click($('[data-add-workspace-open]')!)
    expect(m.get().state.projects).toHaveLength(1)
    expect(m.get().state.activeProjectId).toBe('p1')
    expect($('[data-add-workspace]')).toBeNull()
  })

  it('keeps a name the user typed when the folder arrives later; Esc cancels without adding', async () => {
    const m = await mount()
    const input = $<HTMLInputElement>('[aria-label="Workspace name"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Harbor')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await drop('/new/bakery')
    expect(input.value).toBe('Harbor')
    await key('Escape')
    expect($('[data-add-workspace]')).toBeNull()
    expect(m.get().state.projects).toHaveLength(1)
  })
})
