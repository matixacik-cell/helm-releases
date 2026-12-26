import { randomUUID } from 'node:crypto'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from '../helper'
import { ComputerService } from '../service'
import { SpeechTargets } from './spoken-target'
import { LiveTrace } from './timing'
import type { LiveFrame } from './frames'
import type { FramePilot } from './provider'

export const canvasGoal = 'Click the center of the red circle once and confirm it turned green.'

// No tree, events or responses reveal the target or confirm success. Only a
// hit in screen points changes the JPEG, during the helper's act call.
export async function playCanvas(vision: FramePilot, fixture: {
  frame: LiveFrame; green: string; x: number; y: number; radius: number
}, goal = canvasGoal, screen = true) {
  const { frame, green, x, y, radius } = fixture
  const mac = new FakeComputer({ live: true, perms: screen ? 'all' : 'ax' })
  const app = mac.front = mac.apps[0]!
  app.name = 'Canvas'
  app.root.children = []
  mac.windowFrames.set(app.pid * 10, [...frame.frame])
  const calls: string[] = []
  const traces: string[][] = []
  let watch: unknown
  let hit = false
  let textCalls = 0
  const publish = () => {
    const time = performance.now()
    mac.onEvent({ event: 'frame', app, watch, time_ms: time, captured_ms: time, window: app.pid * 10,
      frame: frame.frame, width: frame.width, height: frame.height, jpeg: hit ? green : frame.jpeg })
  }
  const handle = mac.handle.bind(mac)
  mac.handle = async (req, gen) => {
    calls.push(String(req.cmd))
    if (req.cmd === 'shot') throw Error('Unexpected screenshot')
    if (req.cmd === 'tree') return { ok: true, result: { count: 0, text: '', textAvailable: false } }
    if (req.cmd === 'watch' && req.on && req.frames) {
      watch = req.watch
      publish()
    }
    if (req.cmd === 'act' && !hit) {
      const a = (req.actions as { x: number; y: number; do: string }[])[0]!
      if (a.do === 'click' && Math.hypot((a.x-1600)*2-x, (a.y-140)*2-y) <= radius) {
        hit = true
        publish()
      }
    }
    const result = await handle(req, gen)
    if (req.cmd === 'perms') {
      const data = result.result as { capabilities: object }
      data.capabilities = { ...data.capabilities, frames: true }
    }
    return result
  }
  const targets = new SpeechTargets({ names: ['Canvas'] })
  const trace = new LiveTrace(randomUUID(), 'unknown', line => traces.push(line.split(' ')))
  const service = new ComputerService({
    helper: new InProcessHelper(mac), enabled: () => true, unavailable: () => null,
    shotsDir: '', self: { pid: 9999, bundleIds: [] }, emit() {}
  })
  try {
    const result = await service.runVoice('canvas', goal, 'Canvas', {
      access: 'full', final: true, targets, target: { app: 'Canvas' }, canDelegate: true, history: '', trace,
      fast: { vision, async *stream() { textCalls++; yield 'fail Text only' } },
      event() {}, card() {}, answered() {}
    })
    return { result, calls, traces, hit, textCalls, actions: mac.log.filter(a => a.do) }
  } finally { service.stopAll() }
}
