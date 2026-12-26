// Shared hidden Live harness. The caller owns teardown even if onboarding fails.
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { _electron } from './hidden-app.mjs'
import { sanitizeEnv } from './safe-run.mjs'

const root = resolve(import.meta.dirname, '../..')
const fake = name => join(root, 'scripts/lib/fake-' + name + '.mjs')

export async function forwardGate(req, res, body, observe) {
  const response = await fetch(process.env.DEEPSEEK_GATE_URL.replace(/\/+$/, '') + '/chat/completions', {
    method: 'POST', redirect: 'error', body, signal: AbortSignal.timeout(10000),
    headers: { authorization: 'Bearer ' + process.env.DEEPSEEK_GATE_TOKEN, 'content-type': 'application/json',
      'x-session-id': req.headers['x-session-id'], accept: 'text/event-stream' }
  })
  res.writeHead(response.status, { 'content-type': 'text/event-stream' })
  for await (const chunk of response.body) {
    observe?.(chunk)
    if (!res.destroyed) res.write(chunk)
  }
  res.end()
  return response.status
}

export function voiceEnv(scratch, base) {
  const profile = join(scratch, 'profile')
  const env = { ...sanitizeEnv(base).env }
  for (const k of Object.keys(env)) if (/^(HELM_|ANTHROPIC_|OPENAI_|ELECTRON_|ELEVENLABS_|DEEPSEEK_)/.test(k)) delete env[k]
  Object.assign(env, {
    HOME: join(scratch, 'home'), TMPDIR: join(scratch, 'tmp') + '/', HELM_USER_DATA: profile,
    HELM_HIDDEN: '1', HELM_SCALE: '1', HELM_BRAIN_CAGE: '1', HELM_FAKE_ENGINE: '1',
    HELM_ENV_FILE: join(scratch, 'empty.env'), HELM_HOME: join(scratch, 'Helm'), HELM_CHATS_DIR: join(scratch, 'Chats'),
    HELM_CLAUDE_DIR: join(scratch, 'claude'), HELM_SKILLS_DIR: join(scratch, 'skills'), HELM_AUTOMATIONS_OS: 'off',
    HELM_UPDATE_DELAY_MS: '600000000', HELM_ISLAND_NOTCH: '185x32',
    HELM_DICTATION_HELPER: fake('dictation'),
    HELM_CLAUDE_PATH: fake('claude'), HELM_CODEX_PATH: fake('codex'), HELM_GEMINI_PATH: fake('agy'), HELM_COPILOT_PATH: fake('copilot'), HELM_KIMI_PATH: fake('kimi')
  })
  return env
}

export async function until(check, label, timeout = 6000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await check()) return
    await sleep(30)
  }
  throw Error('Timed out waiting for ' + label)
}
export function launchVoice(env) {
  return _electron.launch({ args: [root, '--js-flags=--max-old-space-size=2048', '--mute-audio', '--use-fake-device-for-media-stream'], env, cwd: root, timeout: 30000 })
}

export async function voicePage(app, shots = false) {
  await until(() => app.windows().some(w => w.url().includes('index.html')), 'main Tinihero window', 16000)
  const page = app.windows().find(w => w.url().includes('index.html'))
  page.setDefaultTimeout(6000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.waitForSelector('[data-composer]')
  // The composer can mount before main finishes attaching the hidden hooks.
  await until(() => app.evaluate(() => !!globalThis.__helmTest?.computer), 'computer service', 15000)
  const visible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible()))
  assert.equal(visible, false)
  // The hidden cursor spans the display at 2x and paints at 120 Hz.
  // This scenario reads its state, never its frames. Stop native offscreen
  // copies before the first glide, including windows created on reconnect.
  if (!shots) await app.evaluate(({ app, BrowserWindow }) => {
    const skipFrames = win => {
      if (!win.isDestroyed() && globalThis.__helmTest.computer.cursor.owns(win)) win.webContents.stopPainting()
    }
    for (const win of BrowserWindow.getAllWindows()) skipFrames(win)
    app.on('browser-window-created', (_event, win) => setImmediate(() => skipFrames(win)))
  })
  return page
}
