#!/usr/bin/env node
/** Hidden Electron frame regression. Build first, then use --shots=/absolute/path for crops. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const option = (name) => process.argv.find((arg) => arg.startsWith('--' + name + '='))?.slice(name.length + 3)
const output = option('shots')
const baseline = option('baseline-renderer')
const axiPath = option('axi-mcp')
const scratch = mkdtempSync(join(tmpdir(), 'helm-activity-align-'))
const profile = join(scratch, 'user-data')
mkdirSync(profile)
if (output) mkdirSync(output, { recursive: true })
const envFile = join(scratch, 'empty.env')
writeFileSync(envFile, '')
writeFileSync(join(profile, 'settings.json'), JSON.stringify({ appearance: { layout: 'codex', theme: 'dark', desktopMode: 'code' } }))
const { env } = sanitizeEnv({ ...process.env })
Object.assign(env, {
  HELM_USER_DATA: profile, HELM_HIDDEN: '1', HELM_FAKE_ENGINE: '1', HELM_SCALE: '2', HELM_ENV_FILE: envFile,
  HELM_HOME: join(scratch, 'Helm'), HELM_CHATS_DIR: join(scratch, 'Chats'), HELM_CLAUDE_DIR: join(scratch, 'Claude'),
  HELM_SKILLS_DIR: join(scratch, 'Skills'), HELM_WORKTREES_DIR: join(scratch, 'Worktrees'),
  HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000000'
})
guardRun(env, { scratch, cwd: root })

async function freePort() {
  const listener = createServer()
  await new Promise((done) => listener.listen(0, '127.0.0.1', done))
  const { port } = listener.address()
  await new Promise((done) => listener.close(done))
  return port
}

let app
let axi
try {
  const args = [root]
  if (axiPath) {
    const cdp = await freePort()
    const port = await freePort()
    args.unshift('--remote-debugging-port=' + cdp)
    const bridge = {
      ...env, CHROME_DEVTOOLS_AXI_BROWSER_URL: 'http://127.0.0.1:' + cdp, CHROME_DEVTOOLS_AXI_PORT: String(port),
      CHROME_DEVTOOLS_AXI_SESSION: 'helm-activity-align-' + process.pid, CHROME_DEVTOOLS_AXI_MCP_PATH: axiPath
    }
    axi = (...params) => execFileSync('chrome-devtools-axi', params, { env: bridge, encoding: 'utf8', timeout: 20_000 })
  }
  app = await _electron.launch({ cwd: root, args, env })
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setContentSize(1100, 900)
    window.webContents.setFrameRate(60)
  })
  if (axi) {
    axi('pages')
    axi('selectpage', '1')
  }
  page.setDefaultTimeout(22_000)
  await page.locator('[data-codex-sidebar]').waitFor()

  async function crop(label, anchor, fromTop = 34, height = 220) {
    if (!output) return
    const box = await anchor.boundingBox()
    const clip = { x: Math.max(0, box.x - 30), y: Math.max(0, box.y - fromTop), width: 390, height }
    const png = await app.evaluate(async ({ nativeImage, BrowserWindow }, clip) => {
      const screenshot = await globalThis.__helmTest.captureWithBrowser()
      const image = nativeImage.createFromBuffer(screenshot)
      const scale = image.getSize().width / BrowserWindow.getAllWindows()[0].getContentSize()[0]
      const rect = Object.fromEntries(Object.entries(clip).map(([key, value]) => [key, Math.round(value * scale)]))
      const { width, height } = image.getSize()
      return image.crop({ ...rect, width: Math.min(rect.width, width - rect.x), height: Math.min(rect.height, height - rect.y) }).toPNG().toString('base64')
    }, clip)
    writeFileSync(join(output, label + '.png'), Buffer.from(png, 'base64'))
  }

  async function check(phase, renderer) {
    await app.evaluate(({ BrowserWindow }, path) => BrowserWindow.getAllWindows()[0].loadFile(path), renderer)
    const newChat = page.locator('[data-codex-sidebar]').getByRole('button', { name: 'New chat', exact: true }).first()
    await newChat.click()
    const input = page.locator('[data-codex-home] textarea')
    await input.fill('Show live activity')
    await page.evaluate(() => {
      const proof = window.__activityFrames = { frames: 0, collisions: [], maxTexts: 0, maxNotes: 0, labels: [], stopped: false }
      function opacity(node) {
        let amount = 1
        for (let el = node; el; el = el.parentElement) {
          const style = getComputedStyle(el)
          if (style.display === 'none' || style.visibility !== 'visible') return 0
          amount *= Number(style.opacity)
        }
        return amount
      }
      function measure() {
        if (proof.stopped) return
        const seen = new Set()
        const text = [...document.querySelectorAll('[data-chat-content] .activity-layer, [data-chat-list] .activity-step [data-step-title]')]
          .map((el) => el.querySelector('[data-activity-text]') || el.querySelector('.activity-shimmer > .block') || el.firstElementChild || el)
          .filter((el) => {
            if (seen.has(el) || opacity(el) < 0.02) return false
            seen.add(el)
            return true
          })
          .map((el) => ({ rect: el.getBoundingClientRect(), text: el.textContent.trim() }))
          .filter(({ rect }) => rect.width > 0 && rect.height > 0)
        const narration = [...document.querySelectorAll('[data-chat-list] [data-answer-text]')].filter((el) => !el.closest('[data-worked]'))
        proof.maxNotes = Math.max(proof.maxNotes, narration.length)
        proof.frames++
        proof.maxTexts = Math.max(proof.maxTexts, text.length)
        for (const [i, a] of text.entries()) {
          if (!proof.labels.includes(a.text)) proof.labels.push(a.text)
          for (const b of text.slice(i + 1)) {
            const overlap = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top)
            const width = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left)
            if (overlap > 2 && width > 2) proof.collisions.push({ a: a.text, b: b.text, frame: proof.frames })
          }
        }
        requestAnimationFrame(measure)
      }
      requestAnimationFrame(measure)
    })
    await input.press('Enter')
    const note = page.locator('[data-answer-text]').filter({ hasText: 'Now running the tests' })
    const step = page.locator('[data-activity-line][data-live-step] [data-activity-icon]').last()
    await note.waitFor()
    await step.waitFor()
    const position = await step.evaluate((icon) => {
      const row = icon.closest('[data-activity-line]')
      const text = row.querySelector('[data-activity-text], .activity-layer .activity-shimmer > .block')
      const note = [...document.querySelectorAll('[data-answer-text] p')].find((item) => item.textContent.includes('Now running the tests'))
      return { x: icon.getBoundingClientRect().left - note.getBoundingClientRect().left, gap: text.getBoundingClientRect().left - icon.getBoundingClientRect().right }
    })
    await crop(phase + '-live', note)
    const summary = page.locator('[data-worked-toggle]').last()
    await summary.waitFor()
    await page.waitForTimeout(330)
    const result = await page.evaluate(() => {
      window.__activityFrames.stopped = true
      return window.__activityFrames
    })
    const label = (await summary.innerText()).trim()
    assert.ok(result.frames > 45 && result.labels.some((text) => /read|test/i.test(text)), 'The sample must include live tools')
    if (phase === 'after') {
      assert.ok(Math.abs(position.x) <= 0.5 && Math.abs(position.gap - 8) <= 0.5, 'The icon and eight-pixel gap follow the answer')
      assert.deepEqual(result.collisions, [], 'Visible step texts must never intersect during the collapse')
      assert.ok(result.maxNotes > 1, 'Earlier notes stay visible as the reply streams')
      assert.match(label, /Worked for .+ · 10 steps/)
    }
    await crop(phase + '-finished', summary, 18, 110)
    await summary.locator('.activity-layer').click()
    await page.waitForTimeout(330)
    const expanded = page.locator('[data-worked] [data-activity-icon]').first()
    if (phase === 'before') {
      const group = page.locator('[data-worked] [data-steps-toggle]').first()
      if (await group.getAttribute('aria-expanded') === 'false') await group.locator('.activity-layer').last().click()
    }
    await expanded.waitFor()
    await expanded.scrollIntoViewIfNeeded()
    await crop(phase + '-expanded', expanded, 16, 160)
    console.log(phase, { position, label, frames: result.frames, maxNotes: result.maxNotes, collisions: result.collisions.length })
    if (output) writeFileSync(join(output, phase + '-frames.json'), JSON.stringify({ ...result, position, label }, null, 2))
  }

  async function checkDotBubbles(phase) {
    const fixtures = await page.evaluate(async () => {
      const dots = []
      for (const [name, color] of [['Jeff', 'red'], ['Pip', 'white']]) {
        const dot = await window.helm.dots.create({ name, look: { color, shape: 'circle' } })
        dots.push({ id: dot.id, color, name })
      }
      return dots
    })
    await page.reload()
    await page.locator('[data-codex-sidebar]').waitFor()
    const toggle = page.locator('[data-mode-switch="code"]')
    if (await toggle.count()) {
      await toggle.click()
    } else {
      await page.locator('[data-area-title]').click()
      await page.getByRole('menuitemradio', { name: /^Dots/ }).click()
    }
    for (const fixture of fixtures) {
      await page.locator(`[data-dots-avatar="${fixture.id}"]`).click()
      const dot = page.locator(`[data-dot-chat="${fixture.id}"]`)
      const composer = dot.getByRole('textbox', { name: 'Message ' + fixture.name })
      await composer.fill('Can you check the store list?')
      await composer.press('Enter')
      const user = dot.locator('[data-chat-text]').first()
      await user.waitFor()
      const look = await user.evaluate((el) => {
        const style = getComputedStyle(el)
        const canvas = document.createElement('canvas').getContext('2d')
        canvas.fillStyle = style.backgroundColor
        canvas.fillRect(0, 0, 1, 1)
        return { fill: Array.from(canvas.getImageData(0, 0, 1, 1).data).slice(0, 3), ink: style.color }
      })
      if (phase === 'after') {
        assert.deepEqual(look, fixture.color === 'red'
          ? { fill: [191, 55, 59], ink: 'rgb(255, 255, 255)' }
          : { fill: [255, 255, 255], ink: 'rgb(20, 20, 20)' })
      }
      await crop(phase + '-dot-' + fixture.color, user, 10, 78)
      console.log(phase, fixture.color, look)
    }
    await page.evaluate(async () => {
      const current = await window.helm.settings.get()
      await window.helm.settings.save({ ...current, appearance: { ...current.appearance, desktopMode: 'code' } })
    })
  }

  if (baseline) await check('before', resolve(baseline))
  await check('after', join(root, 'out', 'renderer', 'index.html'))
  await checkDotBubbles('after')
  if (baseline) {
    await app.evaluate(({ BrowserWindow }, path) => BrowserWindow.getAllWindows()[0].loadFile(path), resolve(baseline))
    await page.locator('[data-codex-sidebar]').waitFor()
    await checkDotBubbles('before')
  }
  console.log('PASS activity frame regression')
} finally {
  try { axi?.('stop') } catch {}
  await app?.close()
  rmSync(scratch, { recursive: true, force: true })
}
