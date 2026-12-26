import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { VOICE, type VoiceInit } from '@shared/live-voice'
import { startVoice } from './voice'

let init: () => Promise<VoiceInit>
let data: string
const listen = vi.hoisted(() => vi.fn(() => ({ close: vi.fn() })))
vi.mock('./scribe', () => ({ listen }))
const send = vi.fn()
const destroy = vi.fn()
const release = vi.fn(async () => {})
const load = vi.fn(async () => {})

vi.mock('node:fs/promises', () => ({ readdir: async () => ['Notes.app'] }))
vi.mock('electron', () => ({
  app: { getApplicationNameForProtocol: () => 'Safari' },
  systemPreferences: { getMediaAccessStatus: () => 'granted' },
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      ipc: Object.assign(new EventEmitter(), {
        handleOnce: (_name: string, handler: typeof init) => { init = handler }
      }),
      send, isDestroyed: () => false, setAudioMuted: vi.fn(), setWindowOpenHandler: vi.fn()
    })
    loadFile = load
    isDestroyed = () => false
    destroy = destroy
  },
  session: { fromPartition: () => ({ setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() }) },
  powerMonitor: { on: vi.fn() }
}))

function create(hidden = true) {
  return startVoice({
    data, hidden, voiceId: () => 'chosen-voice', keys: { speechKey: 'secret' },
    available: () => true, idleSeconds: () => 180, service: { prepareVoice: vi.fn() },
    releaseDictation: release, warmPilot: vi.fn(), endLive: vi.fn(), watchEscape: vi.fn(), push: vi.fn()
  } as unknown as Parameters<typeof startVoice>[0])
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  data = mkdtempSync(join(tmpdir(), 'helm-standby-'))
  const fixture = join(data, 'unused')
  writeFileSync(fixture, '')
  vi.stubEnv('HELM_VOICE_FIXTURE', fixture)
  vi.stubEnv('HELM_FAKE_VOICE', '')
  vi.stubEnv('HELM_FAKE_VOICE_DENIED', '')
  vi.stubEnv('HELM_COMPUTER_FAKE_APPS', 'Notes,Weather')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  rmSync(data, { recursive: true, force: true })
})

it('warms just the local audio page and activates it only on an explicit press', async () => {
  const call = create()
  call.warm()
  call.warm()
  const config = await init()
  expect(config).toMatchObject({ active: false })
  expect(listen).not.toHaveBeenCalled()
  expect(JSON.stringify(config)).not.toContain('Notes')
  expect(JSON.stringify(config)).not.toContain('secret')
  expect(release).not.toHaveBeenCalled()
  expect(call.chatId).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
  await call.start({ chatId: 'live', access: 'ask' })
  expect(release).toHaveBeenCalledOnce()
  expect(listen).toHaveBeenCalledWith('secret', ['Notes', 'Weather'], expect.any(Function), expect.any(Function))
  expect(load).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledWith(VOICE.command, { type: 'activate' })
  const closing = call.off()
  await vi.advanceTimersByTimeAsync(1300)
  await closing
  expect(destroy).toHaveBeenCalledOnce()
})

it('expires unused setup and skips it when permission is denied', async () => {
  const call = create()
  vi.stubEnv('HELM_FAKE_VOICE_DENIED', '1')
  call.warm()
  expect(load).not.toHaveBeenCalled()
  vi.stubEnv('HELM_FAKE_VOICE_DENIED', '')
  call.warm()
  await vi.advanceTimersByTimeAsync(16_300)
  expect(send).toHaveBeenCalledWith(VOICE.command, { type: 'close' })
  expect(destroy).toHaveBeenCalledOnce()
  expect(release).not.toHaveBeenCalled()
})

it('does not buy or cache a canned greeting on activation', async () => {
  const request = vi.fn(async (_url: string, _init: RequestInit) => new Response(new Uint8Array([0, 0])))
  vi.stubGlobal('fetch', request)
  const call = create(false)
  call.warm()
  await init()
  expect(request).not.toHaveBeenCalled()
  await call.start({ chatId: 'live', access: 'full' })
  expect(request).not.toHaveBeenCalled()
  const closing = call.off()
  await vi.advanceTimersByTimeAsync(1300)
  await closing
})
