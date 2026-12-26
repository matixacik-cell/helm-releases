// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextMeter } from './ContextPopover'
import type { Chat } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function chat(p: Partial<Chat> = {}): Chat {
  return { id: 'c1', projectId: null, title: 't', brain: 'claude', access: 'full', timeline: [{ kind: 'user', id: 'u', text: 'hi' }], running: false, needsYou: false, sessionId: 's1', createdAt: 0, updatedAt: 0, ...p }
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
})

const pop = () => document.querySelector<HTMLElement>('[data-context-popover]')
const compressBtn = () => document.querySelector<HTMLButtonElement>('[data-compress]')!

describe('context meter popover', () => {
  it('updates the closed meter without reading the chat history', () => {
    let itemReads = 0
    const timeline = new Proxy(
      Array.from({ length: 1550 }, (_, i) => ({ kind: 'user' as const, id: `u${i}`, text: 'Check the fixture.' })),
      {
        get: (items, key, receiver) => {
          if (typeof key === 'string' && /^\d+$/.test(key)) itemReads++
          return Reflect.get(items, key, receiver)
        }
      }
    )
    const onCompress = vi.fn()
    for (const usedTokens of [20_000, 30_000]) {
      act(() => root.render(<ContextMeter chat={chat({ timeline, usage: { usedTokens, limitTokens: 200_000 } })} onCompress={onCompress} />))
    }
    expect(document.querySelector('[data-meter-label]')?.textContent).toBe('15%')
    expect(itemReads).toBe(0)
    act(() => host.querySelector<HTMLButtonElement>('[data-context-meter]')!.click())
    expect(itemReads).toBeGreaterThan(0)
    expect(pop()?.textContent).toContain('Context window')
  })

  it('opens on click with the rows, Compress runs /compact', () => {
    const onCompress = vi.fn()
    act(() => root.render(<ContextMeter chat={chat({ usage: { usedTokens: 30_000, limitTokens: 200_000, fixed: 11_000, fixedBrain: 'claude' } })} onCompress={onCompress} />))
    expect(pop()).toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('[data-context-meter]')!.click())
    expect(pop()?.getAttribute('data-state')).toBe('open')
    expect(pop()?.textContent).toContain('Context window')
    expect([...document.querySelectorAll('[data-row]')].map((r) => r.getAttribute('data-row'))).toEqual(['instructions', 'tools', 'skills', 'messages'])
    expect(compressBtn().disabled).toBe(false)
    act(() => compressBtn().click())
    expect(onCompress).toHaveBeenCalledTimes(1)
  })

  it('the card steps aside on Compress; while it runs the meter says so', () => {
    const onCompress = vi.fn()
    const c = chat({ usage: { usedTokens: 30_000, limitTokens: 200_000, fixed: 11_000, fixedBrain: 'claude' } })
    act(() => root.render(<ContextMeter chat={c} onCompress={onCompress} />))
    act(() => document.querySelector<HTMLElement>('[data-context-meter]')!.click())
    act(() => compressBtn().click())
    expect(onCompress).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-context-popover]')?.getAttribute('data-state')).toBe('closed')
    act(() => root.render(<ContextMeter chat={{ ...c, running: true, compacting: true }} onCompress={onCompress} />))
    expect(document.querySelector('[data-meter-label]')?.textContent).toBe('Compacting…')
    expect(document.querySelector('[data-meter-label] .activity-sweep')).not.toBeNull()
    expect(document.querySelector('[data-context-meter] .meter-rest')).toBeNull()
  })

  it('Compress is off with a reason when there is nothing to compress, and while the AI works', () => {
    const onCompress = vi.fn()
    act(() => root.render(<ContextMeter chat={chat({ sessionId: undefined })} onCompress={onCompress} />))
    act(() => host.querySelector<HTMLButtonElement>('[data-context-meter]')!.click())
    expect(compressBtn().disabled).toBe(true)
    expect(document.querySelector('[data-compress-note]')?.textContent).toMatch(/Nothing to compress yet/)
    act(() => root.render(<ContextMeter chat={chat({ running: true, usage: { usedTokens: 30_000, limitTokens: 200_000 } })} onCompress={onCompress} />))
    expect(document.querySelector('[data-compress-note]')?.textContent).toMatch(/Wait for the AI/)
    act(() => compressBtn().click())
    expect(onCompress).not.toHaveBeenCalled()
  })

  it('Escape closes it', () => {
    act(() => root.render(<ContextMeter chat={null} onCompress={() => undefined} />))
    act(() => host.querySelector<HTMLButtonElement>('[data-context-meter]')!.click())
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(pop()?.getAttribute('data-state')).toBe('closed')
  })
})
