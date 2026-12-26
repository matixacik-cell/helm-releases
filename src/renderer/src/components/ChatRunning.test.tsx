// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { BrainId, EngineEvent } from '@shared/engine'
import { localFakeBackend } from '../lib/backend'
import { ControllerProvider, useController } from '../state/controller'
import { INITIAL_STATE, newChat, reducer, type Action } from '../state/store'
import { ChatRow } from './Sidebar'
import { SidebarSoftContext } from './sidebar/look'
import { CodexTopBar } from './codex/CodexTopBar'
import { PaneHeader } from './split/PaneHeader'
import { TopBar } from './TopBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const thinking = (chatId: string, open: boolean): EngineEvent => ({ type: 'activity', chatId, activity: { kind: 'thinking', open } })
const reply = (chatId: string): EngineEvent => ({ type: 'text-delta', chatId, messageId: 'reply', text: 'Checking the file' })

// The UI consumes these mapped events. Codex and ACP do not surface reasoning blocks.
const engines: { name: string; brain: BrainId; events: (chatId: string) => EngineEvent[] }[] = [
  { name: 'Claude Code', brain: 'claude', events: (id) => [thinking(id, true), thinking(id, false), reply(id)] },
  { name: 'Pi', brain: 'deepseek', events: (id) => [{ type: 'activity', chatId: id, activity: { kind: 'request' } }, thinking(id, true), thinking(id, false), reply(id)] },
  { name: 'Codex', brain: 'cli', events: (id) => [reply(id)] },
  { name: 'ACP', brain: 'cli', events: (id) => [reply(id)] }
]

describe('Code chat running marks', () => {
  it.each(engines)('shows the running matrix only in stable sidebar slots throughout a $name turn', async ({ brain, events }) => {
    const chat = newChat(null, { ...INITIAL_STATE.draft, brain }, 'Check the file')
    const initialState = reducer(INITIAL_STATE, { type: 'chat/create', chat })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    let update: (action: Action) => void = () => {}

    function Probe() {
      const { state, dispatch } = useController()
      update = dispatch
      const current = state.chats[chat.id]!
      return (
        <>
          <ChatRow chat={current} />
          <SidebarSoftContext.Provider value={true}><ChatRow chat={current} /></SidebarSoftContext.Provider>
          <CodexTopBar />
          <TopBar />
          <PaneHeader paneId="p1" chat={current} focused width={600} topLeft topRight />
          <PaneHeader paneId="p2" chat={current} focused={false} width={600} topLeft={false} topRight />
        </>
      )
    }

    const glyphs = () => [...host.querySelectorAll('[data-running-glyph]')]
    const slots = () => [...host.querySelectorAll('[data-chat-status-slot]')]
    const expectSidebarMarks = () => {
      expect(glyphs()).toHaveLength(2)
      expect(glyphs().map((mark) => mark.closest('[data-chat-status-slot]'))).toEqual(slots())
      expect(host.querySelector('header [data-running-glyph]')).toBeNull()
    }
    try {
      await act(async () => root.render(<ControllerProvider backend={localFakeBackend()} host={{}} initialState={initialState}><Probe /></ControllerProvider>))
      expect(glyphs()).toHaveLength(0)
      const idleSlots = slots()
      expect(idleSlots).toHaveLength(2)
      await act(async () => update({ type: 'chat/user-message', id: chat.id, text: 'Go' }))
      expectSidebarMarks()
      const marks = glyphs()
      for (const mark of marks) {
        expect(mark.querySelectorAll('i')).toHaveLength(9)
        expect(mark.closest('[class*="group-hover:invisible"], [class*="group-has-[:focus-visible]:invisible"]')).toBeNull()
      }
      slots().forEach((slot, index) => expect(slot).toBe(idleSlots[index]))
      for (const event of events(chat.id)) {
        await act(async () => update({ type: 'chat/engine-event', event }))
        glyphs().forEach((mark, index) => expect(mark).toBe(marks[index]))
        expectSidebarMarks()
      }
      await act(async () => update({ type: 'chat/engine-event', event: { type: 'approval-request', chatId: chat.id, requestId: 'approve', kind: 'bash', title: 'Run a command' } }))
      expect(glyphs()).toHaveLength(0)
      expect(host.querySelector('[data-pane-needs-you]')).not.toBeNull()
      await act(async () => update({ type: 'chat/engine-event', event: { type: 'approval-done', chatId: chat.id, requestId: 'approve', allowed: true } }))
      expectSidebarMarks()
      await act(async () => update({ type: 'chat/engine-event', event: { type: 'turn-done', chatId: chat.id, reason: 'complete' } }))
      expect(glyphs()).toHaveLength(0)
      slots().forEach((slot, index) => expect(slot).toBe(idleSlots[index]))
    } finally {
      act(() => root.unmount())
      host.remove()
      canvas.mockRestore()
    }
  })
})
