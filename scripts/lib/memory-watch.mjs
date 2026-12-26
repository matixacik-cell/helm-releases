/**
 * Watches the memory of a hidden test Helm and stops it before it hurts the user's Mac (the user's work machine). An
 * offscreen window copies every painted frame to the main process (about 20 MB each at 2x), so a test that paints all
 * the time can reach 5 GB. Counts what Activity Monitor calls Memory, for the main process, about once a second.
 */
import { execFile } from 'node:child_process'

const UNIT = { B: 1 / 1024 / 1024, K: 1 / 1024, M: 1, G: 1024 }

function memoryMb(pid) {
  if (process.platform !== 'darwin') return Promise.resolve(0)
  return new Promise((done) => {
    execFile('/usr/bin/top', ['-l', '1', '-pid', String(pid), '-stats', 'mem'], { timeout: 5_000, killSignal: 'SIGKILL' }, (error, out) => {
      const found = error ? null : /(\d+)([BKMG])[+-]?\s*$/.exec(out)
      done(found ? Number(found[1]) * UNIT[found[2]] : 0)
    })
  })
}

/** `child` = the app's own process (`app.process()`). `stop()` ends the watch; `peak` is in MB. */
export function watchMemory(child, limitMb = 2048) {
  const watch = { peak: 0, stoppedAt: 0, stop: () => { on = false } }
  let on = true
  child.once('exit', watch.stop)
  void (async () => {
    while (on && child.exitCode === null) {
      const mb = await memoryMb(child.pid)
      watch.peak = Math.max(watch.peak, Math.round(mb))
      if (on && mb > limitMb) {
        watch.stoppedAt = Math.round(mb)
        console.error(`STOPPED: the hidden test Tinihero used ${watch.stoppedAt} MB of memory (the limit is ${limitMb}). What follows is only this stop, not a fault in what was tested.`)
        child.kill('SIGKILL')
        return
      }
      await new Promise((r) => setTimeout(r, 1000))
    }
  })()
  return watch
}
