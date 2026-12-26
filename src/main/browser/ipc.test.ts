import type { IpcMain } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { registerBrowserIpc } from './ipc'
import type { BrowserManager } from './manager'
import { BROWSER_IPC } from '../../shared/browser'

describe('the browser panel in a zoomed window', () => {
  it('turns the page\'s own pixels into window points', async () => {
    const calls = new Map<string, (e: unknown, req: unknown) => unknown>()
    const put = (name: string, fn: (e: unknown, req: unknown) => unknown): void => void calls.set(name, fn)
    const manager = { show: vi.fn(), setBounds: vi.fn(), onState: vi.fn(() => () => {}) }
    registerBrowserIpc({ handle: put, on: put, removeHandler: vi.fn(), removeListener: vi.fn() } as unknown as IpcMain, manager as unknown as BrowserManager)
    const from = (zoom: number) => ({ sender: { getZoomFactor: () => zoom } })
    const box = { chatId: 'c1', bounds: { x: 600, y: 44, width: 400, height: 500 } }
    await calls.get(BROWSER_IPC.show)?.(from(1), box)
    expect(manager.show).toHaveBeenLastCalledWith('c1', box.bounds)
    calls.get(BROWSER_IPC.bounds)?.(from(1.2), box)
    expect(manager.setBounds).toHaveBeenLastCalledWith('c1', { x: 720, y: 53, width: 480, height: 600 })
  })
})
