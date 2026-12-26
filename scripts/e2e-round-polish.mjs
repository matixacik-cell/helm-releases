#!/usr/bin/env node
/** Hidden Electron proof. Build once, then run with --shots=/absolute/output/path. */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const output = process.argv.find((arg) => arg.startsWith('--shots='))?.slice(8)
assert(output && isAbsolute(output), 'Pass an absolute --shots= directory')
mkdirSync(output, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-polish-'))
const subjects = [
  'preview', 'welcome screen', 'search', 'sidebar', 'header', 'footer', 'form', 'gallery', 'menu', 'map',
  'checkout', 'calendar', 'profile', 'inbox', 'dashboard', 'receipt', 'archive', 'library', 'camera', 'album',
  'cover', 'timeline', 'notice', 'badge', 'shortcut', 'widget', 'toolbar', 'sheet', 'banner', 'editor'
]
const transcript = subjects.map((subject) => `The ${subject} is ready.`)
const dictationScript = [
  { ms: 140, volatile: 'The prelude' },
  { ms: 250, volatile: 'The preview' },
  ...transcript.map((_, i) => ({ ms: 350 + 6000 * i, finalized: transcript.slice(0, i + 1) }))
]
const { env } = sanitizeEnv({ ...process.env })
for (const key of Object.keys(env)) {
  if (/^(HELM_|FM_|ELECTRON_)|API_KEY$|AUTH_TOKEN$/.test(key)) delete env[key]
}
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_USER_DATA: join(scratch, 'user-data'),
  HELM_ENV_FILE: join(scratch, 'empty.env'),
  HELM_CHATS_DIR: join(scratch, 'chats'),
  HELM_HOME: join(scratch, 'Helm'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000',
  HELM_DICTATION_HELPER: join(root, 'scripts/lib/fake-dictation.mjs'),
  HELM_DICTATION_FAKE_SCRIPT: JSON.stringify(dictationScript),
  HELM_DICTATION_FAKE_FINAL: JSON.stringify(transcript),
  HELM_DICTATION_FAKE_QUIET: '1'
})
writeFileSync(env.HELM_ENV_FILE, '')
guardRun(env, { scratch, cwd: root })

let app
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const collapseOnly = process.argv.includes('--collapse-only')
const frameLog = join(output, 'frames.json')
const report = new Map(collapseOnly && existsSync(frameLog) ? Object.entries(JSON.parse(readFileSync(frameLog, 'utf8'))) : [])
try {
  app = await _electron.launch({ args: [root], cwd: root, env, timeout: 60_000 })
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1150, 670))
  const original = page.url()
  page.setDefaultTimeout(10_000)
  const scenario = async (name) => {
    const url = new URL(original)
    url.searchParams.set('scenario', name)
    await page.goto(url.href)
  }
  async function frames(name, selector, action, read = () => null) {
    await page.locator(selector).first().waitFor({ state: 'visible' })
    const clip = await page.locator(selector).first().boundingBox()
    const viewportWidth = await page.evaluate(() => innerWidth)
    const samples = []
    const pictures = []
    const capture = () => app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    pictures.push(await capture())
    const began = Date.now()
    const acting = action()
    for (const ms of [20, 55, 100, 160, 240, 340, 520]) {
      await sleep(Math.max(0, began + ms - Date.now()))
      samples.push({ ms: Date.now() - began, value: await read() })
      pictures.push(await capture())
    }
    await acting
    const png = await app.evaluate(({ nativeImage }, { clip, pictures, viewportWidth }) => {
      const tiles = pictures.map((value) => {
        const image = nativeImage.createFromBuffer(Buffer.from(value, 'base64'))
        const size = image.getSize()
        const scale = size.width / viewportWidth
        const x = Math.max(0, Math.floor(clip.x * scale))
        const y = Math.max(0, Math.floor(clip.y * scale))
        const width = Math.min(size.width - x, Math.ceil(clip.width * scale))
        const height = Math.min(size.height - y, Math.ceil(clip.height * scale))
        const crop = image.crop({ x, y, width, height })
        return width > 430 ? crop.resize({ width: 430 }) : crop
      })
      const { width, height } = tiles[0].getSize()
      const cols = 4
      const rows = Math.ceil(tiles.length / cols)
      const gap = 5
      const rowWidth = cols * (width + gap)
      const bytes = Buffer.alloc(rowWidth * rows * (height + gap) * 4, Buffer.from([32, 32, 32, 255]))
      for (let i = 0; i < tiles.length; i++) {
        const tile = tiles[i].toBitmap()
        const x = (i % cols) * (width + gap)
        const y = Math.floor(i / cols) * (height + gap)
        for (let row = 0; row < height; row++) {
          tile.copy(bytes, ((y + row) * rowWidth + x) * 4, row * width * 4, (row + 1) * width * 4)
        }
      }
      return nativeImage.createFromBitmap(bytes, { width: rowWidth, height: rows * (height + gap) }).toPNG().toString('base64')
    }, { clip, pictures, viewportWidth })
    writeFileSync(join(output, `${name}.png`), Buffer.from(png, 'base64'))
    report.set(name, samples)
    return samples
  }

  await scenario('dots-chat--classic')
  const dot = page.locator('[data-dot-chat="iris"]')
  const group = dot.locator('[data-tool-group="done"]').first()
  const disclosure = group.locator('button[aria-expanded]').first()
  await disclosure.waitFor()
  await disclosure.evaluate((button) => { if (button.getAttribute('aria-expanded') === 'false') button.click() })
  await sleep(250)
  await group.evaluate((node) => node.scrollIntoView({ block: 'center' }))
  const openHeight = await group.evaluate((section) => section.querySelector('.disclosure')?.getBoundingClientRect().height ?? 0)
  assert(openHeight > 0, 'The fixture needs an open step body to collapse')
  const heights = await frames('01-dots-steps-collapse', '[data-dot-chat="iris"] [data-tool-group="done"]',
    () => disclosure.evaluate((button) => button.click()),
    () => group.evaluate((section) => section.querySelector('.disclosure')?.getBoundingClientRect().height ?? 0))
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'false')
  assert(heights.every(({ value }, i) => i === 0 || value <= heights[i - 1].value), 'A closing section must not reverse')
  assert.equal(heights.at(-1).value, 0)
  const scroll = dot.locator('[data-chat-scroller]')
  const position = await scroll.evaluate((node) => {
    node.scrollTop = Math.min(90, node.scrollHeight - node.clientHeight)
    return node.scrollTop
  })
  assert(position > 0, 'The fixture needs a scroll position to restore')
  await sleep(40)
  await dot.getByRole('button', { name: 'Schedules and events' }).first().evaluate((button) => button.click())
  const schedulePage = page.locator('[data-dot-schedule="iris"]')
  await schedulePage.waitFor()
  await page.keyboard.press('Meta+,')
  await page.locator('[data-settings-surface]').waitFor()
  await page.keyboard.press('Escape')
  await schedulePage.waitFor()
  await page.keyboard.press('Meta+[')
  await dot.waitFor()
  assert.equal(await disclosure.getAttribute('aria-expanded'), 'false')
  assert.equal(await scroll.evaluate((node) => node.scrollTop), position)
  console.log('PASS Dots steps fold monotonically. Back restores the dot, fold and chat scroll.')

  if (!collapseOnly) {
    const gear = page.getByRole('button', { name: /Settings and more/ })
    await frames('02-menu', '#root', () => gear.evaluate((button) => button.click()))
    await page.keyboard.press('Escape')
    await scenario('dots-polish-question')
    // The lettered card: another time is a row of its own; one click answers and folds it.
    const schedule = page.locator('[data-dot-confirm="when-schedule"] .choice-row', { hasText: 'Weekdays at 8:00' })
    await schedule.waitFor()
    await frames('03-question-card', '[data-dot-chat]', () => schedule.first().evaluate((button) => button.click()))
    await page.locator('[data-dot-confirm="when-schedule"][data-choice-answered]').waitFor()

    await page.goto(original)
    await page.evaluate(async () => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({
        ...s,
        profile: { ...s.profile, onboarded: true },
        dictation: { ...s.dictation, enabled: true, autoSend: true }
      })
    })
    await page.reload()
    const composer = page.locator('[data-composer] textarea').first()
    await composer.fill('Describe a quiet afternoon for a motion test.')
    await composer.press('Enter')
    await page.locator('.md .word-reveal').first().waitFor()
    await frames('04-streamed-words', '[data-main-panel]', async () => {}, () => page.locator('.md .word-reveal').count())
    await page.waitForFunction(() => !!document.querySelector('[data-dictation-mic]'))
    const mic = page.locator('[data-dictation-mic]').first()
    const began = Date.now()
    await frames('05-dictation-start', '[data-composer]', () => mic.evaluate((button) => button.click()), () => composer.inputValue())
    await page.waitForFunction((last) => document.querySelector('[data-composer] textarea')?.value.includes(last), transcript.at(-1), { timeout: 190_000 })
    await sleep(Math.max(0, began + 180_000 - Date.now()))
    assert.equal(await composer.inputValue(), transcript.join(' '))
    const log = () => app.evaluate(() => globalThis.__helmTest.dictationLog)
    assert.equal((await log()).filter((e) => e.event === 'started').length, 1)
    assert.equal((await log()).filter((e) => e.event === 'final').length, 0, 'Silence did not stop the mic')
    await frames('06-dictation-stop', '[data-composer]', () => page.locator('[data-dictation-stop]').first().evaluate((button) => button.click()))
    assert.equal((await log()).filter((e) => e.event === 'final').length, 1)
    console.log('PASS A three-minute fake dictation with six-second silent pauses stays in one draft until Stop.')
  }
} finally {
  writeFileSync(frameLog, JSON.stringify(Object.fromEntries(report), null, 2))
  await app?.close()
  rmSync(scratch, { recursive: true, force: true })
}
