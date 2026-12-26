#!/usr/bin/env node
/** Run npm run build, then node scripts/e2e-desktop-popovers.mjs [--shots=/absolute/path]. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-desktop-popovers-'))
const profile = join(scratch, 'user-data')
const envFile = join(scratch, 'empty.env')
const shots = process.argv.find((arg) => arg.startsWith('--shots='))?.slice(8)
if (shots) mkdirSync(shots, { recursive: true })
mkdirSync(profile)
writeFileSync(envFile, '')
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  profile: { onboarded: true, name: 'Alex' },
  models: { claude: { model: 'fable', effort: 'high' } },
  appearance: { layout: 'codex', look: 'codex', desktopMode: 'code', theme: 'dark', colorway: 'mono' }
}))
const { env } = sanitizeEnv({ ...process.env })
Object.assign(env, {
  HELM_USER_DATA: profile,
  HELM_ENV_FILE: envFile,
  HELM_HIDDEN: '1',
  HELM_TEST_PARKED_WINDOW: '0',
  HELM_FAKE_ENGINE: '1',
  HELM_HOME: join(scratch, 'Helm'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_SKILLS_DIR: join(scratch, 'Skills'),
  HELM_WORKTREES_DIR: join(scratch, 'Worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000'
})
guardRun(env, { scratch, cwd: root })

let app
try {
  app = await _electron.launch({ cwd: root, args: [root], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(5000)
  const open = (label) => page.locator('[data-menu][data-state="open"][aria-label="' + label + '"]')
  const theme = page.locator('[data-select="Theme"]')
  const model = page.getByRole('button', { name: /^Brain:/ }).first()
  const areas = open('All areas')
  const home = page.locator('[data-sections-home]')
  const dock = (id) => app.evaluate(({ BrowserWindow }, id) => {
    const win = BrowserWindow.getAllWindows()[0]
    // Drive the real renderer IPC from the non-focusable dock without showing its native window.
    win.webContents.send('dock-float:run', { id, screenY: 455, windowY: 455 })
  }, id)
  const draw = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const screenshot = async (label) => {
    if (!shots) return
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-theme-switching'))
    await draw()
    await page.evaluate(() => Promise.allSettled(
      Array.from(document.querySelectorAll('[data-menu], [data-feature-page], [data-settings-page]'))
        .flatMap((node) => node.getAnimations().map((animation) => animation.finished))
    ))
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win.isVisible()) throw new Error('test window must stay hidden')
      return (await win.webContents.capturePage()).resize({ width: 1440 }).toPNG().toString('base64')
    })
    writeFileSync(join(shots, label + '.png'), Buffer.from(png, 'base64'))
  }
  const gone = (label) => open(label).waitFor({ state: 'detached' })
  const hoverModel = async () => {
    await model.hover()
    await draw()
    await model.evaluate((node) => Promise.allSettled(node.getAnimations().map((animation) => animation.finished)))
  }
  const choose = async (control, label) => {
    await page.locator('[data-select="' + control + '"]').click()
    await open(control).getByRole('menuitemradio').getByText(label, { exact: true }).click()
  }

  await home.waitFor()
  if (process.argv.includes('--before')) {
    await hoverModel()
    await screenshot('model-pill-before')
  } else {
    await hoverModel()
    await screenshot('model-pill-after')
  }
  await dock('more')
  await areas.waitFor()
  await dock('knowledge')
  await page.locator('[data-feature-page="knowledge"]').waitFor()
  const stuck = await areas.count()
  await screenshot(stuck ? 'popover-before' : 'popover-after')
  assert.equal(stuck, 0, 'the All areas menu must close on a click from the floating dock')
  console.log('Floating dock navigation closes the shared menu.')

  // An action on the current rail area also dismisses; no route change is required.
  await dock('more')
  await areas.waitFor()
  await dock('knowledge')
  await gone('All areas')
  await dock('more')
  await areas.waitFor()
  await dock('more')
  await gone('All areas')

  await dock('settings')
  await page.getByRole('button', { name: 'Appearance', exact: true }).click()
  await theme.click()
  await open('Theme').waitFor()
  await page.locator('[data-settings-nav]').getByRole('button', { name: 'General', exact: true }).click()
  await gone('Theme')
  await page.locator('[data-settings-page="General"]').waitFor()
  await page.getByRole('button', { name: 'Appearance', exact: true }).click()
  await theme.click()
  await open('Theme').waitFor()
  await page.keyboard.press('Escape')
  await gone('Theme')
  await page.locator('[data-settings-page="Appearance"]').waitFor()
  assert.equal(await theme.evaluate((node) => node === document.activeElement), true)
  await theme.click()
  await open('Theme').waitFor()
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await gone('Theme')
  console.log('Sidebar, Escape and window blur dismiss popovers.')

  await theme.click()
  assert.equal(await open('Theme').locator('[data-menu-label]').first().textContent(), 'Codex')
  assert.match(await theme.innerText(), /Mono/, 'the previously saved colorway must survive upgrade')
  await open('Theme').getByRole('menuitemradio', { name: 'Codex', exact: true }).click()
  await page.waitForFunction(() => document.documentElement.dataset.colorway === 'codex')
  await theme.click()
  await open('Theme').waitFor()
  await screenshot('codex-theme-menu')
  await page.keyboard.press('Escape')

  await dock('home')
  await home.waitFor()
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-main-panel]')).backgroundColor === 'rgb(24, 24, 25)')
  await hoverModel()
  await screenshot('codex-dark')
  const pill = await model.evaluate((node) => {
    const attach = node.closest('[data-composer]').querySelector('[aria-label="Attach files"]')
    const icon = node.querySelector('[data-brand]')
    return {
      height: node.getBoundingClientRect().height, radius: getComputedStyle(node).borderRadius,
      attachHeight: attach.getBoundingClientRect().height, attachRadius: getComputedStyle(attach).borderRadius,
      mark: icon?.getAttribute('data-brand'), markWidth: icon?.getBoundingClientRect().width
    }
  })
  assert.equal(pill.height, pill.attachHeight)
  assert.equal(pill.radius, pill.attachRadius)
  assert.equal(pill.mark, 'claude')
  assert.equal(pill.markWidth, 14)

  await model.click()
  await open('Model').waitFor()
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await gone('Model')
  await open('Add').waitFor()
  await page.getByRole('textbox', { name: 'Message' }).click()
  await gone('Add')
  await page.locator('[data-sidebar-footer]').click()
  await open('Settings and more').getByRole('menuitem', { name: 'Appearance', exact: true }).hover()
  await open('Appearance').getByRole('menuitemradio', { name: 'Light', exact: true }).click()
  assert.equal(await open('Settings and more').count(), 1, 'a submenu press must keep its parent open')
  await page.getByRole('textbox', { name: 'Message' }).click()
  await gone('Appearance')
  await gone('Settings and more')
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light')
  await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-main-panel]')).backgroundColor === 'rgb(255, 255, 255)')
  await screenshot('codex-light')
  const message = page.getByRole('textbox', { name: 'Message' })
  await message.fill('Popover regression fixture')
  await message.press('Enter')
  const row = page.locator('[data-chat-row] button[aria-current="page"]')
  await row.click({ button: 'right', position: { x: 120, y: 14 } })
  await open('Task options').waitFor()
  await row.click({ position: { x: 30, y: 8 } })
  await gone('Task options')
  console.log('Codex is first, the model pill matches Attach, the provider mark is present, and row menus dismiss.')
} finally {
  if (app) await app.close()
  rmSync(scratch, { recursive: true, force: true })
}
