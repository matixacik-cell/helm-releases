import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

// Analyse an existing recording offline. No speaker or capture device.
async function recordedLevels(page) {
  const wav = readFileSync(process.env.HELM_VOICE_LEVEL_WAV)
  return page.evaluate(async base64 => {
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
    const ctx = new OfflineAudioContext(1, 24000 * 45, 24000)
    const source = ctx.createBufferSource()
    source.buffer = await ctx.decodeAudioData(bytes.buffer)
    const meter = ctx.createAnalyser()
    meter.fftSize = 256
    source.connect(meter).connect(ctx.destination)
    source.start()
    const result = []
    const bins = new Uint8Array(128)
    const mean = (a, b) => bins.slice(a, b + 1).reduce((s, v) => s + v, 0) / (b - a + 1) / 255
    for (let t = 0; t < 45; t += 0.036) ctx.suspend(t).then(() => {
      meter.getByteFrequencyData(bins)
      result.push([mean(0, 127), mean(0, 2), mean(2, 21), mean(21, 127)])
      void ctx.resume()
    })
    await ctx.startRendering()
    return result.slice(result.findIndex(v => v[0] > 0.04), result.findLastIndex(v => v[0] > 0.04) + 1)
  }, wav.toString('base64'))
}

export async function capture({ app, page, button, inject, words, until, state, shots, replies, theme }) {
  mkdirSync(shots, { recursive: true })
  const placement = process.argv.includes('--placement')
  const levels = placement ? [] : await recordedLevels(page)
  assert(placement || levels.length > 10)
  const save = (name, data) => writeFileSync(join(shots, name + '-' + theme + '.png'), Buffer.from(data, 'base64'))
  const rect = async selector => page.locator(selector).first().evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return { x: Math.floor(x), y: Math.floor(y), width: Math.ceil(width), height: Math.ceil(height) }
  })
  const png = clip => app.evaluate(async ({BrowserWindow}, box) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))
    return (await win.webContents.capturePage(box)).toPNG().toString('base64')
  }, clip)
  const resize = async w => {
    await app.evaluate(({ BrowserWindow }, width) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))
      win.setMinimumSize(420, 520)
      win.setContentSize(width, width === 2560 ? 1440 : 900)
    }, w)
    await sleep(220)
    assert.equal(await page.evaluate(() => innerWidth), w)
  }
  const setup = await page.evaluate(() => window.helm.brains.setup(false))
  setup.subscriptions = { chatgpt: { installed: true, connected: true, models: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', hint: 'Strong everyday model', fast: { id: 'priority', speed: '2x', moreUsage: true } }
  ] } }
  // The fake engine normally reports no subscriptions. Supply one static
  // model list on startup and on refresh, without starting a vendor CLI.
  await app.evaluate(({ ipcMain }, data) => {
    ipcMain.removeHandler('helm:brains:setup')
    ipcMain.handle('helm:brains:setup', () => data)
  }, setup)
  await page.reload()
  await page.waitForSelector('[data-live-switch]')
  const fast = page.locator('[data-fast-switch]').first()
  await sleep(350)
  if (!await fast.count()) {
    await page.locator('[aria-label^="Brain:"]').first().click()
    await page.locator('[data-provider="openai"]').click()
    await page.locator('[role^="menuitem"]', { hasText: 'GPT-6.2 Sol' }).first().click()
  }
  await fast.waitFor()
  await fast.click()
  const captureWindows = async name => {
    for (const width of [2560, 1440, 704]) {
      await resize(width)
      const visible = await button.locator('span').isVisible()
      assert.equal(visible, width !== 704)
      assert.equal(visible, await fast.locator('span').isVisible())
      console.log(name, width, 'label', visible)
      const box = await rect('[data-composer]')
      const pad = 12
      save('prompt-' + name + '-' + width, await png({ x: box.x - pad, y: box.y - pad, width: box.width + 2 * pad, height: box.height + 2 * pad }))
      if (width === 1440 && name === 'on-idle') save('window-fast-and-live', await png(undefined))
    }
    await resize(1440)
  }
  if (!placement) await captureWindows('off')
  await button.click()
  await until(async () => (await state())?.ready, 'connection')
  if (placement) {
    // The first words claim the same blank draft. The voice bar lives only
    // inside its composer and occupies the same space in every state.
    assert.equal(await page.locator('[data-chat-row]').count(), 0)
    await words('Open Notes and type', false)
    await page.waitForSelector('[data-chat-id] [data-live-orb][data-gpu=ready]')
    let finish
    const reply = new Promise(resolve => { finish = resolve })
    replies.push(() => reply)
    const boxes = new Map()
    for (const phase of ['listening', 'working', 'speaking']) {
      if (phase === 'working') await words('Open Notes and type hello in a new note.')
      if (phase === 'speaking') finish('done Wrote the note.')
      await page.waitForSelector('[data-composer] [data-live-bar=' + phase + ']')
      assert.equal(await page.locator('[data-chat-thinking]').count(), 0)
      for (const width of [1440, 704]) {
        await resize(width)
        await sleep(350)
        const box = await rect('[data-live-bar]')
        const input = page.locator('[data-composer] textarea').first()
        assert(await input.isEditable())
        if (!boxes.has(width)) boxes.set(width, box)
        assert.deepEqual(box, boxes.get(width))
        const geometry = await page.evaluate(() => {
          const row = document.querySelector('[data-chat-row]')
          const selection = row.closest('.dots-row.is-selected')
          const title = row.querySelector('.row-title') ?? row.querySelector('button span')
          return [row, title, selection].map(el => {
            if (!el) return null
            const { y, height } = el.getBoundingClientRect()
            return { y, height, center: y + height / 2 }
          })
        })
        const [row, title, highlight] = geometry
        assert.equal(row.height, 30)
        assert.equal(row.center, title.center)
        if (process.argv.includes('--sections')) assert.deepEqual(highlight, row)
        console.log(phase, width, box, geometry)
        save(phase + '-' + width, await png(undefined))
      }
    }
    await page.locator('[data-live-end]').first().click()
    return
  }
  const orb = page.locator('[data-live-orb]').first()
  await page.waitForSelector('[data-live-orb][data-gpu=ready]')
  // Count actual draws, including after the orb leaves the viewport.
  const pause = await orb.evaluate(async el => {
    let count = 0
    const gl = WebGLRenderingContext.prototype, draw = gl.drawArrays
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
    gl.drawArrays = function (...a) { count++; draw.apply(this, a) }
    try {
      await sleep(220)
      const before = count
      el.style.display = 'none'
      await sleep(160)
      const hidden = count
      await sleep(220)
      const during = count - hidden
      el.style.removeProperty('display')
      await sleep(220)
      return { before, during, resumed: count - hidden }
    } finally { gl.drawArrays = draw }
  })
  assert(pause.before && !pause.during && pause.resumed, JSON.stringify(pause))
  console.log('Ball draws', pause)
  const island = app.windows().find(w => w.url().includes('island.html'))
  const islandShot = async name => {
    assert(island)
    await island.waitForSelector('[data-live-orb][data-gpu=ready]')
    await app.evaluate(() => {
      const t = globalThis.__helmTest.island.test
      const { bounds: b } = t.windows()[0]
      t.setCursor({ x: b.x + b.width / 2, y: b.y + 10 })
    })
    await island.evaluate(() => document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: innerWidth / 2, clientY: 10 })))
    await sleep(520)
    const shape = await island.locator('[data-island-shape]').boundingBox()
    save('island-' + name, await app.evaluate(async ({ BrowserWindow }, height) => {
      const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('island.html'))
      return (await w.webContents.capturePage({ x: 0, y: 0, width: w.getContentSize()[0], height })).toPNG().toString('base64')
    }, Math.ceil(shape.height) + 10))
  }
  let index = 0
  const meter = setInterval(() => { void inject({ type: 'level', value: levels[index++ % levels.length] }).catch(() => {}) }, 36)
  const large = async name => {
    await orb.evaluate(el => {
      el.width = el.height = 480
      Object.assign(el.style, { position: 'fixed', width: '240px', height: '240px', left: '50%', top: '25%', zIndex: '100', background: 'var(--color-app)' })
    })
    await sleep(500)
    save('orb-240-' + name, await png(await rect('[data-live-orb]')))
    await orb.evaluate(el => {
      el.width = el.height = 64
      el.style.cssText = 'width:32px;height:32px'
    })
    await sleep(150)
  }
  // Hold a real final request at the fake model. A breath no longer
  // commits the sentence or switches the bar to Working.
  const working = async () => {
    let finish
    const reply = new Promise(resolve => { finish = () => resolve('done I opened the note.') })
    replies.push(() => reply)
    await words('Open Notes and', false)
    await inject({ type: 'turn-end' })
    await sleep(500)
    assert.equal((await state()).state, 'listening')
    await words('Open Notes and type hello')
    await until(async () => (await state()).state === 'working', 'working')
    return finish
  }
  try {
    if (process.argv.includes('--movie')) {
      // Record the actual WebGL surface with Chromium. No audio track, speaker
      // or microphone. The analyser envelope is from the supplied WAV.
      await orb.evaluate(el => {
        el.width = el.height = 480
        Object.assign(el.style, { position: 'fixed', width: '240px', height: '240px', top: '25%', left: '50%' })
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 480
        const ctx = canvas.getContext('2d')
        const draw = () => {
          ctx.fillStyle = getComputedStyle(document.body).backgroundColor
          ctx.fillRect(0, 0, 480, 480)
          ctx.drawImage(el, 0, 0, 480, 480)
        }
        // Copy after the draw, before the next compositor presentation clears the buffer.
        const gl = WebGLRenderingContext.prototype, drawArrays = gl.drawArrays
        gl.drawArrays = function (...a) {
          drawArrays.apply(this, a)
          draw()
        }
        const redraw = setInterval(() => { if (!el.isConnected) draw() }, 50)
        const stream = canvas.captureStream(24)
        const mimeType = ['video/mp4;codecs=avc1.42001f', 'video/mp4;codecs=vp9', 'video/mp4'].find(t => MediaRecorder.isTypeSupported(t))
        if (!mimeType) throw Error('MP4 is unavailable')
        const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 1000000 })
        const chunks = []
        recorder.ondataavailable = e => chunks.push(e.data)
        window.__finish = () => new Promise(resolve => {
          recorder.onstop = () => {
            stream.getTracks().forEach(t => t.stop())
            clearInterval(redraw)
            gl.drawArrays = drawArrays
            const reader = new FileReader()
            reader.onload = () => resolve(reader.result.split(',')[1])
            reader.readAsDataURL(new Blob(chunks))
          }
          recorder.stop()
        })
        recorder.start()
      })
      await sleep(1800)
      await inject({ type: 'hearing' })
      await sleep(2700)
      const finish = await working()
      await sleep(2500)
      finish()
      await until(async () => (await state()).state === 'speaking', 'speaking')
      await sleep(3100)
      await page.locator('[data-live-mute]').first().click()
      await sleep(1650)
      const video = await page.evaluate(() => window.__finish())
      writeFileSync(join(shots, 'live-orb.mp4'), Buffer.from(video, 'base64'))
      return
    }
    await captureWindows('on-idle')
    await inject({ type: 'hearing' })
    await captureWindows('on-listening')
    await islandShot('listening')
    await large('listen')
    const finish = await working()
    await captureWindows('on-working')
    await large('think')
    finish()
    await until(async () => (await state()).state === 'speaking', 'speaking')
    await captureWindows('on-speaking')
    await islandShot('speaking')
    await large('speak')
    await page.locator('[data-live-mute]').first().click()
    await captureWindows('on-muted')
    assert(await page.locator('[data-live-still=muted]').isVisible())
    await page.locator('[data-live-mute]').first().click()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForSelector('[data-live-still]')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.waitForSelector('[data-live-orb][data-gpu=ready]')
    await page.locator('[data-live-end]').first().click()
    await until(async () => !(await state()).chatId, 'end')
  } finally { clearInterval(meter) }
}
