import { expect, it, vi } from 'vitest'
import type { ComputerHelper } from '../helper'
import { shotToScreen } from '../shot-map'
import { AppWatch } from './helper'
import { frameAction, sameApprovedFrame, wantsFrame, type LiveFrame } from './frames'
import { playCanvas } from './frame-desktop'

const frame: LiveFrame = { frame: [1600, 140, 640, 360], width: 1280, height: 720,
  window: 10, pid: 1, watch: 'token', at: 0, captured: 0, label: 'Canvas', jpeg: 'red' }
const fixture = { frame, green: 'green', x: 320, y: 540, radius: 10 }

it('reuses an approval only for the same window and pixels after restarting its watch', () => {
  const resumed = { ...frame, watch: 'new token', captured: 50 }
  expect(sameApprovedFrame(frame, resumed)).toBe(true)
  expect(sameApprovedFrame(frame, { ...resumed, pid: 2 })).toBe(false)
  expect(sameApprovedFrame(frame, { ...resumed, window: 11 })).toBe(false)
  expect(sameApprovedFrame(frame, { ...resumed, frame: [1601, 140, 640, 360] })).toBe(false)
  expect(sameApprovedFrame(frame, { ...resumed, jpeg: 'blue' })).toBe(false)
  expect(sameApprovedFrame(frame, undefined)).toBe(false)
})

it('clicks a painted target and verifies its new color from the next frame, without a shot', async () => {
  const images: string[] = []
  const r = await playCanvas({
    modelId: 'test-vision',
    async *stream(_prompt, _signal, _view, image) {
      images.push(image.jpeg)
      yield image.jpeg === 'red' ? 'c 250,750\ndone premature' : 'done The circle is green.'
    }
  }, fixture)
  expect(r.result, JSON.stringify(r)).toMatchObject({ isError: false, text: expect.stringContaining('green') })
  expect(r.actions).toMatchObject([{ do: 'click', x: 1760, y: 410 }])
  expect(images).toEqual(['red', 'green'])
  expect(r.calls).not.toContain('shot')
  expect(r.textCalls).toBe(0)
  expect(r.traces.filter(t => t[3] === 'frame_age_ms')).toHaveLength(2)
  expect(r.traces.filter(t => t[3] === 'see_to_click_ms')).toHaveLength(1)
})

it('routes by readable characters, excluding captions, geometry and IDs', () => {
  const tree = (n: number) => 'Editor\ne1 window "' + 'x'.repeat(90) + '"\ne2 canvas 1000x800\ne3 text "' + 'a'.repeat(n) + '"'
  expect(wantsFrame('Click save', tree(47))).toBe(true)
  expect(wantsFrame('Click save', tree(48))).toBe(false)
  expect(wantsFrame('Click save', 'e1 button "Save"\ne2 textfield "Search" = "' + 'a'.repeat(40) + '"')).toBe(false)
  for (const goal of ['Draw a tree', 'What’s this?', 'Look at the toolbar', 'find that image', 'pause the video', 'play a game'])
    expect(wantsFrame(goal, tree(500))).toBe(true)
})

it('maps normalized points to a moved Retina window on a left-hand display and refuses out-of-range points', () => {
  const a = frameAction({ do: 'click', x: 250, y: 750 }, frame)!
  expect(shotToScreen(frame, a.x!, a.y!, [-980, -120, 640, 360])).toEqual({ x: -820, y: 150 })
  expect(frameAction({ do: 'click', x: -1, y: 0 }, frame)).toBeUndefined()
  expect(frameAction({ do: 'click', x: 1000, y: 0 }, frame)).toBeUndefined()
  expect(frameAction({ do: 'drag', from: 'e1', to: [500, 500] }, frame)).toMatchObject({ from: 'e1', to: [640, 360] })
})

function subscription() {
  const calls: Record<string, unknown>[] = []
  const controller = new AbortController()
  const helper = {
    capabilities: { watch: true, frames: true },
    async call(_cmd: string, args: Record<string, unknown>) { calls.push(args); return { frames: args.frames } }
  } as ComputerHelper
  const watch = new AppWatch(helper, { signal: controller.signal, observed() {} })
  const app = { name: 'Canvas', bundleId: 'test.canvas', pid: 44 }
  watch.select(app, true)
  const publish = (time: number, patch = {}) => watch.receive({
    event: 'frame', watch: calls.at(-1)!.watch, app, window: 10, time_ms: time, captured_ms: time,
    frame: frame.frame, width: 1280, height: 720, jpeg: String(time), ...patch
  })
  return { watch, publish, calls, app, controller }
}

it('keeps only the latest valid frame of this watch and drops it on close, reset or switch', async () => {
  const { watch, publish, calls, app } = subscription()
  const first = watch.latest(app.name)
  publish(1)
  expect((await first)?.jpeg).toBe('1')
  publish(3)
  publish(2)
  publish(4, { width: 0 })
  publish(5, { app: { pid: 22 } })
  expect((await watch.latest(app.name))?.jpeg).toBe('3')
  const original = calls[0]!.watch
  watch.select({ ...app, pid: 22 }, true)
  watch.select(app, true)
  publish(6)
  publish(7, { watch: original })
  const before = (await watch.latest(app.name))!
  expect(before.jpeg).toBe('6')
  watch.receive({ event: 'frame_reset', watch: calls.at(-1)!.watch })
  expect(watch.current(before)).toBe(false)
  const waiting = watch.latest(app.name)
  watch.close()
  expect(await waiting).toBeUndefined()
  publish(8)
  expect(await watch.latest(app.name)).toBeUndefined()
  expect(calls.at(-1)).toEqual({ on: false })
})

it('wakes on a new sample after dispatch and releases pending reads on abort', async () => {
  const { watch, publish, app, controller } = subscription()
  publish(1)
  const next = watch.latest(app.name, performance.now() + 1)
  await new Promise(resolve => setTimeout(resolve, 5))
  publish(2)
  expect((await next)?.jpeg).toBe('2')
  const pending = watch.latest(app.name, performance.now() + 1)
  controller.abort()
  expect(await pending).toBeUndefined()
  watch.close()
})

it('uses text only without recording permission without asking for a shot', async () => {
  const r = await playCanvas({ modelId: 'vision', async *stream() { yield 'c 250,750' } }, fixture, 'Click the dot', false)
  expect(r.textCalls).toBe(2)
  expect(r.actions).toEqual([])
  expect(r.calls).not.toContain('shot')
})

it('can answer a visual question without dispatching a click', async () => {
  const r = await playCanvas({ modelId: 'vision', async *stream() { yield 'done A red circle.' } }, fixture, "What's this?")
  expect(r.result.isError).toBe(false)
  expect(r.actions).toEqual([])
})

it('never repeats an explicit one-click request when the model asks to click again', async () => {
  const r = await playCanvas({ modelId: 'vision', async *stream() { yield 'c 250,750' } }, fixture)
  expect(r.actions).toHaveLength(1)
  expect(r.result.isError).toBe(true)
})

it('cuts off even an unresponsive first vision token and returns to text', async () => {
  vi.useFakeTimers()
  try {
    let signal: AbortSignal | undefined
    const run = playCanvas({ modelId: 'stalled', async *stream(_prompt, stop) {
      signal = stop
      await new Promise(() => {})
      yield 'c 250,750'
    } }, fixture)
    await vi.advanceTimersByTimeAsync(1499)
    expect(signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(5)
    expect(signal?.aborted).toBe(true)
    const r = await run
    expect(r.actions).toEqual([])
    expect(r.textCalls).toBe(2)
  } finally { vi.useRealTimers() }
})
