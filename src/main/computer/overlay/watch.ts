import { spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { windowsBaseEnv } from '../../platform'
import type { Rect } from './items'

export type Visibility = { frame: Rect } | 'hidden' | 'gone'
export type Observe = (id: number, pid: number, changed: (state: Visibility) => void) => () => void

// The helper's window command supplies bounds even for minimized windows. Use
// the same read-only Core Graphics query as frontBehindHelm for stacking order.
// Only the requested window's geometry leaves this process. No titles or pixels.
const program = String.raw`
ObjC.import('Foundation')
ObjC.bindFunction('getppid', ['int', []])
ObjC.import('CoreGraphics')
function run(argv) {
  const id = Number(argv[0]), pid = Number(argv[1])
  const field = (w, k) => Number(w.objectForKey('kCGWindow' + k).js)
  const bounds = w => ObjC.deepUnwrap(w.objectForKey('kCGWindowBounds'))
  function sample() {
    const list = $.CGWindowListCopyWindowInfo(17, 0)
    const above = []
    for (let i = 0; i < list.count; i++) {
      const w = list.objectAtIndex(i)
      if (field(w, 'Number') === id) {
        if (field(w, 'OwnerPID') !== pid) return 'gone'
        const r = bounds(w)
        if (above.some(b => b.X < r.X+r.Width && b.Y < r.Y+r.Height &&
          b.X+b.Width > r.X && b.Y+b.Height > r.Y)) return 'hidden'
        return {frame:{x:r.X,y:r.Y,w:r.Width,h:r.Height}}
      }
      if (field(w, 'Layer') === 0 && field(w, 'Alpha') > 0) above.push(bounds(w))
    }
    return $.CGWindowListCopyWindowInfo(8, id).count > 0 ? 'hidden' : 'gone'
  }
  let previous = ''
  while ($.getppid() === Number(argv[2])) {
    const value = JSON.stringify(sample())
    if (value !== previous) {
      $.NSFileHandle.fileHandleWithStandardOutput.writeData($(value + '\n').dataUsingEncoding($.NSUTF8StringEncoding))
      previous = value
    }
    if (value === '"gone"') break
    $.NSThread.sleepForTimeInterval(value === '"hidden"' ? 0.18 : 0.05)
  }
}`

export const watchWindow: Observe = (id, pid, changed) =>
  follow(spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', program, String(id), String(pid), String(process.pid)],
    { env: {}, stdio: ['ignore', 'pipe', 'ignore'] }), changed)

/** Windows: the same from helm-tools (computer_win_watch.rs), a program of its own so the helper stays free. */
export const watchWindowsWindow = (tools: () => string | undefined): Observe => (id, pid, changed) => {
  const exe = tools()
  if (!exe) {
    changed('gone')
    return () => undefined
  }
  return follow(spawn(exe, ['computer-watch', String(id), String(pid), String(process.pid)],
    { env: windowsBaseEnv(process.env), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }), changed)
}

function follow(child: ChildProcess, changed: (state: Visibility) => void) {
  let closed = false
  const stop = () => { if (!closed) changed('gone') }
  child.once('error', stop).once('exit', stop)
  createInterface({ input: child.stdout! }).on('line', line => {
    if (closed) return
    try { changed(JSON.parse(line)) } catch { stop() }
  })
  return () => { closed = true; child.kill() }
}
