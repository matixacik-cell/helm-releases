#!/usr/bin/env node
/**
 * Hidden end-to-end check of the Classic live activity view on the REAL
 * app, FakeEngine (no AI usage), scratch profile / chats / ~/Helm:
 *
 *   npm run package && npm run e2e:live-activity    (dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-live-activity.mjs --dev [--theme=light] [--no-shots]
 *
 * The bottom line (never bare Thinking, the word changes, seconds tick, tokens, waiting on an
 * OK), narration, code cards live with the right counts, older ones fold, Show all, the
 * roll-up line opens, a secret file shows no contents, the island card's big line is the live
 * line and not the prompt, seconds tick only while it is open, Find in chat skips the code.
 * Shots to test-output/screenshots/live-activity/. Never on screen, never the user's real profile.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const mod = process.platform === 'win32' ? 'Control' : 'Meta'
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shots = !argv.includes('--no-shots')
const theme = arg('theme') ?? 'dark'
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-live-'))
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'live-activity')
mkdirSync(shotDir, { recursive: true })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: process.argv.includes('--no-shots') ? '1' : '2',
  HELM_FAKE_ENGINE: '1',
  HELM_ISLAND_NOTCH: '185x32',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_HOME: join(out, 'Helm'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000'
})
writeFileSync(env.HELM_ENV_FILE, '')
guardRun(env, { scratch: out })
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
if (process.argv.includes('--no-shots')) {
  // No pictures wanted: nothing is painted, which keeps this long run far lighter (it once reached 5 GB).
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.stopPainting())
}
page.setDefaultTimeout(15_000)

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const suffix = theme === 'dark' ? '' : `--${theme}`
const box = () => page.locator('textarea[aria-label="Message"]')
const send = async (text) => {
  await box().fill(text)
  await page.locator('button[aria-label="Send"]').click()
}
const newTask = async () => {
  await page.keyboard.press(`${mod}+n`)
  await box().waitFor()
}
const saveSettings = (patch) =>
  sleep(320).then(() =>
    page.evaluate(async (patch) => {
      const s = await window.helm.settings.get()
      const next = { ...s }
      for (const [k, v] of Object.entries(patch)) next[k] = { ...s[k], ...v }
      await window.helm.settings.save(next)
    }, patch)
  )
const appShot = async (name) => {
  if (!shots) return
  await sleep(350)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `${name}${suffix}.png`), Buffer.from(b64, 'base64'))
}
const card = (file) => page.locator(`[data-code-card="${file}"]`).first()
const cardOpen = (file) => card(file).getAttribute('data-open')
const lineRows = (file) => card(file).locator('[data-code-lines] .min-w-max').count()
const text = async (loc) => ((await loc.textContent().catch(() => '')) ?? '').trim()

const islandTest = (fn, a) => app.evaluate((_e, [src, a]) => new Function('t', 'a', `return (${src})(t, a)`)(globalThis.__helmTest.island.test, a), [fn.toString(), a])
const wins = () => islandTest((t) => t.windows())
async function islandPage() {
  for (let i = 0; i < 200; i++) {
    const p = app.windows().find((w) => w.url().includes('island.html') && !w.isClosed())
    if (p && (await p.locator('[data-island]').count())) return p
    await sleep(25)
  }
  return null
}
const pointerAt = async (ip, x, y) => {
  const b = (await wins())[0].bounds
  await islandTest((t, p) => t.setCursor(p), { x: b.x + x, y: b.y + y })
  await ip.mouse.move(x, y)
}
const pointerAway = async (ip) => {
  const w = (await wins())[0]
  await islandTest((t, p) => t.setCursor(p), { x: w.bounds.x + w.bounds.width / 2, y: w.bounds.y + w.bounds.height + 80 })
  await ip.evaluate(() => document.documentElement.dispatchEvent(new MouseEvent('mouseleave')))
}
/** The island's own pixels over a plain strip, so the shot reads like the top of the user's screen. */
async function islandShot(name, ip) {
  if (!shots) return
  await sleep(420)
  const visible = await ip.evaluate(() => document.querySelector('[data-island-shape]').getBoundingClientRect().bottom)
  const b64 = await app.evaluate(
    async ({ nativeImage }, [dark, visible]) => {
      const t = globalThis.__helmTest.island.test
      const w = t.windows()[0]
      const png = await t.capture()
      if (!w || !png) return null
      const img = nativeImage.createFromBuffer(Buffer.from(png, 'base64'))
      const { width: iw, height: fullH } = img.getSize()
      const src = img.toBitmap()
      const scale = iw / w.bounds.width
      const ih = Math.min(fullH, Math.ceil((visible + 2) * scale))
      const pad = Math.round(150 * scale)
      const W = iw + 2 * pad
      const H = ih + Math.round(36 * scale)
      const buf = Buffer.alloc(W * H * 4)
      const desk = dark ? [0x3a, 0x33, 0x2c] : [0xe6, 0xdc, 0xd2]
      for (let i = 0; i < W * H; i++) {
        buf[i * 4] = desk[0]
        buf[i * 4 + 1] = desk[1]
        buf[i * 4 + 2] = desk[2]
        buf[i * 4 + 3] = 255
      }
      for (let y = 0; y < ih; y++)
        for (let x = 0; x < iw; x++) {
          const s = (y * iw + x) * 4
          const a = src[s + 3] / 255
          if (a === 0) continue
          const d = (y * W + x + pad) * 4
          for (let k = 0; k < 3; k++) buf[d + k] = Math.min(255, Math.round(src[s + k] + buf[d + k] * (1 - a)))
        }
      return nativeImage.createFromBitmap(buf, { width: W, height: H }).toPNG().toString('base64')
    },
    [theme === 'dark', visible]
  )
  if (b64) writeFileSync(join(shotDir, `${name}${suffix}.png`), Buffer.from(b64, 'base64'))
}

try {
  await box().waitFor()
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.getURL().includes('island.html')) w.setContentSize(1440, 900)
  })
  await saveSettings({ appearance: { theme, layout: 'classic' }, island: { enabled: true } })
  // The window reads its settings when it loads: the island bridge only publishes once it knows it is on.
  await page.reload()
  await box().waitFor()
  const ip = await islandPage()
  record('i', 'the island is on', !!ip)
  ip.setDefaultTimeout(5000)

  // Every 100 ms: what the bottom line says.
  await send('Add a sun and moon toggle, show live activity, keep it running')
  await page.locator('[data-live-line]').waitFor()
  await page.evaluate(() => {
    window.__live = []
    window.__liveTimer = setInterval(() => {
      const d = document.querySelector('[data-live-line]')?.dataset
      if (d) window.__live.push({ word: d.word, doing: d.doing, secs: Number(d.secs) })
    }, 100)
  })

  record('b', 'the bottom line opens with "Reading your message"', (await page.locator('[data-live-line]').getAttribute('data-doing')) === 'Reading your message')
  const lineText = await text(page.locator('[data-live-line]'))
  record('b', 'the word ends in … and the old labels are gone', /ing…/.test(lineText) && !/Considering alternatives|Thinking\.\.\./.test(lineText), lineText)

  await page.getByText('Now reading how the header is built').waitFor()
  record('n', 'Tinihero says what it is about to do, as normal chat text', true)

  // Live code cards. Polled, so "older ones fold" is seen as it happens.
  await card('Header.tsx').waitFor()
  await card('Header.tsx').locator('[data-code-lines]').waitFor()
  record('c', 'an edit shows a code card while the step is still running', (await card('Header.tsx').getAttribute('data-step')) === 'running')
  const skill = page.locator('[data-skill-row="taste"]').first()
  record('k', 'reading a skill is its own row: a still green dot and "Used the taste skill"', (await text(skill)) === 'Used the taste skill' && (await skill.locator('[data-skill-dot]').count()) === 1 && (await page.locator('[data-rollup] [data-skill-row]').count()) === 0, await text(skill))
  const rollText = await text(page.locator('[data-rollup]').first())
  record('r', 'finished reads, searches and commands roll into one line', rollText === 'Read 2 files, searched 1 time, ran 1 command', rollText)
  record('r', 'no "Running · 48s" header', !(await page.locator('[data-chat-content]').textContent()).includes('Running ·'))

  await page.locator('[data-code-card="ThemeToggle.tsx"]').waitFor()
  await page.waitForFunction(() => document.querySelector('[data-code-card="Header.tsx"]')?.dataset.step === 'ok')
  const row = await text(card('Header.tsx').locator('button').first())
  record('c', 'the row reads "Updated Header.tsx +2 -1"', row === 'Updated Header.tsx+2 -1' || row === 'Updated Header.tsx +2 -1', row)
  record('c', 'an older card folds when a newer one arrives', (await cardOpen('Header.tsx')) === 'false')
  record('c', 'the newest card is open', (await cardOpen('ThemeToggle.tsx')) === 'true')

  await page.locator('[data-code-card=".env.local"]').waitFor()
  await page.locator('[data-code-card="globals.css"] [data-code-lines]').waitFor()
  await page.waitForFunction(() => document.querySelector('[data-code-card="globals.css"]')?.dataset.step === 'ok')
  const secret = card('.env.local')
  record('s', 'a secret file shows its row and counts', (await text(secret)).includes('.env.local') && (await text(secret)).includes('+2') && (await secret.locator('[data-code-secret]').count()) === 1, await text(secret))
  record('s', 'and never its contents', (await secret.locator('[data-code-lines]').count()) === 0 && !(await page.locator('body').textContent()).includes('SECRET_THEME_KEY'))

  // Reopen the folded card: real line numbers and red and green lines.
  await card('Header.tsx').locator('button').first().click()
  await card('Header.tsx').locator('[data-code-lines]').waitFor()
  await sleep(320)
  const lines = await card('Header.tsx').locator('[data-code-lines]').innerText()
  record('c', 'a click reopens it, with real line numbers', (await cardOpen('Header.tsx')) === 'true' && /\b41\b/.test(lines) && lines.includes('<ThemeToggle />'), lines.split('\n').slice(0, 3).join(' | '))
  const greens = await card('Header.tsx').locator('[data-code-lines] .bg-diff-add\\/\\[0\\.16\\]').count()
  const reds = await card('Header.tsx').locator('[data-code-lines] .bg-diff-del\\/\\[0\\.14\\]').count()
  record('c', 'green and red lines match the counts', greens === 2 && reds === 1, `${greens} green, ${reds} red`)
  await card('Header.tsx').locator('button').first().click()
  await sleep(300)

  // Show all on the long new file.
  await card('ThemeToggle.tsx').locator('button').first().click()
  await card('ThemeToggle.tsx').locator('[data-code-lines]').waitFor()
  await sleep(320)
  const shown = await lineRows('ThemeToggle.tsx')
  record('c', 'a long card stops at 12 lines', shown === 12, `${shown} lines`)
  await card('ThemeToggle.tsx').locator('[data-show-all-lines]').click()
  await sleep(100)
  const all = await lineRows('ThemeToggle.tsx')
  record('c', 'Show all shows the whole new file, all green', all === 31 && (await card('ThemeToggle.tsx').locator('[data-code-lines] .bg-diff-add\\/\\[0\\.16\\]').count()) === 31, `${all} lines`)
  await card('ThemeToggle.tsx').locator('button').first().click()
  await sleep(300)

  // The running command, the tokens.
  await page.locator('[data-live-command]').waitFor()
  await page.waitForFunction(() => /npm test/.test(document.querySelector('[data-live-command]')?.textContent ?? ''))
  record('r', 'the running step shows its real command dim under it', (await text(page.locator('[data-live-command]'))) === '$ npm test -- --reporter=dot src/components')
  const stepRow = await text(page.locator('[data-live-step]'))
  record('r', 'and a timer', /·\s*\d+s/.test(stepRow), stepRow)
  const still = await page.evaluate(() => {
    const circle = document.querySelector('[data-live-step] [data-running-circle]')
    const moving = [...document.querySelectorAll('[data-chat-content] *')].filter((el) => getComputedStyle(el).animationIterationCount === 'infinite' && getComputedStyle(el).animationName !== 'none' && getComputedStyle(el).animationPlayState === 'running')
    return { circle: !!circle, circleMoves: circle ? getComputedStyle(circle).animationName !== 'none' : null, loops: [...new Set(moving.map((el) => getComputedStyle(el).animationName))] }
  })
  record('r', 'the running step shows a still circle and the bottom line shimmers', still.circle && still.circleMoves === false && still.loops.join() === 'helm-activity-sweep', JSON.stringify(still))
  await page.locator('[data-live-meta]').filter({ hasText: 'tokens' }).waitFor()
  const meta = await text(page.locator('[data-live-meta]'))
  record('b', 'real tokens show, from the brain', /3\.6k tokens/.test(meta), meta)
  record('b', 'Details is still reachable', (await page.locator('[data-live-line] [data-open-monitor]').count()) === 1)
  await page.evaluate(() => document.querySelector('[data-chat-scroller]').scrollTo({ top: 1e6 }))
  await sleep(200)
  await appShot('chat-mid-turn')

  // Rolled-up line opens.
  await page.locator('[data-rollup] button').first().click()
  await sleep(320)
  const opened = await page.locator('[data-rollup]').first().locator('[data-step]').count()
  record('r', 'the roll-up line opens the list', opened === 4, `${opened} steps`)
  await appShot('chat-rollup-open')
  await page.locator('[data-rollup] button').first().click()
  await sleep(300)

  // The word changes: wait out the longest word (12 s from the start).
  await sleep(14_000)
  const live = await page.evaluate(() => {
    clearInterval(window.__liveTimer)
    return window.__live
  })
  const words = [...new Set(live.map((s) => s.word))]
  const secs = live.map((s) => s.secs)
  record('b', 'the funny word changes', words.length >= 2, words.join(', '))
  record('b', 'the seconds tick', Math.max(...secs) - Math.min(...secs) >= 10, `${Math.min(...secs)}..${Math.max(...secs)}`)
  const doings = [...new Set(live.map((s) => s.doing))]
  record('b', 'it never reads bare Thinking', !doings.some((d) => /^thinking\b/i.test(d)), doings.join(' | '))
  record('k', 'while the skill is read the bottom line says "Reading the taste skill", never SKILL.md', doings.includes('Reading the taste skill') && !doings.some((d) => /SKILL\.md/.test(d)))

  // The island's hover card.
  const w = (await wins())[0]
  await pointerAt(ip, w.bounds.width / 2 - 185 / 2 - 30, 14)
  await ip.waitForFunction(() => document.querySelector('[data-island]')?.dataset.expanded === 'true', null, { timeout: 3000 })
  await sleep(450)
  const liveRow = ip.locator('[data-island-row][data-status="working"]').first()
  if ((await liveRow.locator('[data-island-live]').count()) === 0) console.log('ISLAND BODY', (await ip.locator('[data-island-body]').evaluate((e) => e.outerHTML)).slice(0, 1500))
  const head = await text(liveRow.locator('[data-island-live]'))
  const prompt = 'Add a sun and moon toggle'
  record('l', "the card's big line is the live line, not the prompt", /ing…/.test(head) && head.includes('Running the tests') && !head.includes(prompt), head)
  // One word clock, but each redraws on its own second: at a change they may differ for a moment.
  let chatWord, islandWord
  for (let i = 0; i < 15; i++) {
    chatWord = await page.locator('[data-live-line]').getAttribute('data-word')
    islandWord = await liveRow.locator('[data-island-word]').getAttribute('data-island-word').catch(() => null)
    if (chatWord === islandWord) break
    await sleep(100)
  }
  record('l', 'the same funny word as the chat', chatWord === islandWord, `${chatWord} / ${islandWord}`)
  record('l', 'under it, the last thing Tinihero said', (await text(liveRow.locator('[data-island-said]'))) === 'Now running the tests to be sure nothing broke.')
  const chatTitle = await page.locator('[data-chat-row] button[aria-current="page"]').getAttribute('title')
  record('l', 'the task title drops to the small line', !!chatTitle && (await text(liveRow.locator('[data-island-step]'))).includes(chatTitle))
  const before = await text(liveRow.locator('[data-island-live-secs]'))
  await sleep(2300)
  const after = await text(liveRow.locator('[data-island-live-secs]'))
  record('l', 'the seconds tick while it is open', before !== after, `${before} -> ${after}`)
  record('l', 'the pill still says Working', (await text(ip.locator('[data-island-status="working"]'))).includes('Working'))
  await islandShot('island-hover', ip)
  await pointerAway(ip)
  await ip.waitForFunction(() => document.querySelector('[data-island]')?.dataset.expanded === 'false', null, { timeout: 2000 })
  await sleep(500)
  const folded1 = await text(liveRow.locator('[data-island-live-secs]'))
  await sleep(2300)
  const folded2 = await text(liveRow.locator('[data-island-live-secs]'))
  record('l', 'and do not tick once it is folded', folded1 === folded2, `${folded1} -> ${folded2}`)

  // Find in chat: the rows are searched, the code is not.
  await page.keyboard.press(`${mod}+f`)
  await page.locator('[data-find-input]').fill('size="small"')
  await sleep(350)
  const none = await text(page.locator('[data-find-count]'))
  record('f', 'words only in the code are not counted', !/\bof\b/.test(none), none || '(none)')
  await page.locator('[data-find-input]').fill('Header.tsx')
  await page.waitForFunction(() => /\bof\b/.test(document.querySelector('[data-find-count]')?.textContent ?? ''))
  const hits = await text(page.locator('[data-find-count]'))
  record('f', 'the rows are counted: Read + Updated', /of 2\b/.test(hits), hits)
  await page.keyboard.press('Escape')
  await sleep(200)

  await page.locator('button[aria-label="Stop"]').click()
  await page.waitForFunction(() => !document.querySelector('button[aria-label="Stop"]'), null, { timeout: 15_000 })

  // A turn that finishes: its steps stay as the user watched them. The next time the chat opens they are folded, and
  // opening a group shows the code.
  await newTask()
  await send('Same again, show live activity')
  await page.getByText('Done. The sun and moon button now sits').waitFor({ timeout: 30_000 })
  await page.waitForFunction(() => !document.querySelector('button[aria-label="Stop"]'), null, { timeout: 15_000 })
  await sleep(400)
  record('e', 'the line goes when the turn ends', (await page.locator('[data-live-line]').count()) === 0)
  record('e', 'the steps the user watched do not fold under the user\'s eyes', (await page.locator('[data-tool-group="live"]').count()) >= 2 && (await page.locator('[data-tool-group="done"]').count()) === 0)
  await sleep(600)
  const chatId = await page.locator('[data-chat-id]').first().getAttribute('data-chat-id')
  await page.reload()
  await box().waitFor()
  if (!(await page.locator(`[data-chat-id="${chatId}"]`).count())) await page.locator(`[data-chat-row="${chatId}"] button`).first().click()
  const groups = page.locator('[data-tool-group="done"]')
  await groups.first().waitFor()
  const n = await groups.count()
  record('e', 'opened again, every group is folded to its summary', n >= 2 && (await page.locator('[data-code-lines]').count()) === 0, `${n} groups`)
  const summaries = await groups.locator(':scope > div > button').allTextContents()
  record('k', 'the finished summary names the skill', summaries.some((t) => t.trim() === 'Used the taste skill, read 2 files, searched 1 time, ran 1 command'), summaries.join(' | '))
  const withCode = groups.filter({ hasText: 'Ran 4 tools' }).first()
  await withCode.locator('button').first().click()
  await sleep(350)
  record('e', 'opening one shows everything, code included', (await withCode.locator('[data-code-card]').count()) === 4 && (await withCode.locator('[data-code-lines]').count()) === 3)
  await appShot('chat-finished-open')

  // Waiting on the user's OK.
  await saveSettings({ general: { defaultAccess: 'ask' } })
  await page.reload()
  await box().waitFor()
  await newTask()
  await send('Fix the build, ask before you run the tests')
  await page.locator('[data-live-line]').filter({ hasText: 'Waiting for your OK' }).waitFor()
  record('w', 'while an approval waits, the bottom line says so', (await page.locator('[data-live-line]').getAttribute('data-word')) === '')
  await page.locator('button[aria-label="Stop"]').click()
  await page.waitForFunction(() => !document.querySelector('button[aria-label="Stop"]'), null, { timeout: 15_000 })
} catch (err) {
  record('!', 'unexpected error', false, err instanceof Error ? err.stack : String(err))
} finally {
  await app.close().catch(() => undefined)
}

const failed = results.filter((r) => !r.pass)
writeFileSync(join(shotDir, `results${suffix}.json`), JSON.stringify({ results }, null, 2))
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
