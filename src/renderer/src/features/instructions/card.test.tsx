// @vitest-environment jsdom
/**
 * The instructions card (propose_instructions) through the real controller:
 * marked changes, Save instructions writes the file (only the suggested sections
 * change) and the card says Saved; Edit first hands the suggestion to Settings >
 * Instructions, unsaved.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { InstructionsInfo } from '@shared/ipc'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider, useController, type Controller, type HostBridge } from '../../state/controller'
import { INITIAL_STATE } from '../../state/store'
import type { Chat } from '../../types'
import { InstructionsCard } from './Card'
import { takeInstructionsDraft } from './draft'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const FILE = 'You are Tinihero.\n\nAbout me\n- I sell cakes.\n\nSafety\n- Ask first.'
const proposal = { sections: { about: '- I sell cakes and coffee.\n- Austin, TX.' } }
const chat: Chat = {
  id: 'c1', projectId: null, dir: '/w', title: 'Instructions', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: 0, updatedAt: 0,
  timeline: [{ kind: 'instructions', id: 'i1', proposal }]
}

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

async function mount() {
  const saved: string[] = []
  let text = FILE
  const info = (): InstructionsInfo => ({ text, path: '/h/Helm/instructions.md', defaultText: 'Default.' })
  const host: HostBridge = {
    getInstructions: async () => info(),
    saveInstructions: async (t: string) => (saved.push(t), (text = t), info())
  }
  let ctl!: Controller
  function View() {
    ctl = useController()
    const c = ctl.state.chats.c1!
    const item = c.timeline[0] as Extract<Chat['timeline'][number], { kind: 'instructions' }>
    return <InstructionsCard chat={c} item={item} />
  }
  await act(async () => {
    root.render(
      <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={host} initialState={{ ...INITIAL_STATE, chats: { c1: chat }, selectedChatId: 'c1' }}>
        <View />
      </ControllerProvider>
    )
  })
  await act(async () => new Promise((r) => setTimeout(r, 10)))
  return { saved, ctl: () => ctl }
}
const click = (sel: string) => act(async () => (container.querySelector<HTMLElement>(sel)!.click(), await new Promise((r) => setTimeout(r, 10))))

describe('instructions card', () => {
  it('marks the changed lines of each suggested section', async () => {
    await mount()
    const rows = [...container.querySelectorAll('[data-instructions-section="about"] [data-diff]')].map((e) => `${e.getAttribute('data-diff')}:${e.textContent?.replace(/^[+−]/, '')}`)
    expect(rows).toEqual(['del:- I sell cakes.', 'add:- I sell cakes and coffee.', 'add:- Austin, TX.'])
  })

  it('Save instructions writes the file (only About changes) and the card says Saved', async () => {
    const m = await mount()
    await click('[data-instructions-save]')
    expect(m.saved).toEqual(['You are Tinihero.\n\nAbout me\n- I sell cakes and coffee.\n- Austin, TX.\n\nSafety\n- Ask first.'])
    expect(container.querySelector('[data-instructions-card]')!.getAttribute('data-instructions-state')).toBe('saved')
    expect(container.querySelector('[data-open-instructions]')).not.toBeNull()
  })

  it('Edit first opens Settings > Instructions with the suggestion, unsaved', async () => {
    const m = await mount()
    await click('[data-instructions-edit]')
    expect(m.saved).toEqual([])
    expect(m.ctl().state.settingsPage).toBe('instructions')
    expect(takeInstructionsDraft()).toEqual(proposal.sections)
    expect(takeInstructionsDraft()).toBeNull()
  })
})
