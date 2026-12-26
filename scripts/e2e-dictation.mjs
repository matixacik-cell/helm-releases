#!/usr/bin/env node
/**
 * Hidden end-to-end check of dictation. Never the mic, never sound, never the user's files.
 *   npm run build && node scripts/e2e-dictation.mjs --dev [--theme=light] [--no-shots] [--only=r,c,l,w,p,q,s,k]  (p,q,s,k never start the real helper)
 *   (or npm run package, without --dev)
 * Two runs of the REAL app (temp HOME, scratch profile, FakeEngine brain):
 *  - real speech helper + `say -o` recordings fed through the test hook (Apple's real on-device recognizers and model):
 *    r = start, live partials, stop, text; c = cancel; l = the spoken list lands as a numbered list; w = the smart pass and its timing.
 *  - FakeDictation (scripts/lib/fake-dictation.mjs): p = permission denied shows the guide card and the grant carries on by itself,
 *    q = the prompt bar while the user dictates (nothing moves, the mic listens, x, Send, a menu), s = Settings shots, word list, k = the shortcut (Left Control alone does nothing, ⌥ Space held
 * talks).
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shots = !argv.includes('--no-shots')
const theme = arg('theme') ?? 'dark'
const only = arg('only')?.split(',')
const want = (s) => !only || only.includes(s)
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-dictation-'))
const shotDir = join(root, 'test-output', 'screenshots', 'dictation')
mkdirSync(shotDir, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const say = (name, text) => {
  const f = join(scratch, `${name}.aiff`)
  execFileSync('say', ['-o', f, text]) // writes a file, plays nothing
  return f
}
const real = ['r', 'c', 'l', 'w'].some(want)
const hello = real && say('hello', 'Hello from Helm. This is a dictation test.')
const list = real && say('list', 'first buy milk, second call Parker, third fix the login bug')
const long = real && say('long', 'okay so the update for the team is that the login page is finally working and the checkout still needs some work, and I would like to move the launch to the end of next month if everyone is happy with that plan.')

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

async function launch(label, extra) {
  const dir = join(scratch, label)
  mkdirSync(dir, { recursive: true })
  const home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
  const env = sanitizeEnv({ ...process.env })
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
  Object.assign(env, {
    HOME: home,
    HELM_HIDDEN: '1',
    HELM_SCALE: '2',
    HELM_FAKE_ENGINE: '1',
    HELM_USER_DATA: join(dir, 'userData'),
    HELM_ENV_FILE: join(dir, 'empty.env'),
    HELM_CHATS_DIR: join(dir, 'chats'),
    HELM_HOME: join(dir, 'Helm'),
    HELM_SKILLS_DIR: join(dir, 'skills'),
    HELM_CLAUDE_DIR: join(dir, 'claude'),
    HELM_WORKTREES_DIR: join(dir, 'worktrees'),
    HELM_AUTOMATIONS_OS: 'off',
    HELM_UPDATE_DELAY_MS: '600000000',
    ...extra
  })
  writeFileSync(env.HELM_ENV_FILE, '')
  guardRun(env, { scratch })
  const app = await _electron.launch({ frameRate: 60, ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await page.waitForSelector('[data-composer] textarea')
  if (theme !== 'dark') {
    await page.evaluate(async (t) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: t } })
    }, theme)
    await page.reload()
    await page.waitForSelector('[data-composer] textarea')
    await sleep(300)
  }
  return { app, page }
}

const value = (page) => page.$eval('[data-composer] textarea', (e) => e.value)
const log = (app) => app.evaluate(() => globalThis.__helmTest.dictationLog)
async function shot(app, name) {
  if (!shots) return
  await sleep(300)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `${name}${theme === 'dark' ? '' : `--${theme}`}.png`), Buffer.from(b64, 'base64'))
}
const waitLog = async (app, pred, ms = 15000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const l = await log(app)
    const hit = l.find(pred)
    if (hit) return hit
    await sleep(40)
  }
  return null
}
const clear = (page) => page.$eval('[data-composer] textarea', (e) => {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  set.call(e, '')
  e.dispatchEvent(new Event('input', { bubbles: true }))
})
const setFixture = (app, f) => app.evaluate((_e, file) => { globalThis.__helmTest.dictation.d.fixture = file }, f)
const fresh = (app) => app.evaluate(() => { globalThis.__helmTest.dictationLog.length = 0 })

const measured = {}

if (real) {
  const { app, page } = await launch('real', { HELM_DICTATION_FIXTURE: hello })
  await page.waitForSelector('[data-dictation-mic]')
  await shot(app, 'idle')

  if (want('r')) {
    await page.focus('[data-composer] textarea') // being in the message box warms the recognizer
    await sleep(4000)
    await fresh(app)
    await page.click('[data-dictation-mic]')
    const started = await waitLog(app, (e) => e.event === 'started')
    record('r', 'started from the mic button (fixture, no mic)', !!started)
    await page.waitForSelector('[data-dictation-chip]')
    const chip = await page.$eval('[data-dictation-chip]', (e) => e.textContent)
    record('r', 'the Listening chip shows', /Listening/.test(chip ?? ''), chip ?? '')
    const first = await waitLog(app, (e) => e.event === 'first')
    measured.firstWordsSinceSpeechOnsetMs = first?.sinceOnsetMs
    const t0 = Date.now()
    await page.waitForFunction(() => document.querySelector('[data-composer] textarea').value.length > 0, undefined, { timeout: 8000 })
    measured.partialToComposerMs = Date.now() - t0
    const levels = (await log(app)).filter((e) => e.event === 'level').map((e) => e.v)
    record('r', 'level meter gets real values', levels.length > 3 && new Set(levels).size > 2, `${levels.length} readings`)
    await sleep(600)
    await shot(app, 'listening')
    const partial = await value(page)
    record('r', 'live words in the composer before stopping', /hello/i.test(partial), JSON.stringify(partial))
    await waitLog(app, (e) => e.event === 'fixture-end')
    const stopAt = Date.now()
    await page.keyboard.press('Enter')
    const final = await waitLog(app, (e) => e.event === 'final')
    measured.stopToFinalHelperMs = final?.stopMs
    await page.waitForFunction(() => document.querySelector('[data-composer] textarea').value.includes('dictation test'), undefined, { timeout: 5000 })
    measured.stopToFinalInComposerMs = Date.now() - stopAt
    const text = await value(page)
    record('r', 'Enter stops; final text replaced the partial', /Helm\./.test(text) && /dictation test/.test(text) && !/Hello from hell/.test(text), JSON.stringify(text))
    record('r', 'nothing was sent (Enter only stopped)', await page.$$eval('[data-chat-message]', (m) => m.length === 0).catch(() => true))
    await clear(page)
  }

  if (want('c')) {
    await fresh(app)
    await page.keyboard.press('Tab').catch(() => {})
    await page.fill('[data-composer] textarea', 'Keep this. ')
    await page.$eval('[data-composer] textarea', (e) => e.setSelectionRange(e.value.length, e.value.length))
    await page.click('[data-dictation-mic]')
    await waitLog(app, (e) => e.event === 'partial' && (e.volatile || e.finalized.length))
    await sleep(200)
    const during = await value(page)
    await page.focus('[data-composer] textarea')
    await page.keyboard.press('Escape')
    await sleep(300)
    const after = await value(page)
    const finals = (await log(app)).filter((e) => e.event === 'final').length
    record('c', 'Esc cancels: dictated words go, the user\'s text stays', during.length > 'Keep this. '.length && after === 'Keep this. ' && finals === 0, JSON.stringify({ during, after }))
    await clear(page)
  }

  if (want('l')) {
    await setFixture(app, list)
    await fresh(app)
    await page.click('[data-dictation-mic]')
    await waitLog(app, (e) => e.event === 'fixture-end')
    await sleep(100)
    await page.focus('[data-composer] textarea')
    await page.keyboard.press('Enter')
    await waitLog(app, (e) => e.event === 'final')
    await sleep(150)
    const text = await value(page)
    record('l', 'the spoken list lands as a numbered list', /^1\. Buy milk\n2\. Call Parker\n3\. Fix the login b[ou]g$/.test(text), JSON.stringify(text))
    await shot(app, 'spoken-list')
    await clear(page)
  }

  if (want('w')) {
    await setFixture(app, long)
    await fresh(app)
    const avail = await page.evaluate(() => window.helm.dictation.status().then((s) => s.smart))
    record('w', "Apple's on-device model reported", ['available', 'off', 'not-ready', 'unsupported'].includes(avail), avail)
    await page.hover('[data-dictation-mic]') // warms the model like the user's mouse would
    await sleep(2500)
    await page.click('[data-dictation-mic]')
    await waitLog(app, (e) => e.event === 'fixture-end', 25000)
    const before = Date.now()
    await page.focus('[data-composer] textarea')
    await page.keyboard.press('Enter')
    await waitLog(app, (e) => e.event === 'final')
    await sleep(40)
    const instant = await value(page)
    measured.stage1VisibleAfterStopMs = Date.now() - before
    if (avail === 'available') {
      const smart = await waitLog(app, (e) => e.event === 'smart', 15000)
      measured.smartPassMs = smart?.ms
      measured.smartOk = smart?.ok ?? null
      measured.smartReason = smart?.reason ?? null
      await sleep(300)
      const after = await value(page)
      record('w', 'smart pass ran; text is either its accepted version or stage 1', after.length > 0 && (smart?.ok ? after !== '' : after === instant), JSON.stringify({ ok: smart?.ok, reason: smart?.reason, ms: smart?.ms }))
      console.log(`stage 1: ${instant}\nsmart:   ${after}`)
    } else record('w', 'smart pass skipped when unavailable (stage 1 stays)', instant.length > 0)
    await clear(page)
  }
  await app.close()
}

{
  const grant = join(scratch, 'grant')
  const { app, page } = await launch('fake', {
    HELM_DICTATION_HELPER: join(root, 'scripts/lib/fake-dictation.mjs'),
    HELM_DICTATION_FAKE_MIC: 'denied',
    HELM_DICTATION_FAKE_GRANT_FILE: grant,
    HELM_DICTATION_FAKE_SCRIPT: JSON.stringify([{ ms: 120, volatile: 'Hello' }, { ms: 300, finalized: ['Hello from Helm.'], volatile: '' }])
  })
  await page.waitForSelector('[data-dictation-mic]')

  if (want('p')) {
    await app.evaluate(() => {
      const opened = (globalThis.__opened = [])
      globalThis.__helmTest.dictation.d.openExternal = async (u) => void opened.push(u)
    })
    await page.click('[data-dictation-mic]')
    await page.waitForSelector('[data-dictation-card]')
    record('p', 'permission denied shows the guide card', true)
    await shot(app, 'permission-card')
    await page.click('[data-dictation-open-settings]')
    await sleep(100)
    const opened = await app.evaluate(() => globalThis.__opened)
    record('p', 'the button opens Privacy > Microphone (stubbed in this test)', opened.length === 1 && opened[0].includes('Privacy_Microphone'), opened[0] ?? '')
    await fresh(app)
    writeFileSync(grant, 'ok')
    const started = await waitLog(app, (e) => e.event === 'started', 5000)
    const gone = await page.waitForSelector('[data-dictation-card]', { state: 'detached', timeout: 4000 }).then(() => true, () => false)
    record('p', 'granting it closes the card and starts by itself', !!started && gone)
    await waitLog(app, (e) => e.event === 'partial' && e.finalized?.length)
    await page.focus('[data-composer] textarea')
    await page.keyboard.press('Enter')
    await waitLog(app, (e) => e.event === 'final')
    await sleep(100)
    await clear(page)
  } else writeFileSync(grant, 'ok')

  if (want('q')) {
    const state = () => page.$eval('[data-dictation-mic]', (e) => e.dataset.phase)
    const phase = (p) => page.waitForSelector(`[data-dictation-mic][data-phase="${p}"]`)
    /** Where every control of the bar is, and whether it can be seen. */
    const bar = () => page.$eval('[data-composer]', (c) => JSON.stringify([c, c.querySelector('textarea'), ...c.querySelectorAll('button:not([data-dictation-cancel])')].map((e) => {
      const r = e.getBoundingClientRect()
      const s = getComputedStyle(e)
      return [e.matches('[data-dictation-mic]') ? 'mic' : e.ariaLabel, r.x, r.y, r.width, r.height, s.visibility, s.opacity]
    })))
    /** Every painted frame: each word's place and how clear it is, by the element that draws it. */
    const watch = () => page.evaluate(() => {
      const w = (globalThis.__words = { on: true, at: new Map(), moved: [], dimmer: [], seen: 0 })
      const frame = () => {
        for (const e of document.querySelectorAll('[data-dictation-transcript] .word-reveal')) {
          const r = e.getBoundingClientRect()
          const now = { x: r.x, y: r.y, o: Number(getComputedStyle(e).opacity) }
          const was = w.at.get(e)
          if (!was) w.seen++
          else {
            if (Math.abs(was.x - now.x) > 0.1 || Math.abs(was.y - now.y) > 0.1) w.moved.push(e.textContent)
            if (now.o < was.o) w.dimmer.push(e.textContent)
          }
          w.at.set(e, now)
        }
        if (w.on) requestAnimationFrame(frame)
      }
      requestAnimationFrame(frame)
    })
    const idle = await bar()
    await watch()
    await fresh(app)
    await page.click('[data-dictation-mic]')
    await phase('listening')
    record('q', 'listening: no control moved, hid or changed size', (await bar()) === idle)
    record('q', 'the mic says it listens', /Listening/.test(await page.textContent('[data-dictation-chip]')))
    await waitLog(app, (e) => e.event === 'partial' && e.finalized?.length)
    await sleep(350)
    record('q', 'words arrived: still nothing in the bar moved', (await bar()) === idle)
    await shot(app, 'listening')
    await page.click('[data-dictation-mic]')
    await phase('idle')
    await sleep(450)
    const words = await page.evaluate(() => { __words.on = false; return { ...__words, at: undefined } })
    record('q', 'words only fade in: none moved, none got dimmer', words.seen > 2 && !words.moved.length && !words.dimmer.length, JSON.stringify(words))
    record('q', 'a click on the listening mic finishes', (await value(page)) === 'Hello from Helm.', await value(page))
    record('q', 'the bar is as it was', (await bar()) === idle)

    await page.fill('[data-composer] textarea', 'Keep this.')
    await page.click('[data-dictation-mic]')
    await phase('listening')
    await page.waitForFunction(() => document.querySelector('[data-composer] textarea').value.includes('Hello from'))
    await page.click('[data-dictation-cancel]')
    const ghost = await page.$eval('[data-dictation-ghost]', (e) => e.lastChild.textContent).catch(() => null)
    record('q', 'the tiny x cancels; the words fade out, the user\'s own stay', (await value(page)) === 'Keep this.' && /Hello/.test(ghost ?? ''), JSON.stringify({ ghost, text: await value(page) }))

    await page.click('[data-dictation-mic]')
    await phase('listening')
    await page.click('[data-composer-model]')
    await page.waitForSelector('[role="menu"], [role="dialog"]')
    await page.keyboard.press('Escape')
    await page.waitForSelector('[role="menu"], [role="dialog"]', { state: 'detached' })
    record('q', 'the model menu works while the user dictates, and Esc only closes it', (await state()) === 'listening')
    await page.waitForFunction(() => document.querySelector('[data-composer] textarea').value.includes('Hello from'))
    await page.click('[data-composer] [aria-label="Send"]')
    await page.waitForSelector('[data-user-message]')
    const sent = await page.textContent('[data-user-message]')
    record('q', 'Send while the user dictates finishes first, then sends all of it', /Keep this\. Hello from Helm\./.test(sent), JSON.stringify(sent))
  }

  if (want('k')) {
    await page.focus('[data-composer] textarea')
    await fresh(app)
    await page.keyboard.down('Control')
    await sleep(350)
    await page.keyboard.up('Control')
    await sleep(100)
    record('k', 'Left Control alone never starts dictation (Sepot)', (await log(app)).filter((e) => e.event === 'started').length === 0)
    await page.keyboard.press('Control+Control').catch(() => {})
    await sleep(100)
    await fresh(app)
    await page.keyboard.down('Alt')
    await page.keyboard.down('Space')
    const started = await waitLog(app, (e) => e.event === 'started', 3000)
    await sleep(420)
    const text = await value(page)
    await page.keyboard.up('Space')
    await page.keyboard.up('Alt')
    const final = await waitLog(app, (e) => e.event === 'final', 3000)
    await sleep(120)
    record('k', 'holding Option+Space talks, letting go stops', !!started && !!final, JSON.stringify(text))
    record('k', 'no stray character typed by the shortcut', !/\s/.test((await value(page)).slice(0, 1)), JSON.stringify(await value(page)))
    await clear(page)
    await fresh(app)
    await page.keyboard.down('Alt')
    await page.keyboard.down('Space')
    await sleep(40)
    await page.keyboard.up('Space')
    await page.keyboard.up('Alt')
    await sleep(250)
    record('k', 'a quick tap cancels instead of writing', (await value(page)) === '')
  }

  if (want('s')) {
    await page.focus('[data-composer] textarea')
    await page.keyboard.press('Meta+,')
    await page.waitForSelector('[aria-label="Settings"]')
    await page.click('nav >> text=Dictation').catch(async () => page.click('text=Dictation'))
    await page.waitForSelector('[data-dictation-perm="mic"]')
    await sleep(300)
    await page.fill('[aria-label="What the mic writes"]', 'hello')
    await page.fill('[aria-label="What it should be"]', 'Howdy')
    await page.click('[data-dictation-add-word] button')
    await sleep(200)
    await shot(app, 'settings')
    await page.waitForSelector('[data-dictation-remove-word="hello"]')
    record('s', 'a word is added to the list', true)
    await page.click('text=Keyboard shortcuts')
    await page.waitForSelector('[data-dictation-key]')
    const caps = await page.$eval('[data-dictation-key]', (e) => e.textContent)
    record('s', 'the shortcut is shown in Settings', /⌥\s*Space/.test(caps ?? ''), caps ?? '')
    await page.click('[data-dictation-change-key]')
    await page.keyboard.press('Control')
    await page.keyboard.press('Meta+KeyD')
    await sleep(100)
    const stillWhy = await page.$eval('[data-setting="dictation-hold-key"]', (e) => e.textContent)
    record('s', 'a taken key is refused with a reason', /already uses/.test(stillWhy ?? ''), stillWhy ?? '')
    await page.keyboard.press('Control+Alt+KeyM')
    await sleep(100)
    const caps2 = await page.$eval('[data-dictation-key]', (e) => e.textContent)
    record('s', 'the shortcut can be changed', /⌃\s*⌥\s*M/.test(caps2 ?? ''), caps2 ?? '')
    await shot(app, 'shortcuts')
    await page.keyboard.press('Escape')
    await sleep(150)
    await page.keyboard.press('Escape')
    await page.waitForSelector('[data-composer] textarea')
    await fresh(app)
    await page.click('[data-dictation-mic]')
    await waitLog(app, (e) => e.event === 'partial' && e.finalized?.length)
    await page.focus('[data-composer] textarea')
    await page.keyboard.press('Enter')
    await waitLog(app, (e) => e.event === 'final')
    await sleep(120)
    const v = await value(page)
    record('s', 'the user\'s word list fixes the dictated text', v === 'Howdy from Helm.', JSON.stringify(v))
    await clear(page)
  }
  await app.close()
}

console.log('\nmeasured:', JSON.stringify(measured))
writeFileSync(join(root, 'test-output', `dictation-e2e-${theme}.json`), JSON.stringify({ results, measured }, null, 1))
const failed = results.filter((r) => !r.pass)
console.log(`${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
