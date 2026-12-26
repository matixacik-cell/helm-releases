#!/usr/bin/env node
/** Hidden desktop appearance regression. Run npm run build, then node scripts/e2e-appearance.mjs. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-appearance-'))
const profile = join(scratch, 'user-data')
const envFile = join(scratch, 'empty.env')
mkdirSync(profile)
writeFileSync(envFile, '')
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  profile: { onboarded: true, name: 'Alex' },
  appearance: { layout: 'codex', look: 'codex', desktopMode: 'code', theme: 'dark', colorway: 'codex' }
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
  HELM_CLAUDE_DIR: join(scratch, 'Claude'),
  HELM_SKILLS_DIR: join(scratch, 'Skills'),
  HELM_WORKTREES_DIR: join(scratch, 'Worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000'
})
guardRun(env, { scratch, cwd: root })

const themes = [
  ['Mono', 'mono'], ['Ember', 'ember'], ['Codex', 'codex'], ['Liquid Glass', 'liquid-glass']
]
const modes = [['Light', 'light'], ['System', 'system'], ['Dark', 'dark']]

let app
try {
  app = await _electron.launch({ cwd: root, args: [root], env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const footer = page.locator('[data-sidebar-footer]')
  const openMenu = (name) => page.getByRole('menu', { name, exact: true }).and(page.locator('[data-state="open"]'))
  const quickMenu = openMenu('Appearance')
  const settingsMenu = openMenu('Settings and more')
  const themeLabels = ['Codex', 'Mono', 'Ember', 'Liquid Glass']
  const choices = (menu) => menu.locator('[role="menuitemradio"] [data-menu-label]').allTextContents()
  const pick = (menu, label) => menu.getByRole('menuitemradio').getByText(label, { exact: true }).click()
  const quick = async (label) => {
    if (!(await settingsMenu.isVisible())) await footer.click()
    if (!(await quickMenu.isVisible())) await settingsMenu.getByRole('menuitem', { name: 'Appearance', exact: true }).hover()
    await quickMenu.waitFor()
    assert.deepEqual(await choices(quickMenu), ['Dark', 'Light', 'System', ...themeLabels])
    await pick(quickMenu, label)
  }
  const settings = async (control, label) => {
    await page.getByRole('button', { name: control, exact: true }).click()
    if (control === 'Theme') {
      await openMenu(control).waitFor()
      assert.deepEqual(await choices(openMenu(control)), themeLabels)
    }
    await pick(openMenu(control), label)
  }
  const chooseTheme = async (choose, label, id) => {
    await choose(label)
    assert.equal(await page.locator('html').getAttribute('data-colorway'), id, label)
    await page.waitForFunction(async (id) => (await window.helm.settings.get()).appearance.colorway === id, id)
  }
  const chooseMode = async (choose, label, id) => {
    await choose(label)
    await page.waitForFunction(async (id) => {
      const { theme } = (await window.helm.settings.get()).appearance
      const active = id === 'system' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : id
      return theme === id && document.documentElement.dataset.theme === active
    }, id)
  }
  const surfaceAlpha = async () => app.evaluate(async ({ BrowserWindow }) => {
    const image = (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).resize({ width: 144 })
    const bitmap = image.toBitmap()
    const alpha = (x) => bitmap[(14 * image.getSize().width + x) * 4 + 3]
    // Sample several points so a label or icon cannot hide a missing sidebar tint.
    return { chat: alpha(135), sidebar: Math.min(alpha(10), alpha(14), alpha(18)) }
  })

  await footer.waitFor()
  await chooseMode(quick, 'Light', 'light')
  await chooseTheme(quick, ...themes[0])
  if (!process.argv.includes('--repro')) {
    for (const [label, id] of themes.slice(1)) await chooseTheme(quick, label, id)
    for (const [label, id] of modes.slice(1)) await chooseMode(quick, label, id)
    console.log('Profile Appearance applied every colorway and color mode.')
    await quickMenu.getByRole('menuitem', { name: 'All appearance settings…', exact: true }).click()

    await page.locator('[data-settings-page="Appearance"]').waitFor()
    assert.equal(await page.locator('[data-select="Theme"]').getAttribute('data-value'), 'liquid-glass')
    for (const [label, id] of [...themes].reverse()) await chooseTheme((value) => settings('Theme', value), label, id)
    for (const [label, id] of modes) await chooseMode((value) => settings('Theme mode', value), label, id)
    console.log('Settings Appearance applied the same choices in reverse colorway order.')

    const back = () => page.getByRole('button', { name: /^Back to app/ }).click()
    // Alternate controls without restarting, including immediate transitions into and out of Glass.
    for (const [[label, id], [modeLabel, modeId]] of [
      [['Liquid Glass', 'liquid-glass'], ['Light', 'light']],
      [['Mono', 'mono'], ['System', 'system']],
      [['Liquid Glass', 'liquid-glass'], ['Dark', 'dark']],
      [['Codex', 'codex'], ['Light', 'light']]
    ]) {
      await chooseTheme((value) => settings('Theme', value), label, id)
      await back()
      await chooseMode(quick, modeLabel, modeId)
      const glass = id !== 'liquid-glass'
      await chooseTheme(quick, glass ? 'Liquid Glass' : 'Mono', glass ? 'liquid-glass' : 'mono')
      if (process.platform === 'darwin') {
        // Fades are off for a moment while the look changes: wait until they are back.
        await page.waitForFunction(() => !document.documentElement.hasAttribute('data-theme-switching'))
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        const { chat, sidebar } = await surfaceAlpha()
        assert.ok(glass ? chat > 0 && chat < 255 : chat === 255, `Unexpected Mac window alpha ${chat}`)
        assert.ok(glass ? sidebar >= 200 && sidebar < 255 : sidebar === 255, `Unexpected sidebar alpha ${sidebar}`)
      }
      await quickMenu.getByRole('menuitem', { name: 'All appearance settings…', exact: true }).click()
    }
    console.log('Alternating both controls restored the Mac surface after Liquid Glass.')

    await back()
    await page.reload()
    await page.waitForFunction(() => document.documentElement.dataset.colorway === 'liquid-glass')
    await chooseTheme(quick, 'Codex', 'codex')

    await quickMenu.getByRole('menuitem', { name: 'All appearance settings…', exact: true }).click()
    await settings('Layout', 'Classic')
    await back()
    await chooseTheme(quick, 'Ember', 'ember')
    console.log('The selected theme survived reload, and Classic uses the same theme list.')
  }
  assert.deepEqual(errors, [])
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false)
  console.log('Desktop appearance picks updated the renderer and settings in the same session.')
} finally {
  if (app) await app.close()
  rmSync(scratch, { recursive: true, force: true })
}
