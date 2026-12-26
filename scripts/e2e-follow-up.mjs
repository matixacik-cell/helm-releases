#!/usr/bin/env node
/** Hidden FakeEngine regression for sending and queueing during an active turn. */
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
const axiPath = option('axi-mcp')
const output = option('shots')
const scratch = mkdtempSync(join(tmpdir(), 'helm-follow-up-'))
const profile = join(scratch, 'user-data')
mkdirSync(profile)
const envFile = join(scratch, 'empty.env')
writeFileSync(envFile, '')
writeFileSync(join(profile, 'settings.json'), JSON.stringify({ appearance: { layout: 'codex', theme: 'dark', desktopMode: 'code' }, general: { defaultBrain: option('engine') ?? 'claude', enterWhileRunning: 'steer' } }))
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
      CHROME_DEVTOOLS_AXI_SESSION: 'helm-follow-up-' + process.pid, CHROME_DEVTOOLS_AXI_MCP_PATH: axiPath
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
  const mode = option('mode') ?? 'code'
  const engine = option('engine') ?? 'claude'
  const decline = process.argv.includes('--decline')
  await app.evaluate((_electron, { decline }) => {
    const manager = globalThis.__helmTest.chats
    const steer = manager.steer.bind(manager)
    globalThis.__followUpSteers = []
    manager.steer = async (id, steerId, message) => {
      const accepted = !decline && await steer(id, steerId, message)
      globalThis.__followUpSteers.push({ brain: manager.requestOf(id)?.brain, text: message.text, accepted })
      return accepted
    }
  }, { decline })
  let input
  if (mode === 'dots') {
    await page.evaluate(async (brain) => {
      const dot = await window.helm.dots.create({ name: 'Scout', look: { color: 'red', shape: 'circle' } })
      await window.helm.dots.update({ id: dot.id, brain })
    }, engine)
    await page.getByRole('switch', { name: 'Heroes workspace' }).click()
    input = page.getByRole('textbox', { name: 'Message Scout' })
  } else {
    input = page.locator('[data-composer] textarea')
  }
  await input.fill('Take your time looking through the project.')
  await input.press('Enter')
  await page.locator('[data-answer-text]').getByText('On it. I will look around first.', { exact: true }).waitFor()
  if (output) {
    await app.evaluate(({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0].webContents
      const frames = globalThis.__followUpFrames = []
      view.on('paint', (_event, _dirty, image) => {
        if (frames.length >= 840) return
        frames.push({ at: Date.now(), image: image.toJPEG(86).toString('base64') })
      })
    })
  }
  await input.fill('Please check the settings page too.')
  const controls = mode === 'dots' ? page.locator('[data-dots-desktop-composer]') : page.locator('[data-composer]')
  const send = controls.getByRole('button', { name: 'Send', exact: true })
  const stop = controls.getByRole('button', { name: 'Stop', exact: true })
  assert.equal(await send.count(), 1, 'There must be a Send button while a reply is running')
  assert.ok(await send.isEnabled(), 'Send must be enabled while a reply is running')
  assert.ok(await stop.isVisible(), 'Stop must remain available while composing a follow-up')
  if (output) await new Promise((resolve) => setTimeout(resolve, 600))
  if (mode === 'dots') await input.press('Enter')
  else await send.click()
  await page.waitForFunction(() => document.querySelectorAll('textarea')[0]?.value === '')
  let previous
  for (let i = 0; i < 50; i++) {
    previous = await app.evaluate(() => globalThis.__followUpSteers.slice())
    if (previous.length) break
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  assert.equal(previous.length, 1)
  assert.equal(previous[0].brain, engine)
  assert.equal(previous[0].accepted, !decline)
  if (decline) {
    const queued = page.locator('[data-queue-item]').filter({ hasText: 'Please check the settings page too.' })
    await queued.getByText('Queued', { exact: true }).waitFor()
    await input.fill('Cancel this queued note.')
    await input.press('Enter')
    const unwanted = page.locator('[data-queue-item]').filter({ hasText: 'Cancel this queued note.' })
    if (output) {
      await unwanted.waitFor()
      await new Promise((resolve) => setTimeout(resolve, 650))
    }
    await unwanted.getByRole('button', { name: 'Remove from queue' }).click()
    if (output) await input.hover()
    assert.equal(await unwanted.count(), 0)
    await queued.waitFor({ state: 'detached', timeout: 20_000 })
    await page.locator('[data-user-message]').getByText('Please check the settings page too.', { exact: true }).waitFor()
    assert.equal(await page.locator('[data-user-message]').getByText('Cancel this queued note.', { exact: true }).count(), 0)
  } else {
    await page.locator('[data-steer="landed"]').getByText('Please check the settings page too.', { exact: true }).waitFor()
  }
  if (output) {
    await new Promise((resolve) => setTimeout(resolve, 850))
    const frames = await app.evaluate(() => globalThis.__followUpFrames.splice(0))
    mkdirSync(output, { recursive: true })
    for (const [i, frame] of frames.entries()) {
      writeFileSync(join(output, String(i).padStart(3, '0') + '.jpg'), Buffer.from(frame.image, 'base64'))
    }
    writeFileSync(join(output, 'frames.json'), JSON.stringify(frames.map(f => f.at - frames[0].at)))
  }
  console.log(mode, engine, decline ? 'queued, cancelled one, and sent one after the turn' : 'steered during the turn')
} finally {
  if (axi) { try { axi('stop') } catch {} }
  await app?.close().catch(() => undefined)
  rmSync(scratch, { recursive: true, force: true })
}
