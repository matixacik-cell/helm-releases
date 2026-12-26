#!/usr/bin/env node
/** Hidden FakeEngine flight recorder for the first streamed answer. Build first; --shots=/path saves paint frames and timing. */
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
const axiPath = option('axi-mcp')
const scratch = mkdtempSync(join(tmpdir(), 'helm-first-answer-'))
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
      CHROME_DEVTOOLS_AXI_SESSION: 'helm-first-answer-' + process.pid, CHROME_DEVTOOLS_AXI_MCP_PATH: axiPath
    }
    axi = (...params) => execFileSync('chrome-devtools-axi', params, { env: bridge, encoding: 'utf8', timeout: 20_000 })
  }
  app = await _electron.launch({ cwd: root, args, env })
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }, height) => {
    const window = BrowserWindow.getAllWindows()[0]
    if (window.isVisible()) throw new Error('test window must stay hidden')
    window.setContentSize(1100, height)
    window.webContents.setFrameRate(60)
  }, Number(option('height') ?? 760))
  if (axi) {
    axi('pages')
    axi('selectpage', '1')
  }
  page.setDefaultTimeout(22_000)


  async function measure(label, input, prompt) {
    await input.fill(prompt)
    if (output) {
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const width = win.getContentSize()[0]
        globalThis.__firstAnswerPaint = []
        globalThis.__recordFirstAnswer = (_event, _dirty, image) => {
          if (globalThis.__firstAnswerPaint.length >= 250) return
          const scale = image.getSize().width / width
          const rect = { x: 300, y: 48, width: 750, height: 330 }
          const crop = image.crop(Object.fromEntries(Object.entries(rect).map(([key, value]) => [key, Math.round(value * scale)])))
          globalThis.__firstAnswerPaint.push({ at: Date.now(), jpg: crop.toJPEG(86).toString('base64') })
        }
        win.webContents.on('paint', globalThis.__recordFirstAnswer)
      })
    }
    const since = Date.now()
    await page.evaluate(() => {
      const samples = window.__firstAnswerSamples = []
      const top = el => el?.getBoundingClientRect().top ?? null
      function measure() {
        const scroller = document.querySelector('[data-chat-scroller]')
        const answer = [...document.querySelectorAll('[data-answer-text]')].at(-1)
        const md = answer?.querySelector('.md')
        const walker = md && document.createTreeWalker(md, NodeFilter.SHOW_TEXT)
        let el
        while ((el = walker?.nextNode()) && !el.textContent.trim()) {}
        const range = document.createRange()
        if (el) {
          range.selectNodeContents(el)
          range.setEnd(el, 1)
        }
        const rect = el ? range.getBoundingClientRect() : null
        const opacity = md ? Number(getComputedStyle(md).opacity) : 0
        // Dots intentionally eases a new bubble up 8 px. Track layout independently of that motion.
        const translate = answer ? getComputedStyle(answer).transform : 'none'
        const animationOffset = translate === 'none' ? 0 : new DOMMatrixReadOnly(translate).m42
        const firstLineTop = md ? md.getBoundingClientRect().top - animationOffset : null
        samples.push({
          at: Date.now(),
          thinking: top(document.querySelector('[data-chat-thinking], [data-dot-thinking]')),
          user: top(document.querySelector('[data-user-message]')),
          row: top(answer), firstLineTop, text: rect?.top ?? null, opacity,
          scroll: scroller?.scrollTop ?? null,
          count: md?.textContent.length ?? 0,
          id: answer?.dataset.itemId,
          reply: md?.textContent.slice(0, 60),
          worked: Boolean(document.querySelector('[data-worked]')),
          cls: answer?.className
        })
        if (samples.length < 210) requestAnimationFrame(measure)
      }
      requestAnimationFrame(measure)
    })
    await input.press('Enter')
    await page.waitForFunction(() => window.__firstAnswerSamples.length === 210)
    const samples = await page.evaluate(() => window.__firstAnswerSamples)
    if (output) {
      const frames = await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.off('paint', globalThis.__recordFirstAnswer)
        return globalThis.__firstAnswerPaint.splice(0)
      })
      const dir = join(output, label)
      mkdirSync(dir, { recursive: true })
      const times = frames.map(({ jpg, at }, index) => {
        writeFileSync(join(dir, String(index).padStart(3, '0') + '.jpg'), Buffer.from(jpg, 'base64'))
        return at - since
      })
      writeFileSync(join(dir, 'trace.json'), JSON.stringify({ samples, times, since }, null, 2))
    }
    const id = samples.findLast(s => s.id)?.id
    const first = samples.findIndex(s => s.id === id && s.text !== null && s.opacity > 0.02)
    assert.ok(first > 0, label + ' never rendered an answer')
    const reading = samples.slice(first).filter(s => s.id === id && s.text !== null && s.opacity > 0.02)
    const tops = reading.map(s => s.firstLineTop)
    const range = Math.max(...tops) - Math.min(...tops)
    console.log(label, 'first-line layout movement:', range.toFixed(2), 'CSS px')
    assert.ok(reading.some(s => s.worked), 'must include the completion summary')
    assert.ok(reading.length >= 8)
    if (!process.argv.includes('--observe')) {
      assert.ok(range < 1, label + ': first line moved ' + range.toFixed(2) + ' CSS px after it became visible')
      const summary = page.locator('[data-worked-toggle]').last()
      assert.equal(await summary.getAttribute('aria-expanded'), 'false')
      await summary.locator('.activity-layer').click()
      assert.equal(await summary.getAttribute('aria-expanded'), 'true')
    }
  }

  const mode = option('mode') ?? 'code'
  const prompt = option('prompt') ?? 'Add a light switch.'
  if (mode === 'dots') {
    await page.evaluate(() => window.helm.dots.create({ name: 'Scout', look: { color: 'red', shape: 'circle' } }))
    await page.getByRole('switch', { name: 'Heroes workspace' }).click()
    await measure(mode, page.getByRole('textbox', { name: 'Message Scout' }), prompt)
  } else {
    await measure(mode, page.locator('[data-codex-home] textarea'), prompt)
  }
} finally {
  if (axi) { try { axi('stop') } catch {} }
  await app?.close().catch(() => undefined)
  rmSync(scratch, { recursive: true, force: true })
}
