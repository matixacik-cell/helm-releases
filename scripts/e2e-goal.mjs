#!/usr/bin/env node
/**
 * Hidden end-to-end check of goal mode on the REAL app,
 * FakeEngine (no AI usage), scratch profile / chats / ~/Helm. The fake brain plays
 * a goal from its words: "finish at turn 3", "never finish", "loop forever", "slowly".
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-goal.mjs     (dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-goal.mjs --dev [--theme=light] [--no-shots] [--only=f,l,g,p,e,c,x,r]
 *
 * Steps: f = finishes at turn 3 (+ menu, chip); l = the hidden limit pauses at 20, Keep going;
 * g = the loop guard; p = Pause mid-run, the clock stops, Resume; e = edit mid-run;
 * c = approval card holds the loop (and a tick never touches the message list);
 * x = Esc stops one turn, Delete ends the goal, /goal; r = a real restart keeps the clock.
 * Shots to test-output/screenshots/goal/. Never on screen (HELM_HIDDEN), never the user's real profile.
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
const only = arg('only')?.split(',')
const want = (s) => !only || only.includes(s)
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-goal-'))
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'goal')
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
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_TEST_NOTIFY_LOG: join(out, 'notify.log')
})
writeFileSync(env.HELM_ENV_FILE, '')
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const launch = async () => {
  const a = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
  const p = await a.firstWindow()
  p.setDefaultTimeout(30_000)
  return [a, p]
}
let [app, page] = await launch()
const spyOnSends = () =>
  app.evaluate(() => {
    const cm = globalThis.__helmTest.chats
    const list = (globalThis.__goalSent = [])
    const orig = cm.send.bind(cm)
    cm.send = (chatId, message, ...rest) => (list.push(message?.text ?? ''), orig(chatId, message, ...rest))
  })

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
const bar = () => page.locator('[data-goal-bar]')
const barStatus = () => bar().getAttribute('data-goal-status')
const action = (a) => page.locator(`[data-goal-action="${a}"]`)
const sent = () => app.evaluate(() => globalThis.__goalSent)
const waitBar = (status, reason) =>
  page.waitForFunction(
    ([status, reason]) => {
      const el = document.querySelector('[data-goal-bar]')
      return el?.getAttribute('data-goal-status') === status && (!reason || el.getAttribute('data-goal-reason') === reason)
    },
    [status, reason],
    { timeout: 60_000 }
  )
const idle = () => page.waitForFunction(() => !document.querySelector('button[aria-label="Stop"]'), null, { timeout: 60_000 })
const count = (sel) => page.locator(sel).count()
async function newTask() {
  await box().fill('/new')
  await box().press('Enter')
  await page.waitForFunction(() => !document.querySelector('[data-chat-id]'), null, { timeout: 10_000 })
  await box().waitFor()
}
/** A new task on the home screen, then arm the goal from the + menu and send it. */
async function startGoal(text) {
  await app.evaluate(() => (globalThis.__goalSent.length = 0))
  await newTask()
  await box().waitFor()
  await page.locator('button[aria-label="Add"]').click()
  await page.locator('[role^="menuitem"]', { hasText: 'Keep going by itself' }).click()
  await page.locator('[data-goal-pill]').waitFor()
  await box().fill(text)
  await page.locator('button[aria-label="Send"]').click()
  await bar().waitFor()
}
const clock = () => page.locator('[data-goal-clock]').textContent()
/** The clock in seconds ("2s", "1m 4s"). */
const seconds = (t) => {
  const m = /^(?:(\d+)m )?(\d+)s$/.exec(t ?? '')
  if (!m) throw new Error(`not a clock: ${t}`)
  return Number(m[1] ?? 0) * 60 + Number(m[2])
}
const waitClock = (min) => page.waitForFunction((min) => {
  const m = /^(?:(\d+)m )?(\d+)s$/.exec(document.querySelector('[data-goal-clock]')?.textContent ?? '')
  return !!m && Number(m[1] ?? 0) * 60 + Number(m[2]) >= min
}, min, { timeout: 30_000 })
/** Numbers or the word "turns" on the bar, the dividers or the chip (the clock and the goal's own words do not count). */
const noNumbers = async () => {
  const shown = await page.evaluate(() => {
    const barEl = document.querySelector('[data-goal-bar]')?.cloneNode(true)
    for (const sel of ['[data-goal-clock]', '[data-goal-text]']) barEl?.querySelector(sel)?.remove()
    const dividers = [...document.querySelectorAll('[data-goal-divider]')].map((d) => d.textContent)
    return [barEl?.textContent ?? '', ...dividers, document.querySelector('[data-goal-pill]')?.textContent ?? '']
  })
  return shown.filter((t) => /\d|\bturns?\b/i.test(t))
}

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
  await spyOnSends()

  // ------------------------------------------------------------ finishes at turn 3
  if (want('f')) {
    await startGoal('Build the bakery site, finish at turn 3')
    await page.locator('[data-goal-clock]').waitFor()
    record('f', 'the bar shows the goal words', (await page.locator('[data-goal-text]').textContent()).includes('Build the bakery site'))
    record('f', 'Goal, the clock, then edit, delete and pause', /^Goal/.test(await page.locator('[data-goal-state]').textContent()) && (await action('pause').count()) === 1 && (await action('edit').count()) === 1 && (await action('delete').count()) === 1)
    await page.locator('[data-goal-reached]').waitFor({ timeout: 60_000 })
    await idle()
    const list = await sent()
    record('f', 'the brain got the hidden line, then the goal', list[0].startsWith('(Tinihero: the user set this message as a GOAL') && list[0].endsWith('Build the bakery site, finish at turn 3'))
    record('f', 'two quiet turns went out by themselves', list.length === 3 && list[1].startsWith('Continue toward the goal (turn 2 of 20)'), `${list.length} sends`)
    record('f', 'one bubble only', (await count('[data-user-message]')) === 1)
    record('f', 'a divider for each quiet turn', (await count('[data-goal-divider]')) === 2)
    record('f', 'the bubble wears a Goal tag', (await count('[data-goal-tag]')) === 1)
    const text = await page.locator('[data-chat-scroller]').textContent()
    record('f', 'the verdict never shows', !text.includes('goal-verdict') && !text.includes('status: not done'))
    record('f', 'the card has the summary', (await page.locator('[data-goal-summary]').textContent()).includes('Every page is built'))
    record('f', 'the bar is gone', (await bar().count()) === 0)
    await shot('reached')
    await page.locator('[data-goal-divider="2"]').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await shot('divider')
  }

  // ------------------------------------------------------------ the limit
  if (want('l')) {
    await startGoal('Polish every page, never finish')
    await page.locator('[data-goal-clock]').waitFor()
    record('l', 'no number on the bar while it runs', (await noNumbers()).length === 0, (await noNumbers()).join(' | '))
    await waitBar('paused', 'limit')
    record('l', 'says it paused to save usage', (await page.locator('[data-goal-why]').textContent()) === 'Paused after 20 rounds to save your usage')
    record('l', 'exactly 20 turns ran', (await sent()).length === 20, `${(await sent()).length}`)
    record('l', 'the chat keeps the same line', (await page.locator('[data-marker]').last().textContent()).includes('Paused after 20 rounds'))
    record('l', 'offers Keep going instead of a plain resume', (await action('keep-going').count()) === 1 && (await action('resume').count()) === 0 && (await action('edit').count()) === 1)
    await shot('paused-limit')
    await action('keep-going').click()
    await page.locator('[data-goal-divider="21"]').waitFor({ timeout: 30_000 })
    record('l', 'Keep going carries on to round 21', (await barStatus()) === 'running' || (await sent()).length >= 21, `${(await sent()).length}`)
    record('l', 'still no number showing', (await noNumbers()).length === 0, (await noNumbers()).join(' | '))
    await action('delete').click()
    await idle()
    await sleep(200)
    record('l', 'Delete removes the bar', (await bar().count()) === 0)
  }

  // ------------------------------------------------------------ the loop guard
  if (want('g')) {
    await startGoal('Fix the failing check, loop forever')
    await waitBar('paused', 'loop')
    record('g', 'pauses after 3 identical turns', (await sent()).length === 3, `${(await sent()).length}`)
    record('g', 'says why', ((await page.locator('[data-goal-why]').textContent()) ?? '').includes('said the same thing'))
    record('g', 'the chat keeps a line too', (await page.locator('[data-marker]').last().textContent()).includes('said the same thing'))
    await shot('paused-loop')
    await action('delete').click()
  }

  // ------------------------------------------------------------ pause mid-run
  if (want('p')) {
    await startGoal('Build it slowly, finish at turn 3')
    await waitClock(1)
    const c0 = seconds(await clock())
    await waitClock(c0 + 1)
    record('p', 'the clock ticks', seconds(await clock()) > c0, await clock())
    record('p', 'the clock is the only number', (await noNumbers()).length === 0, (await noNumbers()).join(' | '))
    await action('pause').click()
    await page.locator('[data-goal-action="keep-going"]').waitFor()
    record('p', 'Pause mid-turn says it will finish this turn', (await page.locator('[data-goal-why]').textContent()) === 'Pausing after this turn')
    await shot('pausing')
    await waitBar('paused', 'user')
    await idle()
    const held = await clock()
    await sleep(2300)
    record('p', 'the clock stops while paused', (await clock()) === held && (await page.locator('[data-goal-clock]').getAttribute('data-goal-ticking')) === 'false', `${held} then ${await clock()}`)
    record('p', 'it says Paused goal, and Resume replaces Pause', (await page.locator('[data-goal-state]').textContent()) === 'Paused goal' && (await action('resume').count()) === 1 && (await action('pause').count()) === 0)
    record('p', 'nothing more goes out', (await sent()).length === 1, `${(await sent()).length}`)
    await shot('paused')
    await action('resume').click()
    await page.locator('[data-goal-divider="2"]').waitFor({ timeout: 30_000 })
    record('p', 'Resume carries on with turn 2, no number on the divider', (await page.locator('[data-goal-divider="2"]').textContent()).trim() === 'Goal: continuing')
    await waitClock(seconds(held) + 1)
    record('p', 'the clock picks up from where it stopped', seconds(await clock()) >= seconds(held), `${held} then ${await clock()}`)
    await shot('bar')
    await page.locator('[data-goal-reached]').waitFor({ timeout: 60_000 })
    record('p', 'and reaches the goal at turn 3', (await sent()).length === 3)
  }

  // ------------------------------------------------------------ edit mid-run
  if (want('e')) {
    await startGoal('Write the docs slowly, finish at turn 5')
    await page.locator('[data-goal-clock]').waitFor()
    await action('edit').click()
    await page.locator('[data-goal-editor]').waitFor()
    record('e', 'the editor only has the words (no turn limit)', (await page.locator('[data-goal-editor] input').count()) === 0 && !(await page.locator('[data-goal-editor]').textContent()).includes('turns'))
    await shot('editing')
    await page.locator('textarea[aria-label="Goal"]').fill('Write the short docs, finish at turn 2')
    await action('save').click()
    await page.locator('[data-goal-editor]').waitFor({ state: 'detached' })
    record('e', 'the bar shows the new words at once', (await page.locator('[data-goal-text]').textContent()).includes('short docs'))
    record('e', 'the running turn did not get them', (await sent()).length === 1 && !(await sent())[0].includes('short docs'))
    await page.locator('[data-goal-reached]').waitFor({ timeout: 60_000 })
    const list = await sent()
    record('e', 'the next turn tells the brain, once', list.filter((s) => s.includes('The goal is now: Write the short docs')).length === 1 && list[1].includes('The goal is now'))
  }

  // ------------------------------------------------------------ an approval card holds the loop
  if (want('c')) {
    await app.evaluate(() => (globalThis.__goalSent.length = 0))
    await newTask()
    await box().waitFor()
    await page.locator('button[aria-label^="Access:"]').click()
    await page.locator('[role^="menuitem"]', { hasText: 'Ask for approval' }).click()
    await box().fill('/goal Deploy it, finish at turn 2, ask before you run')
    await box().press('Enter')
    await bar().waitFor()
    await page.locator('button:has-text("Allow")').first().waitFor({ timeout: 30_000 })
    await sleep(800)
    record('c', '/goal started it; the card holds the loop', (await sent()).length === 1 && (await barStatus()) === 'running')
    // The turn is parked on the card, so nothing else writes to the chat: a tick must not either.
    const before = seconds(await clock())
    await page.evaluate(() => {
      const list = document.querySelector('[data-chat-scroller]')
      globalThis.__listChanges = 0
      // The "working" shimmer and the running step's own timer are live on purpose; anything else is a redraw.
      const live = (n) => (n.nodeType === 1 ? n : n.parentElement)?.closest('.shimmer, button[class*="min-h-[30px]"]')
      globalThis.__listWatch = new MutationObserver((m) => (globalThis.__listChanges += m.filter((r) => !live(r.target)).length))
      globalThis.__listWatch.observe(list, { subtree: true, childList: true, characterData: true, attributes: true })
    })
    await waitClock(before + 2)
    const changes = await page.evaluate(() => (globalThis.__listWatch.disconnect(), globalThis.__listChanges))
    record('c', 'two ticks of the clock change nothing in the message list', changes === 0, `${changes} changes`)
    await shot('approval')
    await page.locator('button:has-text("Allow")').first().click()
    await page.locator('[data-goal-divider="2"]').waitFor({ timeout: 30_000 })
    await page.locator('button:has-text("Allow")').first().waitFor({ timeout: 30_000 })
    record('c', 'after Allow the next quiet turn asks again', (await sent()).length === 2)
    await page.locator('button:has-text("Allow")').first().click()
    await page.locator('[data-goal-reached]').waitFor({ timeout: 60_000 })
    record('c', 'and it finishes', true)
    // Back to full access for what follows.
    await newTask()
    await page.locator('button[aria-label^="Access:"]').click()
    await page.locator('[role^="menuitem"]', { hasText: 'Bypass permissions' }).click()
  }

  // ------------------------------------------------------------ Esc and Stop
  if (want('x')) {
    await startGoal('Clean it up slowly, never finish')
    await page.locator('[data-goal-clock]').waitFor()
    await sleep(400)
    await box().focus()
    await page.keyboard.press('Escape')
    await waitBar('paused', 'turn-stopped')
    await sleep(500)
    record('x', 'Esc stops the turn; the goal waits', (await sent()).length === 1 && (await count('[data-stopped]')) === 1)
    record('x', 'it says so', (await page.locator('[data-goal-state]').textContent()) === 'Paused goal' && (await page.locator('[data-goal-why]').textContent()) === 'You stopped this turn')
    await action('resume').click()
    await page.locator('[data-goal-divider="2"]').waitFor({ timeout: 30_000 })
    record('x', 'Resume starts the next turn', true)
    await sleep(300)
    await action('delete').click()
    await idle()
    await sleep(500)
    record('x', 'Delete ends the goal mid-turn and keeps the chat', (await bar().count()) === 0 && (await sent()).length === 2 && (await count('[data-user-message]')) === 1)
    record('x', 'and the chat says where it stopped', (await page.locator('[data-marker]').last().textContent()) === 'Goal stopped at turn 2')
  }

  // ------------------------------------------------------------ a real restart
  if (want('r')) {
    await startGoal('Keep at it slowly, never finish')
    await waitClock(3)
    await sleep(600)
    const chatId = await page.locator('[data-chat-id]').first().getAttribute('data-chat-id')
    const last = seconds(await clock())
    await app.close()
    await sleep(4000) // Closed time: must never reach the clock.
    ;[app, page] = await launch()
    await box().waitFor()
    await spyOnSends()
    if (!(await bar().count())) await page.locator(`[data-chat-row="${chatId}"]`).first().click()
    await waitBar('paused', 'restart')
    const kept = seconds(await clock())
    record('r', 'the clock came back, without the time Tinihero was closed', kept >= last - 1 && kept <= last + 2, `${last}s then ${kept}s`)
    record('r', 'the goal waits, and says Tinihero closed', (await page.locator('[data-goal-why]').textContent()) === 'Tinihero closed while this was running' && (await sent()).length === 0)
    await sleep(1600)
    record('r', 'no ticking until Resume', seconds(await clock()) === kept && (await page.locator('[data-goal-clock]').getAttribute('data-goal-ticking')) === 'false')
    await action('resume').click()
    await waitClock(kept + 1)
    record('r', 'Resume starts it ticking again from there', true, await clock())
    await action('delete').click()
    await idle()
  }

  // ------------------------------------------------------------ the chip
  if (want('f')) {
    await newTask()
    await box().waitFor()
    await page.locator('button[aria-label="Add"]').click()
    await shot('plus-menu')
    await page.locator('[role^="menuitem"]', { hasText: 'Keep going by itself' }).click()
    await page.locator('[data-goal-pill]').waitFor()
    record('f', 'the chip is the icon, Goal and the x: no number', (await page.locator('[data-goal-pill]').textContent()).trim() === 'Goal' && (await page.locator('[data-goal-pill] input').count()) === 0 && (await page.locator('[data-goal-pill] button').count()) === 1)
    await box().fill('Make it great')
    await shot('pill')
    await page.locator('button[aria-label="Turn goal off"]').click()
    await page.locator('[data-goal-pill]').waitFor({ state: 'detached' })
    record('f', 'the x turns it off', true)
  }
} catch (err) {
  record('crash', String(err?.stack ?? err).split('\n').slice(0, 3).join(' | '), false)
} finally {
  await app.close().catch(() => undefined)
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed${shots ? `, shots in ${shotDir}` : ''}`)
process.exit(failed.length ? 1 : 0)
