#!/usr/bin/env node
/**
 * The cursor in an empty message box, on the REAL app path: hidden, free (FakeEngine, a stand-in for the mic), scratch
 * profile. Home, an open chat and a dot's chat, dark and light. The cursor is found in the painted pixels (made red
 * for the test), because a textarea does not say where it draws it.
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-empty-box.mjs --dev [--theme=dark|light] [--shots=<dir>]
 *
 * Passes when an empty box has one cursor position: arrow keys, Home, End, a space and a new line leave it where it
 * was and the box empty; it is where the first typed letter goes; the hint starts exactly where typed words start.
 * Tab still takes the example, a paste and the / menu still work.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const exe = argv.includes('--dev') ? undefined : arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
const shots = arg('shots')
if (shots) mkdirSync(shots, { recursive: true })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
const ok = (name, pass, detail) => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(detail)}`)
}

for (const theme of arg('theme') ? [arg('theme')] : ['dark', 'light']) {
  const scratch = mkdtempSync(join(tmpdir(), 'helm-empty-box-'))
  const home = join(scratch, 'home')
  mkdirSync(home, { recursive: true })
  const env = { ...process.env }
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
  Object.assign(env, {
    HOME: home,
    HELM_HIDDEN: '1',
    HELM_FAKE_ENGINE: '1',
    HELM_SCALE: '2',
    HELM_USER_DATA: join(scratch, 'userData'),
    HELM_ENV_FILE: join(scratch, 'helm.env'),
    HELM_CHATS_DIR: join(scratch, 'Chats'),
    HELM_HOME: join(scratch, 'Tinihero-Home'),
    HELM_SKILLS_DIR: join(scratch, 'skills'),
    HELM_CLAUDE_DIR: join(scratch, 'claude'),
    HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
    HELM_DICTATION_HELPER: join(root, 'scripts/lib/fake-dictation.mjs'),
    HELM_AUTOMATIONS_OS: 'off',
    HELM_UPDATE_DELAY_MS: '600000000'
  })
  writeFileSync(env.HELM_ENV_FILE, '')
  guardRun(env, { scratch })
  const app = await _electron.launch({ frameRate: 8, ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(20_000)
    await page.waitForFunction(() => !!window.helm)
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    const appearance = (more) => page.evaluate(async (more) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, ...more } })
    }, more)
    await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
    await appearance({ theme, layout: 'codex' })

    /** Everything about one box. */
    const check = async (where, sel) => {
      await page.waitForSelector(sel)
      await page.focus(sel)
      await wait(300)
      const box = await page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x, y: r.y, width: Math.min(420, r.width), height: Math.min(70, r.height) } }, sel)
      const pad = await page.evaluate((s) => parseFloat(getComputedStyle(document.querySelector(s)).paddingLeft), sel)
      const state = () => page.evaluate((s) => { const t = document.querySelector(s); return { value: t.value, at: t.selectionStart, hint: !!document.querySelector('[data-composer-hint]') } }, sel)
      /** Left and top of the painted pixels: the red cursor, or the ink with the cursor switched off. */
      const pixels = async (what, name) => {
        const style = await page.addStyleTag({ content: `textarea{caret-color:${what === 'caret' ? 'rgb(255,0,0)' : 'transparent'}!important}` })
        try {
          for (let i = 0; i < 20; i++) {
            const png = await page.screenshot({ clip: box, caret: 'initial' })
            const at = await page.evaluate(async ({ b64, what, width, first }) => {
              const img = new Image()
              img.src = `data:image/png;base64,${b64}`
              await img.decode()
              const c = new OffscreenCanvas(img.width, img.height)
              const g = c.getContext('2d')
              g.drawImage(img, 0, 0)
              const d = g.getImageData(0, 0, c.width, c.height).data
              // Inside the box's round corner and top line; words start further in on every box.
              const edge = Math.round(((what === 'caret' ? 0 : 8) * c.width) / width)
              const left = Math.round((first * c.width) / width)
              const bg = (edge * c.width + left) * 4
              const hit = (i) => what === 'caret' ? d[i] > 200 && d[i + 1] < 60 && d[i + 2] < 60 : Math.abs(d[i] - d[bg]) + Math.abs(d[i + 1] - d[bg + 1]) + Math.abs(d[i + 2] - d[bg + 2]) > 60
              let x0 = Infinity, y0 = Infinity
              for (let y = edge; y < c.height; y++) for (let x = what === 'caret' ? 0 : left; x < c.width; x++) if (hit((y * c.width + x) * 4)) { x0 = Math.min(x0, x); y0 = Math.min(y0, y) }
              return x0 === Infinity ? null : { x: (x0 * width) / c.width, y: (y0 * width) / c.width }
            }, { b64: png.toString('base64'), what, width: box.width, first: Math.max(0, pad - 2) })
            if (at) {
              if (shots && name) writeFileSync(join(shots, `${theme}-${where}-${name}.png`), png)
              return at
            }
            await wait(80) // the cursor blinks
          }
          return null
        } finally {
          await style.evaluate((s) => s.remove())
        }
      }
      const start = await pixels('caret', 'empty')
      const places = {}
      for (const key of ['ArrowRight', 'ArrowLeft', 'End', 'Home', 'Space', 'ArrowLeft', 'ArrowRight', 'Shift+Enter', 'ArrowUp', 'ArrowDown']) {
        await page.keyboard.press(key)
        places[`${Object.keys(places).length}-${key}`] = { ...(await pixels('caret', key === 'Space' ? 'space' : '')), ...(await state()) }
      }
      const moved = Object.entries(places).filter(([, p]) => !start || p.x !== start.x || p.y !== start.y || p.value !== '' || p.at !== 0 || !p.hint)
      ok(`${theme} ${where}: one cursor position`, moved.length === 0, { start, moved })
      // The hint's words, then the very same words typed: they start at the same pixel, so nothing jumps.
      await page.fill(sel, '')
      const words = await page.evaluate(() => document.querySelector('[data-hint-line]').textContent)
      const hintInk = await pixels('ink')
      await page.keyboard.insertText(words)
      const typedInk = await pixels('ink')
      await page.keyboard.press('Home')
      const first = await pixels('caret')
      ok(`${theme} ${where}: the hint and the cursor start where typed words start`, !!hintInk && hintInk.x === typedInk?.x && first?.x === start?.x, { words, hintInk, typedInk, start, first })
      await page.fill(sel, '')
      return { state }
    }

    await page.reload()
    const box = 'textarea[aria-label="Message"]'
    const { state } = await check('home', box)
    // The first line is plain words; the examples after it carry the Tab key.
    await page.waitForSelector('[data-hint-line][data-hint-tab]')
    const example = await page.evaluate(() => document.querySelector('[data-hint-line]').textContent)
    await page.keyboard.press('Tab')
    ok(`${theme} home: Tab takes the example`, (await state()).value === example.replace(/…$/, ''), { example, ...(await state()) })
    await page.fill(box, '')
    await page.keyboard.type('/')
    ok(`${theme} home: the / menu opens`, await page.evaluate((s) => document.querySelector(s).getAttribute('aria-expanded') === 'true', box), {})
    await page.fill(box, '')
    // A paste as the box hears it (never the real clipboard).
    await page.keyboard.insertText('  two\nlines ')
    ok(`${theme} home: spaces around words stay`, (await state()).value === '  two\nlines ', await state())

    await page.fill(box, 'say hello')
    await page.keyboard.press('Enter')
    await page.waitForSelector('[data-chat-id]')
    await wait(2500)
    await check('chat', box)

    await page.evaluate(async () => {
      const d = await window.helm.dots.create({ name: 'Jeff', look: { color: 'sky', shape: 'circle', character: 'owl' } })
      await window.helm.dots.update({ id: d.id, setupDone: true, group: 'Agency' })
    })
    await appearance({ desktopMode: 'dots' })
    await page.reload()
    await page.waitForSelector('[data-dots-row], [data-dots-pinned-dot]')
    await page.click('[data-dots-row], [data-dots-pinned-dot]')
    await check('dot', '[data-dot-composer] textarea')
  } finally {
    await app.close().catch(() => undefined)
  }
}
console.log(failed ? `${failed} FAILED` : 'ALL PASS')
process.exit(failed ? 1 : 0)
