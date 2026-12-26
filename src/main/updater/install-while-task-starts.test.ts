import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { App, IpcMain } from 'electron'
import { expect, it, vi } from 'vitest'
import type { MacUpdaterOptions } from './mac'
import { startUpdater } from './index'

const verify = vi.hoisted(() => vi.fn<() => Promise<boolean>>())
vi.mock('./mac', async (importOriginal) => {
  const mac = await importOriginal<typeof import('./mac')>()
  return {
    ...mac,
    MacUpdater: class {
      constructor(private readonly options: MacUpdaterOptions) {}
      async check() {
        this.options.setState({ state: 'ready', version: '2.0.0' })
      }
      verifyForInstall = verify
      stop() {}
    }
  }
})

it.skipIf(process.platform !== 'darwin')('waits when work starts while a restart is verifying the update', async () => {
  vi.useFakeTimers()
  const dir = mkdtempSync(join(tmpdir(), 'helm-update-install-'))
  const quit = vi.fn()
  const app = {
    isPackaged: false,
    getPath: (key: string) => key === 'exe' ? join(dir, 'Helm.app', 'Contents', 'MacOS', 'Helm') : dir,
    getVersion: () => '1.0.0',
    quit
  } as unknown as App
  let busy = false
  const api = startUpdater({
    app,
    ipcMain: { handle: vi.fn() } as unknown as IpcMain,
    broadcast: vi.fn(),
    hidden: false,
    shots: false,
    isBusy: () => busy,
    openExternal: vi.fn(),
    revealFile: vi.fn(),
    env: { HELM_UPDATE_URL: 'http://127.0.0.1:1', HELM_UPDATE_DELAY_MS: '60000' }
  })
  try {
    let verified!: (ok: boolean) => void
    verify.mockImplementationOnce(() => new Promise((resolve) => (verified = resolve))).mockResolvedValue(true)
    await api.checkNow()
    const queued = api.install()
    busy = true
    verified(true)
    await queued
    expect(quit).not.toHaveBeenCalled()
    expect(api.state()).toMatchObject({ state: 'ready', waiting: true })

    busy = false
    await vi.advanceTimersByTimeAsync(2000)
    expect(quit).toHaveBeenCalledTimes(1)
  } finally {
    api.stop()
    verify.mockReset()
    rmSync(dir, { recursive: true, force: true })
    vi.useRealTimers()
  }
})
