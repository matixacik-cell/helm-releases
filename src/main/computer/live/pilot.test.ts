import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from '../helper'
import { ComputerService } from '../service'
import { Conversation } from './conversation'

it('uses fresh frames for a stuck Chrome, reports once and only restarts on a valid click', async ({ onTestFinished }) => {
  const chatId = 'pilot'
  const scratch = mkdtempSync(join(tmpdir(), 'helm-pilot-'))
  const images: string[] = []
  const events: EngineEvent[] = []
  const mac = new FakeComputer({ live: true })
  const service = new ComputerService({
    helper: new InProcessHelper(mac), enabled: () => true, unavailable: () => null,
    shotsDir: scratch, self: { pid: 9999, bundleIds: [] }, emit: e => events.push(e)
  })
  const voice = new Conversation(service, chatId, 'full', {
    emit: e => events.push(e), say: () => 1, quiet() {}, activity() {}
  }, { names: ['Google Chrome'], browser: 'Google Chrome' }, {
    working: () => false, cancel() {}, models: () => [{
      id: 'flash', images: true, async *stream(_input, _signal, frame) {
        if (!frame) yield 'latest @JoeBartolozzi\nsay Checking the channel.\nmore'
        else {
          images.push(frame.jpeg)
          yield frame.jpeg === 'channel' ? 'c 250,500\nmore' : 'say The video is playing.'
        }
      }
    }]
  })
  onTestFinished(() => { voice.dispose(); service.stopAll(); rmSync(scratch, { recursive: true, force: true }) })
  const chrome = mac.apps.find(a => a.name === 'Google Chrome')!
  const window = chrome.pid * 10
  mac.windowFrames.set(window, [100, 100, 800, 600])
  let watch: unknown
  let start = '1234'
  const restarts: unknown[] = []
  const calls: string[] = []
  const publish = (jpeg: string) => {
    const time = performance.now()
    mac.onEvent({ event: 'frame', app: chrome, watch, window, captured_ms: time, time_ms: time,
      width: 800, height: 600, frame: mac.windowFrames.get(window), jpeg })
  }
  const original = mac.handle.bind(mac)
  mac.handle = async (req, gen) => {
    // A look at the window in front, Finder, is none of Chrome's business.
    if (req.cmd !== 'tree' || req.app !== String(mac.apps.find(a => a.name === 'Finder')!.pid)) calls.push(String(req.cmd))
    if (req.cmd === 'restartChrome') {
      restarts.push(req)
      return { ok: true, result: { reopened: true } }
    }
    if (req.cmd === 'watch' && req.frames) { watch = req.watch; publish('previous tab') }
    const a = (req.actions as { do: string; keys?: string; x?: number; y?: number }[] | undefined)?.[0]
    if (a?.keys === 'return') publish('channel')
    if (a?.do === 'click' && a.x === 300 && a.y === 400) publish('watch')
    const reply = await original(req, gen)
    const result = reply.result as { name?: string; capabilities: object }
    if (req.cmd === 'perms') result.capabilities = { ...result.capabilities, frames: true }
    if (req.cmd === 'app' && result?.name === chrome.name)
      Object.assign(result, { chromium: true, refused: true, chromeStuck: start })
    return reply
  }
  const text = "Open Joe Bartolozzi's latest video"
  voice.receive({ type: 'words', text, role: 'user', final: true })
  await vi.waitFor(() => expect(voice.busy).toBe(false), { timeout: 2500 })
  expect(images).toEqual(['channel', 'watch'])
  expect(mac.log.filter(e => e.do === 'click')).toHaveLength(1)
  expect(mac.log.some(e => e.keys === 'cmd+q')).toBe(false)
  expect(calls).not.toContain('shot')
  expect(calls).not.toContain('tree')
  const notes = () => events.filter(e => e.type === 'computer-note')
  expect(notes()).toHaveLength(1)
  const token = notes()[0]!.restartChrome!
  expect(token).toBeTruthy()
  expect(await service.restartChrome('unissued')).toBe(false)
  expect(restarts).toEqual([])
  expect(await service.restartChrome(token)).toBe(true)
  expect(await service.restartChrome(token)).toBe(false)
  expect(restarts).toMatchObject([{ pid: chrome.pid, start }])
  start = '5678'
  await service.run(chatId, 'pi', { action: 'tree', app: chrome.name })
  expect(notes()).toHaveLength(2)
})
