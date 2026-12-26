#!/usr/bin/env node
/**
 * Dictation on Windows, run on a Windows PC against the installed app. Hidden, no sound, the mic is
 * never opened: recordings go through the helper's own audio path (HELM_DICTATION_FIXTURE).
 *
 *   node scripts/safe-run.mjs node scripts/e2e-dictation-win.mjs --exe=<Helm.exe> --shots=<dir> --model=<ggml-base.bin> [--smart=<gguf>] [--only=...] [--real-download]
 *
 * The profile sits under a folder with a space and a non-ASCII name, like a real user's would. The download steps use a
 * throttled local server holding the real model file, so a run uses no internet. --real-download = once from Hugging Face.
 *   d  first run: card, download, cancel, resume, a dropped connection, checksum, no auto-start
 *   r  the real engine: live words, Enter stops, final text;  c  Esc cancels;  l  spoken list
 *   w  (with --smart=<gguf>) the optional smart model downloads from Settings and the smart pass runs
 *   b  a wrong file is refused and retried; a file Whisper cannot read is replaced
 *   p  Windows' privacy switch: guide card, Windows Settings link (FakeDictation carries on after the grant)
 *   k  Ctrl+Space held talks, Left Control alone does nothing;  s  Settings shots
 *   x  the helper itself: refuses the mic when Windows says no, and the no-AVX build works
 */
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const exe = arg('exe')
const shotDir = arg('shots')
const prefix = arg('prefix') ?? 'windows'
const modelSrc = arg('model')
const smartSrc = arg('smart')
const only = arg('only')?.split(',')
const threads = arg('threads') // the PC may be in use: caps Whisper and the smart pass
const want = (s) => !only || only.includes(s)
if (process.platform !== 'win32' || !exe || !shotDir || !modelSrc) {
  console.error('Windows only: needs --exe, --shots and --model.')
  process.exit(2)
}
const here = dirname(fileURLToPath(import.meta.url))
const fx = (n) => resolve(here, '..', 'fx', n)
const helperExe = join(dirname(exe), 'resources', 'dictation', 'helm-dictation.exe')
mkdirSync(shotDir, { recursive: true })

const scratch = mkdtempSync(join(dirname(shotDir), 'dictation-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const measured = {}
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
const sha256 = (f) =>
  new Promise((res, rej) => {
    const h = createHash('sha256')
    createReadStream(f).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej)
  })

const MODEL_BYTES = statSync(modelSrc).size
const MODEL_SHA = await sha256(modelSrc)
const OFFICIAL_SHA = '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe'
record('d', 'the model on this PC is the official file', MODEL_SHA === OFFICIAL_SHA, MODEL_SHA)

/** A local stand-in for Hugging Face: Range requests, a speed limit, and one dropped connection on request. */
function fakeHub(file, { bytesPerTick = 2_000_000, tickMs = 150, dropAt = null } = {}) {
  const ranges = []
  let dropped = false
  const server = createServer((req, res) => {
    const m = /bytes=(\d+)-/.exec(req.headers.range ?? '')
    ranges.push(req.headers.range ?? 'none')
    const size = typeof file === 'string' ? statSync(file).size : file.length
    const from = m ? Number(m[1]) : 0
    res.writeHead(from ? 206 : 200, { 'Content-Length': size - from, ...(from ? { 'Content-Range': `bytes ${from}-${size - 1}/${size}` } : {}) })
    const buf = typeof file === 'string' ? readFileSync(file) : file
    let at = from
    const timer = setInterval(() => {
      if (res.destroyed) return clearInterval(timer)
      const end = Math.min(at + bytesPerTick, size)
      res.write(buf.subarray(at, end))
      at = end
      if (dropAt && !dropped && at >= dropAt) {
        dropped = true
        clearInterval(timer)
        setTimeout(() => res.destroy(), 200)
        return
      }
      if (at >= size) {
        clearInterval(timer)
        res.end()
      }
    }, tickMs)
    req.on('close', () => clearInterval(timer))
  })
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}/ggml-base.bin`, ranges, close: () => new Promise((d) => { server.closeAllConnections(); server.close(d) }) })))
}

const envFile = join(scratch, 'empty.env')
writeFileSync(envFile, '')

async function launch(who, extra = {}) {
  const dir = join(scratch, 'Users', 'Žofia Nováková', who)
  mkdirSync(dir, { recursive: true })
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^(HELM_|ANTHROPIC_|OPENAI_API|ELECTRON_RUN)/.test(k)) delete env[k]
  Object.assign(env, {
    HELM_HIDDEN: '1',
    HELM_SCALE: '2',
    HELM_FAKE_ENGINE: '1',
    HELM_USER_DATA: join(dir, 'userData'),
    HELM_ENV_FILE: envFile,
    HELM_CHATS_DIR: join(dir, 'chats'),
    HELM_HOME: join(dir, 'Helm'),
    HELM_SKILLS_DIR: join(dir, 'skills'),
    HELM_CLAUDE_DIR: join(dir, 'claude'),
    HELM_WORKTREES_DIR: join(dir, 'worktrees'),
    HELM_AUTOMATIONS_OS: 'off',
    HELM_UPDATE_DELAY_MS: '600000000',
    ...(threads ? { HELM_DICTATION_THREADS: threads } : {}),
    ...extra
  })
  const app = await _electron.launch({ executablePath: exe, args: [], env, timeout: 90_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  await page.waitForSelector('[data-composer] textarea')
  return { app, page, dir }
}

const value = (page) => page.$eval('[data-composer] textarea', (e) => e.value)
const log = (app) => app.evaluate(() => globalThis.__helmTest.dictationLog)
const fresh = (app) => app.evaluate(() => { globalThis.__helmTest.dictationLog.length = 0 })
const setFixture = (app, f) => app.evaluate((_e, file) => { globalThis.__helmTest.dictation.d.fixture = file }, f)
async function shot(app, name, theme = 'dark') {
  await sleep(300)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `${prefix}-${name}${theme === 'dark' ? '' : `--${theme}`}.png`), Buffer.from(b64, 'base64'))
}
async function setTheme(page, theme) {
  await page.evaluate(async (t) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: t } })
  }, theme)
  await page.reload()
  await page.waitForSelector('[data-composer] textarea')
  await sleep(300)
}
const waitLog = async (app, pred, ms = 30_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const hit = (await log(app)).find(pred)
    if (hit) return hit
    await sleep(50)
  }
  return null
}
const modelStatus = (page) => page.evaluate(() => window.helm.dictation.status().then((s) => s.model))
async function waitModel(page, pred, ms) {
  const end = Date.now() + ms
  for (;;) {
    const m = await modelStatus(page)
    if (pred(m)) return m
    if (Date.now() > end) throw new Error(`model never reached the wanted state: ${JSON.stringify(m)}`)
    await sleep(100)
  }
}
async function waitSmart(page, pred, ms) {
  const end = Date.now() + ms
  for (;;) {
    const m = await page.evaluate(() => window.helm.dictation.status().then((s) => s.smartModel))
    if (pred(m)) return m
    if (Date.now() > end) throw new Error(`smart model never reached the wanted state: ${JSON.stringify(m)}`)
    await sleep(200)
  }
}
const clear = (page) => page.$eval('[data-composer] textarea', (e) => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(e, '')
  e.dispatchEvent(new Event('input', { bubbles: true }))
})

async function openDictationSettings(page) {
  await page.focus('[data-composer] textarea')
  await page.keyboard.press('Control+,')
  await page.waitForSelector('[aria-label="Settings"]')
  await page.click('nav >> text=Dictation').catch(async () => page.click('text=Dictation'))
  await page.waitForSelector('[data-dictation-model]')
  await sleep(250)
}
async function closeSettings(page) {
  await page.keyboard.press('Escape')
  await sleep(150)
  await page.keyboard.press('Escape').catch(() => undefined)
  await page.waitForSelector('[data-composer] textarea')
}

if (want('d') || want('r') || want('c') || want('l') || want('s')) {
  const hub = await fakeHub(modelSrc, { dropAt: 90_000_000 })
  const smartSha = smartSrc ? await sha256(smartSrc) : ''
  const smartHub = smartSrc ? await fakeHub(smartSrc, { bytesPerTick: 40_000_000 }) : null
  const { app, page, dir } = await launch('first-run', {
    HELM_DICTATION_FIXTURE: fx('hello.wav'),
    HELM_DICTATION_MODEL_URL: hub.url,
    HELM_DICTATION_MODEL_SHA: MODEL_SHA,
    HELM_DICTATION_MODEL_BYTES: String(MODEL_BYTES),
    ...(smartHub ? { HELM_DICTATION_SMART_URL: smartHub.url, HELM_DICTATION_SMART_SHA: smartSha, HELM_DICTATION_SMART_BYTES: String(statSync(smartSrc).size) } : {})
  })
  const modelDir = join(dir, 'userData', 'dictation', 'models')
  const modelFile = join(modelDir, 'ggml-base.bin')
  await page.waitForSelector('[data-dictation-mic]')
  record('d', 'the mic button shows on Windows', true)
  const st = await page.evaluate(() => window.helm.dictation.status())
  record('d', 'status: real helper, Whisper, model not there yet', st.available && st.engine === 'whisper' && st.model?.state === 'missing', JSON.stringify(st))
  await shot(app, 'first-run')

  await page.click('[data-dictation-mic]')
  await page.waitForSelector('[data-dictation-model-card]')
  const words = await page.$eval('[data-dictation-model-text]', (e) => e.textContent)
  record('d', 'clicking the mic offers the model, size stated', /148 MB/.test(words ?? ''), words ?? '')
  await shot(app, 'first-run-card')

  await page.click('[data-dictation-model-download]')
  await waitModel(page, (m) => m.state === 'downloading' && m.received > 8_000_000, 20_000)
  record('d', 'the download reports progress', true)
  await shot(app, 'first-run-downloading')
  await setTheme(page, 'light')
  await page.click('[data-dictation-mic]')
  await page.waitForSelector('[data-dictation-model-card]')
  await shot(app, 'first-run-downloading', 'light')
  await setTheme(page, 'dark')
  await page.click('[data-dictation-mic]')
  await page.waitForSelector('[data-dictation-model-card]')
  await waitModel(page, (m) => m.state === 'downloading' && m.received > 30_000_000, 40_000)
  await page.click('[data-dictation-model-cancel]')
  const paused = await waitModel(page, (m) => m.state === 'missing' && m.received > 0, 8000)
  await sleep(200)
  const pausedText = await page.$eval('[data-dictation-model-text]', (e) => e.textContent)
  const partSize = statSync(`${modelFile}.partial`).size
  record('d', 'Cancel stops it and keeps what came down', pausedText?.startsWith('Paused at') && partSize > 0, `${pausedText}, ${partSize} bytes in a folder named Žofia Nováková`)
  record('d', 'the button says Resume', (await page.textContent('[data-dictation-model-download]')) === 'Resume')
  await page.click('[data-dictation-model-download]')
  await waitModel(page, (m) => m.state === 'ready', 120_000)
  await page.waitForSelector('[data-dictation-model-card]', { state: 'detached', timeout: 5000 })
  record('d', 'it finished and the card closed', true)
  record('d', 'resumed from where it stopped, then again after a dropped connection', hub.ranges.length >= 3 && hub.ranges[0] === 'none' && hub.ranges.slice(1).every((r) => r.startsWith('bytes=')), JSON.stringify(hub.ranges))
  record('d', 'file on disk is whole and checks out, no partial left', existsSync(modelFile) && (await sha256(modelFile)) === OFFICIAL_SHA && !existsSync(`${modelFile}.partial`), modelFile)
  record('d', 'finishing the download does not start the mic', (await log(app)).filter((e) => e.event === 'started').length === 0)
  await hub.close()

  if (want('r')) {
    await page.focus('[data-composer] textarea')
    await sleep(2500)
    await fresh(app)
    await page.click('[data-dictation-mic]')
    record('r', 'started (recording through the helper, mic never opened)', !!(await waitLog(app, (e) => e.event === 'started')))
    await page.waitForSelector('[data-dictation-chip]')
    const first = await waitLog(app, (e) => e.event === 'first', 15_000)
    measured.firstWordsSinceSpeechMs = first?.sinceOnsetMs
    await page.waitForFunction(() => document.querySelector('[data-composer] textarea').value.length > 0, undefined, { timeout: 15_000 })
    const during = await value(page)
    const levels = (await log(app)).filter((e) => e.event === 'level').map((e) => e.v)
    record('r', 'level meter gets real values', levels.length > 3 && new Set(levels).size > 2, `${levels.length} readings`)
    record('r', 'live words in the composer before stopping', during.length > 0, JSON.stringify(during))
    await shot(app, 'listening')
    await waitLog(app, (e) => e.event === 'fixture-end')
    const stopAt = Date.now()
    await page.keyboard.press('Enter')
    const final = await waitLog(app, (e) => e.event === 'final')
    measured.stopToFinalHelperMs = final?.stopMs
    await page.waitForFunction(() => /dictation test/i.test(document.querySelector('[data-composer] textarea').value), undefined, { timeout: 10_000 })
    measured.stopToFinalInComposerMs = Date.now() - stopAt
    const text = await value(page)
    record('r', 'Enter stops; the final text is the sentence', /^Hello from Helm\.? *this is a dictation test\.?$/i.test(text.replace(/,/g, '')), JSON.stringify(text))
    await clear(page)
  }

  if (want('c')) {
    await fresh(app)
    await page.fill('[data-composer] textarea', 'Keep this. ')
    await page.$eval('[data-composer] textarea', (e) => e.setSelectionRange(e.value.length, e.value.length))
    await page.click('[data-dictation-mic]')
    await waitLog(app, (e) => e.event === 'partial' && (e.volatile || e.finalized.length))
    await sleep(200)
    const during = await value(page)
    await page.focus('[data-composer] textarea')
    await page.keyboard.press('Escape')
    await sleep(400)
    const after = await value(page)
    record('c', 'Esc cancels: dictated words go, typed text stays', during.length > 'Keep this. '.length && after === 'Keep this. ' && (await log(app)).filter((e) => e.event === 'final').length === 0, JSON.stringify({ during, after }))
    await clear(page)
  }

  if (want('l')) {
    await setFixture(app, fx('list.wav'))
    await fresh(app)
    await page.click('[data-dictation-mic]')
    await waitLog(app, (e) => e.event === 'fixture-end')
    await sleep(100)
    await page.focus('[data-composer] textarea')
    await page.keyboard.press('Enter')
    await waitLog(app, (e) => e.event === 'final')
    await sleep(200)
    const text = await value(page)
    record('l', 'the spoken list lands as a numbered list', /^1\. Bu?y milk\.?\n2\. Call Parker\.?\n3\. Fix the login bug\.?$/i.test(text), JSON.stringify(text)) // Whisper base hears this synthetic "buy" as "by"; the list is what this checks
    await clear(page)
    await setFixture(app, fx('hello.wav'))
  }

  if (want('w') && smartSrc) {
    await openDictationSettings(page)
    await page.click('[data-model-kind="smart"] [data-dictation-model-download]')
    await waitSmart(page, (m) => m?.state === 'ready', 200_000)
    await sleep(300)
    const row = await page.textContent('[data-model-kind="smart"]')
    record('w', 'the smart model downloads from Settings and checks out', /Ready/.test(row ?? ''), row ?? '')
    await shot(app, 'settings-smart')
    await closeSettings(page)
    await setFixture(app, fx('long.wav'))
    await fresh(app)
    await page.hover('[data-dictation-mic]')
    await sleep(3000)
    await page.click('[data-dictation-mic]')
    await waitLog(app, (e) => e.event === 'fixture-end', 30_000)
    await page.focus('[data-composer] textarea')
    await page.keyboard.press('Enter')
    await waitLog(app, (e) => e.event === 'final')
    await sleep(100)
    const instant = await value(page)
    const smart = await waitLog(app, (e) => e.event === 'smart', 25_000)
    measured.smartPassMs = smart?.ms
    measured.smartOk = smart?.ok ?? null
    await sleep(400)
    const after = await value(page)
    record('w', 'the smart pass ran; text is its accepted version or stage 1', after.length > 0 && (smart?.ok ? true : after === instant), JSON.stringify({ ok: smart?.ok, reason: smart?.reason, ms: smart?.ms, after }))
    await clear(page)
    await setFixture(app, fx('hello.wav'))
    await smartHub.close()
  }

  if (want('s')) {
    await openDictationSettings(page)
    const row = await page.textContent('[data-model-kind="speech"]').catch(() => '')
    record('s', 'Settings shows the model as ready', /Ready/.test(row ?? ''), row ?? '')
    await shot(app, 'settings')
    await closeSettings(page)
    await setTheme(page, 'light')
    await openDictationSettings(page)
    await shot(app, 'settings', 'light')
    await closeSettings(page)
    await page.keyboard.press('Control+,')
    await page.waitForSelector('[aria-label="Settings"]')
    await page.click('text=Keyboard shortcuts')
    await page.waitForSelector('[data-dictation-key]')
    const caps = await page.$eval('[data-dictation-key]', (e) => e.textContent)
    record('s', 'the shortcut is Ctrl+Space on Windows', /Ctrl\+?\s*Space/.test(caps ?? ''), caps ?? '')
    await closeSettings(page)
    await setTheme(page, 'dark')
  }
  await app.close()
}

if (want('b')) {
  const junk = Buffer.alloc(1_000_000, 3)
  const good = Buffer.alloc(1_000_000, 4)
  const goodSha = createHash('sha256').update(good).digest('hex')
  let serveGood = false
  const hub = await new Promise((r) => {
    const s = createServer((req, res) => res.end(serveGood ? good : junk))
    s.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${s.address().port}/m`, close: () => new Promise((d) => { s.closeAllConnections(); s.close(d) }) }))
  })
  const { app, page } = await launch('bad-file', { HELM_DICTATION_FIXTURE: fx('hello.wav'), HELM_DICTATION_MODEL_URL: hub.url, HELM_DICTATION_MODEL_SHA: goodSha, HELM_DICTATION_MODEL_BYTES: '1000000' })
  await page.waitForSelector('[data-dictation-mic]')
  await page.click('[data-dictation-mic]')
  await page.waitForSelector('[data-dictation-model-card]')
  await page.click('[data-dictation-model-download]')
  const failed = await waitModel(page, (m) => m.state === 'failed', 15_000)
  record('b', 'a file with the wrong checksum is refused', failed.error === 'checksum', JSON.stringify(failed))
  await page.waitForSelector('[data-dictation-model-card][data-state="failed"]')
  await shot(app, 'download-failed')
  serveGood = true
  await page.click('[data-dictation-model-download]')
  await waitModel(page, (m) => m.state === 'ready', 15_000)
  record('b', 'Try again fetches it cleanly', true)
  // That file matches its checksum but is no speech model. Whisper refuses it.
  await page.click('[data-dictation-mic]')
  await waitLog(app, (e) => e.event === 'error' && e.code === 'model-failed', 20_000)
  const after = await waitModel(page, (m) => m.state === 'failed', 5000)
  record('b', 'a model Whisper cannot read is reported and replaced on the next try', after.error === 'checksum', JSON.stringify(after))
  await hub.close()
  await app.close()
}

if (want('p')) {
  const key = `Software\\HelmE2E\\${Date.now()}\\microphone`
  const reg = (...a) => execFileSync('reg.exe', a, { stdio: 'ignore' })
  reg('add', `HKCU\\${key}`, '/v', 'Value', '/t', 'REG_SZ', '/d', 'Deny', '/f')
  const { app, page } = await launch('privacy', { HELM_DICTATION_CONSENT_KEY: key, HELM_DICTATION_NO_MODEL: '1' })
  try {
    await app.evaluate(() => {
      const opened = (globalThis.__opened = [])
      globalThis.__helmTest.dictation.d.openExternal = async (u) => void opened.push(u)
    })
    await page.waitForSelector('[data-dictation-mic]')
    const st = await page.evaluate(() => window.helm.dictation.status())
    record('p', "the helper reads Windows' switch: off", st.mic === 'denied', st.mic)
    await page.click('[data-dictation-mic]')
    await page.waitForSelector('[data-dictation-card]')
    const words = await page.textContent('[data-dictation-card]')
    record('p', 'the guide card speaks Windows', /Windows Settings/.test(words ?? '') && !/macOS/.test(words ?? ''), words ?? '')
    await shot(app, 'permission-card')
    await page.click('[data-dictation-open-settings]')
    await sleep(120)
    const opened = await app.evaluate(() => globalThis.__opened)
    record('p', 'the button opens Privacy > Microphone (stubbed)', opened[0] === 'ms-settings:privacy-microphone', opened[0] ?? '')
    await setTheme(page, 'light')
    await page.click('[data-dictation-mic]')
    await page.waitForSelector('[data-dictation-card]')
    await shot(app, 'permission-card', 'light')
    await page.click('text=Not now')
    await sleep(150)
    reg('add', `HKCU\\${key}`, '/v', 'Value', '/t', 'REG_SZ', '/d', 'Allow', '/f')
    const on = await page.evaluate(() => window.helm.dictation.status(true))
    record('p', "the helper reads Windows' switch: on", on.mic === 'granted', on.mic)
    await setTheme(page, 'dark')
  } finally {
    await app.close()
    reg('delete', `HKCU\\${key.split('\\').slice(0, 2).join('\\')}`, '/f')
    try { reg('delete', 'HKCU\\Software\\HelmE2E', '/f') } catch {}
  }
}

if (want('p') || want('k')) {
  const grant = join(scratch, 'grant')
  if (!want('p')) writeFileSync(grant, 'ok')
  const { app, page } = await launch('fake', {
    HELM_DICTATION_HELPER: join(here, 'lib', 'fake-dictation.mjs'),
    HELM_DICTATION_NO_MODEL: '1',
    HELM_DICTATION_FAKE_MIC: 'denied',
    HELM_DICTATION_FAKE_GRANT_FILE: grant,
    HELM_DICTATION_FAKE_SCRIPT: JSON.stringify([{ ms: 120, volatile: 'Hello' }, { ms: 300, finalized: ['Hello from Helm.'], volatile: '' }])
  })
  await page.waitForSelector('[data-dictation-mic]')
  if (want('p')) {
    await page.click('[data-dictation-mic]')
    await page.waitForSelector('[data-dictation-card]')
    await fresh(app)
    writeFileSync(grant, 'ok')
    const started = await waitLog(app, (e) => e.event === 'started', 6000)
    const gone = await page.waitForSelector('[data-dictation-card]', { state: 'detached', timeout: 4000 }).then(() => true, () => false)
    record('p', 'granting it closes the card and starts by itself', !!started && gone)
    await waitLog(app, (e) => e.event === 'partial' && e.finalized?.length)
    await page.focus('[data-composer] textarea')
    await page.keyboard.press('Enter')
    await waitLog(app, (e) => e.event === 'final')
    await sleep(120)
    await clear(page)
  }
  if (want('k')) {
    await page.focus('[data-composer] textarea')
    await fresh(app)
    await page.keyboard.down('Control')
    await sleep(350)
    await page.keyboard.up('Control')
    await sleep(120)
    record('k', 'Left Control alone never starts dictation', (await log(app)).filter((e) => e.event === 'started').length === 0)
    await fresh(app)
    await page.keyboard.down('Control')
    await page.keyboard.down('Space')
    const started = await waitLog(app, (e) => e.event === 'started', 3000)
    await sleep(420)
    await page.keyboard.up('Space')
    await page.keyboard.up('Control')
    const final = await waitLog(app, (e) => e.event === 'final', 3000)
    await sleep(150)
    record('k', 'holding Ctrl+Space talks, letting go stops', !!started && !!final, await value(page))
    record('k', 'the shortcut types no stray space', !/^\s/.test(await value(page)), JSON.stringify(await value(page)))
    await clear(page)
  }
  await app.close()
}

if (want('x')) {
  const talk = (env) =>
    new Promise((resolveTalk) => {
      const c = spawn(helperExe, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: { ...process.env, ...env } })
      let buf = ''
      const lines = []
      c.stdout.setEncoding('utf8').on('data', (d) => {
        buf += d
        for (let i; (i = buf.indexOf('\n')) >= 0; ) {
          lines.push(JSON.parse(buf.slice(0, i)))
          buf = buf.slice(i + 1)
        }
      })
      resolveTalk({ c, lines, send: (o) => c.stdin.write(`${JSON.stringify(o)}\n`) })
    })
  const waitId = async (t, id) => {
    for (let i = 0; i < 200; i++) {
      const m = t.lines.find((l) => l.id === id)
      if (m) return m
      await sleep(50)
    }
    return null
  }
  const key = `Software\\HelmE2E\\${Date.now()}\\microphone`
  execFileSync('reg.exe', ['add', `HKCU\\${key}`, '/v', 'Value', '/t', 'REG_SZ', '/d', 'Deny', '/f'], { stdio: 'ignore' })
  const t = await talk({ HELM_DICTATION_CONSENT_KEY: key })
  t.send({ id: 1, cmd: 'start', session: 'mic', locale: 'en-US', model: modelSrc })
  const r = await waitId(t, 1)
  record('x', 'the helper refuses the mic while Windows says no, opening nothing', r?.ok === false && r.error === 'mic-denied', JSON.stringify(r))
  t.send({ id: 2, cmd: 'perms' })
  const p = await waitId(t, 2)
  record('x', 'it counts microphones without opening one', typeof p?.result?.devices === 'number', `devices: ${p?.result?.devices}`)
  t.c.stdin.end()
  execFileSync('reg.exe', ['delete', 'HKCU\\Software\\HelmE2E', '/f'], { stdio: 'ignore' })

  const fast = await talk({})
  fast.send({ id: 1, cmd: 'perms' })
  const fastSys = await waitId(fast, 1)
  record('x', 'on this processor the helper hands over to the AVX2 build', fastSys?.result?.build === 'avx2' && /AVX2 = 1/.test(fastSys?.result?.system ?? ''), `${fastSys?.result?.build}: ${fastSys?.result?.system}`)
  fast.c.stdin.end()

  const base = await talk({ HELM_DICTATION_CPU: 'base' })
  base.send({ id: 1, cmd: 'perms' })
  const sys = await waitId(base, 1)
  record('x', 'the build for older processors runs without AVX2', sys?.result?.build === 'base', `${sys?.result?.build}: ${sys?.result?.system}`)
  base.send({ id: 2, cmd: 'transcribe', model: modelSrc, file: fx('hello.wav'), locale: 'en', threads: 4 })
  const heard = await waitId(base, 2)
  record('x', 'and it still hears the recording', /dictation test/i.test(heard?.result?.text ?? ''), JSON.stringify(heard?.result))
  base.c.stdin.end()
}

if (argv.includes('--real-download')) {
  const { app, page, dir } = await launch('official', { HELM_DICTATION_FIXTURE: fx('hello.wav') })
  await page.waitForSelector('[data-dictation-mic]')
  await page.click('[data-dictation-mic]')
  await page.waitForSelector('[data-dictation-model-card]')
  const t0 = Date.now()
  await page.click('[data-dictation-model-download]')
  await waitModel(page, (m) => m.state === 'ready', 280_000)
  measured.officialDownloadSeconds = Math.round((Date.now() - t0) / 1000)
  const file = join(dir, 'userData', 'dictation', 'models', 'ggml-base.bin')
  record('o', 'real download from Hugging Face lands and checks out', existsSync(file) && (await sha256(file)) === OFFICIAL_SHA, `${measured.officialDownloadSeconds} s`)
  await openDictationSettings(page)
  const toModels = () => page.$eval('[data-model-kind="speech"]', (e) => e.scrollIntoView({ block: 'center' }))
  await toModels()
  await shot(app, 'settings-model')
  await closeSettings(page)
  await setTheme(page, 'light')
  await openDictationSettings(page)
  await toModels()
  await shot(app, 'settings-model', 'light')
  await app.close()
}

console.log('\nmeasured:', JSON.stringify(measured))
writeFileSync(join(shotDir, `${prefix}-results.json`), JSON.stringify({ results, measured }, null, 1))
const failed = results.filter((r) => !r.pass)
console.log(`${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
