#!/usr/bin/env node
/**
 * Hidden end-to-end check of select-and-ask on the
 * REAL app, FakeEngine (no AI usage), scratch profile / chats / ~/Helm:
 *
 *   npm run package && node scripts/e2e-select-ask.mjs     (dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-select-ask.mjs --dev [--theme=light] [--no-shots]
 *
 * Steps: a reply comes in; dragging over words in it shows the bar (Copy + Ask)
 * just above the selection, in the accent selection tint; Copy copies (test
 * sink, never the user's clipboard) and says Copied; Escape, a click elsewhere and a
 * scroll hide it; a keyboard-style selection shows it after it settles; a
 * selection over two messages gets Copy only; text in the composer never gets
 * it; Ask puts a quote chip in the composer (focus there), a second Ask stacks,
 * x removes one; Send -> the fake brain receives "> quote" before the user's text and
 * the user's bubble shows the quote. Shots to test-output/screenshots/select-ask/.
 * Never on screen (HELM_HIDDEN), never the user's real profile.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shots = !argv.includes('--no-shots')
const theme = arg('theme') ?? 'dark'
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-select-'))
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'select-ask')
mkdirSync(shotDir, { recursive: true })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_FAKE_ENGINE: '1',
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
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(15_000)

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function shot(name) {
  if (!shots) return
  await sleep(350)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `${name}${theme === 'dark' ? '' : `--${theme}`}.png`), Buffer.from(b64, 'base64'))
}
const box = () => page.locator('textarea[aria-label="Message"]')
const bar = () => page.locator('[data-selection-bar]')
const barShown = async () => (await bar().count()) === 1

/** Window rects of `phrase` inside the last element matching `sel` (in the chat). */
const phraseBox = (sel, phrase) =>
  page.evaluate(
    ([sel, phrase]) => {
      const host = [...document.querySelectorAll(sel)].at(-1)
      if (!host) return null
      const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const i = n.data.indexOf(phrase)
        if (i < 0) continue
        const r = document.createRange()
        r.setStart(n, i)
        r.setEnd(n, i + phrase.length)
        const rects = [...r.getClientRects()]
        const a = rects[0]
        const b = rects.at(-1)
        return { x0: a.left + 1, y0: a.top + a.height / 2, x1: b.right - 1, y1: b.top + b.height / 2, top: a.top }
      }
      return null
    },
    [sel, phrase]
  )
/** A real mouse drag over the phrase. */
async function drag(sel, phrase) {
  // Pressing inside a selection starts a text drag (the browser's own), so start from nothing selected.
  await page.evaluate(() => window.getSelection().removeAllRanges())
  await sleep(50)
  const b = await phraseBox(sel, phrase)
  if (!b) throw new Error(`phrase not found: ${phrase}`)
  await page.mouse.move(b.x0, b.y0)
  await page.mouse.down()
  await page.mouse.move((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, { steps: 4 })
  await page.mouse.move(b.x1, b.y1, { steps: 4 })
  await page.mouse.up()
  await sleep(120)
  return b
}
/** A selection made without the mouse (what Shift+arrows ends with), across start/end elements. */
const selectRange = (startSel, startPhrase, endSel, endPhrase) =>
  page.evaluate(
    ([startSel, startPhrase, endSel, endPhrase]) => {
      const find = (sel, phrase) => {
        const host = [...document.querySelectorAll(sel)].at(-1)
        const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const i = n.data.indexOf(phrase)
          if (i >= 0) return [n, i]
        }
        throw new Error(`not found: ${phrase}`)
      }
      ;(document.activeElement instanceof HTMLElement) && document.activeElement.blur()
      const [a, i] = find(startSel, startPhrase)
      const [b, j] = find(endSel, endPhrase)
      const r = document.createRange()
      r.setStart(a, i)
      r.setEnd(b, j + endPhrase.length)
      const s = window.getSelection()
      s.removeAllRanges()
      s.addRange(r)
      return s.toString()
    },
    [startSel, startPhrase, endSel, endPhrase]
  )

const REPLY = '[data-chat-scroller] .md'
const PHRASE = 'the whole site switches between light and dark'

try {
  await box().waitFor()
  if (theme !== 'dark') {
    await page.evaluate(async (theme) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme } })
    }, theme)
    await page.reload()
    await box().waitFor()
  }
  // Every message the fake brain receives, straight from the main process.
  await app.evaluate(() => {
    const cm = globalThis.__helmTest.chats
    const sent = (globalThis.__selectAskSent = [])
    const orig = cm.send.bind(cm)
    cm.send = (chatId, message) => (sent.push(message?.text ?? ''), orig(chatId, message))
  })

  // ------------------------------------------------------------ a reply to select in
  await box().fill('Add a dark mode toggle to the site')
  await page.locator('button[aria-label="Send"]').click()
  await page.waitForFunction((p) => [...document.querySelectorAll('[data-chat-scroller] .md')].some((m) => m.textContent.includes(p)), PHRASE, { timeout: 30_000 })
  await page.locator('button[aria-label="Send"]').waitFor()
  await page.waitForFunction(() => !document.querySelector('button[aria-label="Stop"]'), null, { timeout: 30_000 })
  await sleep(500)

  // ------------------------------------------------------------ the bar
  record('bar', 'nothing selected: no bar', !(await barShown()))
  const b = await drag(REPLY, PHRASE)
  await bar().waitFor({ timeout: 2000 }).catch(() => undefined)
  const selected = await page.evaluate(() => window.getSelection().toString())
  record('bar', 'dragging over words in a reply shows the bar', await barShown(), JSON.stringify(selected))
  const labels = await page.locator('[data-selection-bar] button').allTextContents()
  record('bar', 'two buttons: Copy and Ask', labels.join('|') === 'Copy|Ask', labels.join('|'))
  const pos = await bar().evaluate((el) => el.getBoundingClientRect().toJSON())
  record('bar', 'it sits just above the selection', pos.bottom <= b.top && b.top - pos.bottom < 16, `bar bottom ${Math.round(pos.bottom)}, selection top ${Math.round(b.top)}`)
  const tint = await page.evaluate(() => {
    const el = [...document.querySelectorAll('[data-chat-scroller] .md p')].at(-1)
    const want = getComputedStyle(document.documentElement).getPropertyValue('--color-select').trim()
    return { got: getComputedStyle(el, '::selection').backgroundColor, want }
  })
  record('bar', 'the selection uses the accent tint token (--color-select)', tint.want !== '' && /^rgba?\(/.test(tint.got) && !/^rgba\(0, 0, 0, 0\)$/.test(tint.got), `${tint.got} (token ${tint.want})`)
  await shot('bar')

  // Copy: into the test sink (never the user's clipboard), "Copied".
  await page.locator('[data-selection-action="copy"]').click()
  await sleep(150)
  const copied = await app.evaluate(() => globalThis.__helmTest.testSink.clipboard.at(-1))
  record('copy', 'Copy copies the selected text', copied === PHRASE, JSON.stringify(copied))
  record('copy', 'the button says Copied', ((await page.locator('[data-selection-action="copy"]').textContent()) ?? '').includes('Copied'))
  record('copy', 'the selection stays after Copy', (await page.evaluate(() => window.getSelection().toString())) === PHRASE)

  // Escape, a click elsewhere, a scroll: gone.
  await drag(REPLY, PHRASE)
  await bar().waitFor({ timeout: 2000 })
  await page.keyboard.press('Escape')
  await sleep(100)
  record('hide', 'Escape hides the bar', !(await barShown()))
  await drag(REPLY, PHRASE)
  await bar().waitFor({ timeout: 2000 })
  await page.mouse.click(30, 30)
  await sleep(150)
  record('hide', 'a click elsewhere hides it', !(await barShown()))
  await drag(REPLY, PHRASE)
  await bar().waitFor({ timeout: 2000 })
  await page.locator('[data-chat-scroller]').dispatchEvent('scroll')
  await sleep(100)
  record('hide', 'scrolling the chat hides it', !(await barShown()))

  // Keyboard-style selection: shows once it has settled (~150 ms), not before.
  await page.mouse.click(30, 30)
  await sleep(100)
  await selectRange(REPLY, 'the whole site', REPLY, 'the whole site')
  await sleep(40)
  const early = await barShown()
  await sleep(300)
  record('keys', 'a keyboard selection shows the bar after it settles', !early && (await barShown()), `at 40 ms: ${early}`)
  await page.keyboard.press('Escape')

  // Two messages: Copy only.
  await selectRange('[data-chat-text]', 'Add a dark', REPLY, 'whole site')
  await sleep(350)
  const twoLabels = await page.locator('[data-selection-bar] button').allTextContents()
  record('two', 'a selection over two messages gets Copy only', twoLabels.join('|') === 'Copy', twoLabels.join('|'))
  await page.keyboard.press('Escape')

  // The composer's own text never gets the bar.
  await box().fill('some text in the composer')
  await box().evaluate((el) => (el.focus(), el.setSelectionRange(0, 9)))
  await sleep(350)
  record('composer', 'selecting text in the composer shows no bar', !(await barShown()))
  await box().fill('')

  // ------------------------------------------------------------ Ask
  await drag(REPLY, PHRASE)
  await bar().waitFor({ timeout: 2000 })
  await page.locator('[data-selection-action="ask"]').click()
  await sleep(200)
  record('ask', 'Ask puts a quote chip in the composer', (await page.locator('[data-composer] [data-quote-chip]').count()) === 1)
  record('ask', 'the chip shows the quote (full text on hover)', (await page.locator('[data-quote-chip]').getAttribute('title')) === PHRASE)
  record('ask', 'focus moves to the composer', await box().evaluate((el) => document.activeElement === el))
  record('ask', 'the bar is gone', !(await barShown()))
  await drag(REPLY, 'It remembers your choice')
  await bar().waitFor({ timeout: 2000 })
  await page.locator('[data-selection-action="ask"]').click()
  await sleep(200)
  record('ask', 'a second Ask stacks a second chip', (await page.locator('[data-quote-chip]').count()) === 2)
  await page.locator('[data-quote-chip]').nth(1).locator('button[aria-label="Remove quote"]').click()
  await sleep(150)
  record('ask', 'x removes that chip only', (await page.locator('[data-quote-chip]').count()) === 1)
  await box().fill('What does this mean for the header?')
  await shot('quote-chip')

  // ------------------------------------------------------------ send
  await page.locator('button[aria-label="Send"]').click()
  await page.locator('[data-sent-quote]').first().waitFor()
  const brain = await app.evaluate(() => globalThis.__selectAskSent.at(-1))
  record('send', 'the brain receives "> quote" before the user\'s message', brain === `> ${PHRASE}\n\nWhat does this mean for the header?`, JSON.stringify(brain))
  const bubble = await page.locator('[data-chat-text]').last().evaluate((el) => ({ quote: el.querySelector('[data-sent-quote]')?.textContent, text: el.textContent }))
  record('send', 'the user\'s bubble shows the quote, then the user\'s text', bubble.quote === PHRASE && bubble.text.endsWith('What does this mean for the header?'))
  record('send', 'the composer is empty again (no chips)', (await page.locator('[data-quote-chip]').count()) === 0 && (await box().inputValue()) === '')
  await page.waitForFunction(() => !document.querySelector('button[aria-label="Stop"]'), null, { timeout: 30_000 })
  await sleep(300)
  // Show the sent bubble near the top of the shot.
  await page.locator('[data-sent-quote]').last().evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await sleep(200)
  await shot('sent')
} catch (err) {
  record('crash', String(err?.stack ?? err).split('\n').slice(0, 3).join(' | '), false)
} finally {
  await app.close().catch(() => undefined)
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed${shots ? `, shots in ${shotDir}` : ''}`)
process.exit(failed.length ? 1 : 0)
