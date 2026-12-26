/**
 * How every test script starts the hidden Helm: `import { _electron } from './lib/hidden-app.mjs'` instead of from
 * playwright-core (src/main/hidden-app.test.ts keeps it that way). A hidden window copies every painted frame to the main
 * process (20 MB each at 2x), and Node only frees those copies when it happens to clean up: such a Helm once passed 4.5 GB
 * on the user's work machine. So here, measured on a working chat:
 *   - used frames are freed once a second (peak 1500 MB -> 340 MB). This is what keeps the memory down.
 *   - every hidden window paints FRAME_RATE times a second. Set only at the start, Electron loses it without a word
 *     (getFrameRate() still says 10 while it paints 60), so it is set again every second. A script that measures motion
 *     passes `frameRate: 60` to launch(), or uses setFrames() for one window and only while it measures.
 *     (`freeFrames: false` = no clean-up, for a test that measures Helm's own memory).
 *   - a test Helm above LIMIT_MB is stopped (Mac), and its script says so. `memoryOf(app).peak` = its highest memory in MB.
 */
import { _electron as playwright } from 'playwright-core'
import { watchMemory } from './memory-watch.mjs'

export const FRAME_RATE = 10
export const LIMIT_MB = 2500
const watches = new WeakMap()

export const _electron = {
  async launch({ frameRate = FRAME_RATE, freeFrames = true, ...options } = {}) {
    const app = await playwright.launch(options)
    watches.set(app, watchMemory(app.process(), LIMIT_MB))
    await app.evaluate(({ app: electron, webContents }, [fps, freeFrames]) => {
      const rates = new WeakMap()
      const keep = (wc) => {
        const paint = wc.setFrameRate.bind(wc)
        // Whoever asks for another rate later gets it.
        wc.setFrameRate = (n) => (rates.set(wc, n), paint(n))
        rates.set(wc, fps)
      }
      webContents.getAllWebContents().forEach(keep)
      electron.on('web-contents-created', (_event, wc) => keep(wc))
      process.getBuiltinModule('node:v8').setFlagsFromString('--expose-gc')
      const free = process.getBuiltinModule('node:vm').runInNewContext('gc')
      setInterval(() => {
        for (const wc of webContents.getAllWebContents()) if (wc.isOffscreen() && rates.has(wc)) wc.setFrameRate(rates.get(wc))
        if (freeFrames) free()
      }, 1000).unref()
    }, [frameRate, freeFrames]).catch(() => undefined) // It may be a Helm that quits at once. The memory stop is on either way.
    return app
  }
}

export const memoryOf = (app) => watches.get(app)

/** Another frame rate for the open windows whose address contains `page`. */
export const setFrames = (app, page, frameRate) =>
  app.evaluate(({ webContents }, [part, fps]) => {
    for (const wc of webContents.getAllWebContents()) if (wc.isOffscreen() && wc.getURL().includes(part)) wc.setFrameRate(fps)
  }, [page, frameRate])
