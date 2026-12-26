#!/usr/bin/env node
/**
 * A turn that makes hundreds of files, on the real screens, hidden, fake brain, free:
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-file-flood.mjs [--shots=<dir>] [--label=before] [--observe]
 * Saved chats with made-up files: a site with 300 logos (Code and Dots, dark and light), a turn with many results,
 * a normal turn, and 1,000 files for the time a chat takes to show. --observe only reports, without checking.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (key) => process.argv.find((value) => value.startsWith(`--${key}=`))?.slice(key.length + 3)
const observe = process.argv.includes('--observe')
const shots = arg('shots')
const label = arg('label') ?? 'after'
if (shots) mkdirSync(shots, { recursive: true })
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'helm-file-flood-')))
const dir = join(scratch, 'work')

const file = (name, bytes = 640) => ({ path: name, name, status: 'added', adds: 1, dels: 0, bytes })
const logos = (n) => Array.from({ length: n }, (_, i) => file(`public/logos/tool-${String(i + 1).padStart(4, '0')}.svg`, 500 + (i % 9) * 60))
const site = (n) => [file('app.js', 2100), file('index.html', 5400), ...logos(n), file('styles.css', 3300)]
const results = [
  file('Budget.xlsx', 9200), file('Plan.pdf', 48000), file('Notes.docx', 12400), file('Slides.pptx', 88000), file('Prices.csv', 1900),
  file('drafts/Letter.docx', 11000), file('drafts/Contract.pdf', 39000), file('pictures/front.png', 210000), file('pictures/back.png', 190000)
]
const normal = [file('Opening notes.docx', 12400), file('Shop front.png', 210000), file('Shop inside.png', 190000)]

const at = Date.now()
const turn = (prompt, reply, files) => [
  { kind: 'user', id: 'ask', text: prompt, at },
  { kind: 'text', id: 'reply', text: reply, done: true },
  { kind: 'changes', id: 'files', files, saved: false },
  { kind: 'worked', id: 'worked', ms: 64000 }
]
const chat = (id, title, items, more = {}) => ({ id, dir, title, projectId: null, brain: 'deepseek', access: 'full', running: false, needsYou: false, createdAt: at, updatedAt: at, timeline: items.map((i) => ({ ...i, id: `${id}-${i.id}` })), ...more })
const SITE = ['Build me a website that shows every tool we use, with its logo.', 'The site is ready. The page is `index.html`, and every tool on it has its own logo.']
const chats = [
  chat('flood', 'Tools page', turn(...SITE, site(300))),
  chat('many', 'Opening pack', turn('Make everything we need for the opening: budget, plan, notes, slides, prices, letter, contract and pictures.', 'The opening pack is ready.', results)),
  chat('normal', 'Shop pictures', turn('Write the opening notes in Word and make two pictures of the shop.', 'I made the notes and both pictures.', normal)),
  chat('big', 'A thousand logos', turn(...SITE, site(1000))),
  chat('drawn', 'Boat pictures', [
    { kind: 'user', id: 'ask', text: 'Draw me nine pictures of a boat.', at },
    ...Array.from({ length: 9 }, (_, i) => ({ kind: 'generated-image', id: `boat${i + 1}`, path: join(dir, `boat-${i + 1}.png`) })),
    { kind: 'text', id: 'reply', text: 'All nine are ready.', done: true }
  ]),
  chat('small', 'Quick question', turn('What does a favicon do?', 'It is the small picture in a browser tab.', []).slice(0, 2))
]
for (const f of new Set(chats.flatMap((c) => c.timeline.flatMap((i) => i.files ?? [])).map((f) => f.name))) {
  mkdirSync(dirname(join(dir, f)), { recursive: true })
  writeFileSync(join(dir, f), 'made up')
}

const home = join(scratch, 'home')
mkdirSync(home)
const env = { ...sanitizeEnv(process.env).env, HOME: home, HELM_HIDDEN: '1', HELM_FAKE_ENGINE: '1', HELM_SCALE: '2', HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: join(scratch, 'helm.env'), HELM_HOME: join(scratch, 'Helm'), HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'), HELM_SKILLS_DIR: join(scratch, 'skills'), HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000000' }
writeFileSync(env.HELM_ENV_FILE, '')
guardRun(env, { scratch })

const report = { label }
const check = (name, actual, expected) => {
  report[name] = actual
  if (!observe) assert.deepEqual(actual, expected, name)
}
const app = await _electron.launch({ args: [root, '--mute-audio'], env, cwd: root, frameRate: 60 })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Alex', about: '' }))
  const dot = await page.evaluate(async ({ chats, turn, at }) => {
    const dot = await window.helm.dots.create({ name: 'Scout', look: { color: 'blue', shape: 'circle' } })
    await window.helm.dots.update({ id: dot.id, setupDone: true })
    const id = `dot_${dot.id}`
    const timeline = turn.map((i) => (i.files ? { ...i, files: i.files.map((f) => ({ ...f, name: `files/${f.name}`, path: `files/${f.path}` })) } : i))
    const all = [...chats, { ...chats[0], id, title: dot.name, dir: dot.dir, timeline, updatedAt: at - 1000 }]
    await window.helm.state.save({ chats: Object.fromEntries(all.map((c) => [c.id, JSON.stringify(c)])) })
    return dot.id
  }, { chats, turn: chats[0].timeline, at })
  const look = async (more) => {
    await page.evaluate(async (more) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, layout: 'codex', ...more } })
    }, more)
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
  }
  const shot = async (name) => {
    if (!shots) return
    await page.mouse.move(2, 2)
    await page.waitForTimeout(400)
    const png = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(shots, `${name}.png`), Buffer.from(png, 'base64'))
  }
  const row = (id) => page.locator(`[data-chat-row="${id}"]`).first()
  const cards = () => page.locator('[data-turn-files]').evaluate((box) => [...box.querySelectorAll('[data-artifact-card], [data-artifact-set]')].map((c) => c.dataset.artifactSet ?? c.dataset.artifactCard))
  const counted = (list) => (list.length > 12 ? [`${list.length} cards`] : list)
  const open = async (id) => {
    await row(id).click()
    await page.locator(id === 'small' ? '[data-item-id="small-reply"]' : `[data-turn-files="${id}-files"]`).waitFor()
  }

  await look({ theme: 'dark', desktopMode: 'code' })
  await open('flood')
  check('flood', counted(await cards()), ['index.html', 'public/logos'])
  await shot(`flood-${label}`)
  if (!observe) {
    await page.locator('[data-artifact-set] [data-artifact-open]').click()
    assert.match((await app.evaluate(() => globalThis.__helmTest.testSink.revealed)).at(-1), /public\/logos\/tool-0001\.svg$/)
  }
  await open('normal')
  check('normal', await cards(), ['Opening notes.docx', 'Shop front.png', 'Shop inside.png'])
  await shot(label === 'after' ? 'normal-turn' : `normal-turn-${label}`)

  await open('many')
  check('many', await cards(), ['Budget.xlsx', 'Plan.pdf', 'Notes.docx', 'Slides.pptx'])
  if (!observe) {
    const more = page.locator('[data-more-files]')
    assert.equal((await more.innerText()).trim(), 'and 5 more files')
    await shot('flood-more-closed')
    await more.click()
    assert.equal(await page.locator('[data-more-file]').count(), 5)
    await shot('flood-more')
    await page.locator('[data-more-file="pictures/front.png"]').click()
    assert.match((await app.evaluate(() => globalThis.__helmTest.testSink.opened)).at(-1), /pictures\/front\.png$/)
  }

  // ChatGPT's own pictures stand in the chat one by one.
  await row('drawn').click()
  await page.locator('[data-item-id="drawn-reply"]').waitFor()
  await page.waitForTimeout(400)
  check('pictures', await page.locator('[data-generated-image-card]').count(), 4)
  if (!observe) {
    await page.locator('[data-more-files="5"]').click()
    await shot('pictures-more')
  }

  // The task monitor's "Made for you".
  await open('flood')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+i' : 'Control+i')
  await page.locator('[data-monitor="artifacts"]').waitFor()
  check('monitor', await page.locator('[data-monitor-row="artifact"]').count(), 2)
  await shot(`monitor-${label}`)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+i' : 'Control+i')

  // The time from the click to the painted chat, 9 visits each. The first one is reported on its own.
  for (const id of ['big', 'normal']) {
    const times = []
    for (let i = 0; i < 9; i++) {
      await open('small')
      await page.waitForTimeout(250)
      times.push(await page.evaluate(async (id) => {
        const from = performance.now()
        document.querySelector(`[data-chat-row="${id}"]`).querySelector('button, [role=button]')?.click()
        while (!document.querySelector('[data-turn-files]')) await new Promise((r) => requestAnimationFrame(r))
        await new Promise((r) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0) }))
        return performance.now() - from
      }, id))
    }
    const sorted = [...times].sort((a, b) => a - b)
    report[`${id}Ms`] = { first: Math.round(times[0]), median: Math.round(sorted[4]), max: Math.round(sorted[8]) }
    report[`${id}Elements`] = await page.locator('[data-turn-files] *').count()
  }

  await look({ theme: 'light', desktopMode: 'code' })
  await open('flood')
  check('light', counted(await cards()), ['index.html', 'public/logos'])
  await shot(label === 'after' ? 'flood-light' : `flood-light-${label}`)

  await look({ theme: 'dark', desktopMode: 'dots' })
  await page.locator(`:is([data-dots-row="${dot}"], [data-dots-pinned-dot="${dot}"])`).first().click()
  await page.locator('[data-dot-chat] [data-turn-files]').waitFor()
  check('dot', counted(await cards()), ['files/index.html', 'files/public/logos'])
  await shot(label === 'after' ? 'flood-dot' : `flood-dot-${label}`)
  check('errors', errors, [])
  console.log(JSON.stringify(report, null, 2))
} catch (error) {
  console.log(JSON.stringify(report, null, 2))
  if (shots) await app.windows()[0]?.screenshot({ path: join(shots, 'failed.png') }).catch(() => undefined)
  throw error
} finally {
  await app.close()
  rmSync(scratch, { recursive: true, force: true })
}
