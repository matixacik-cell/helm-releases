#!/usr/bin/env node
// Run against the built app: node scripts/safe-run.mjs node scripts/e2e-desktop-panels.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun } from './lib/safe-run.mjs'

assertSafeRun({ env: process.env })
const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = mkdtempSync(join(tmpdir(), 'helm-desktop-panels-'))
const arg = (key) => process.argv.find((value) => value.startsWith(`--${key}=`))?.split('=').slice(1).join('=')
const shots = arg('shots')
const baseline = process.argv.includes('--baseline')
const width = Number(arg('width') ?? 1100)
const env = {
  ...process.env,
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_FAKE_ENGINE: '1',
  HELM_USER_DATA: join(scratch, 'profile'),
  HELM_HOME: join(scratch, 'Helm'),
  HELM_CHATS_DIR: join(scratch, 'chats'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_TEST_FOLDER: join(scratch, 'Harbor Studio'),
  HELM_TEST_FILES: join(scratch, 'Plant care.txt'),
  HELM_DICTATION_HELPER: join(root, 'scripts', 'lib', 'fake-dictation.mjs'),
  HELM_DICTATION_FAKE_MIC: 'granted',
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_ENV_FILE: join(scratch, 'empty.env')
}
writeFileSync(env.HELM_ENV_FILE, '')
writeFileSync(env.HELM_TEST_FILES, 'Check the basil every morning.')
mkdirSync(env.HELM_TEST_FOLDER)
writeFileSync(join(env.HELM_TEST_FOLDER, 'index.html'), '<title>Harbor Studio</title>')
mkdirSync(join(env.HELM_SKILLS_DIR, 'site-check'), { recursive: true })
writeFileSync(join(env.HELM_SKILLS_DIR, 'site-check', 'SKILL.md'), '---\nname: site-check\ndescription: Check that the studio site loads.\n---\nOpen the local preview and check the home page.')
mkdirSync(env.HELM_USER_DATA)
writeFileSync(join(env.HELM_USER_DATA, 'settings.json'), JSON.stringify({ appearance: { layout: 'codex', look: 'standard', theme: arg('theme') ?? 'dark' }, dictation: { smart: false } }))
if (shots) mkdirSync(shots, { recursive: true })

let app
const launch = async () => {
  app = await _electron.launch({ args: [root], cwd: root, env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(5000)
  return page
}
try {
  let page = await launch()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const mod = process.platform === 'win32' ? 'Control' : 'Meta'
  const rail = (key) => page.locator(`[data-rail-item="${key}"]`)
  const sidebar = () => page.locator('[data-codex-sidebar]')
  const checkMic = async (composer, input) => {
    const mic = composer.locator('[data-dictation-mic]')
    await mic.waitFor()
    assert.equal(await mic.count(), 1)
    assert.equal(await composer.getByRole('button', { name: /^(Dictate|Talk instead of typing|Open voice settings)$/ }).count(), 0)
    assert.equal(await composer.getByRole('button', { name: 'Send', exact: true }).count(), 0)
    await mic.click()
    await composer.locator('[data-dictation-mic][data-phase="listening"]').waitFor()
    assert.ok((await composer.locator('[data-dictation-meter]').boundingBox()).width <= 28)
    await composer.getByRole('button', { name: 'Cancel dictation (Esc)' }).waitFor()
    await composer.getByRole('button', { name: 'Finish dictating' }).click()
    await page.waitForFunction((selector) => document.querySelector(selector)?.value.includes('Hello from Tinihero'), input)
    await composer.getByRole('button', { name: 'Send', exact: true }).waitFor()
    await composer.locator('textarea').fill('')
  }
  const shot = async (name) => {
    if (!shots) return
    await page.mouse.move(600, 42)
    await page.waitForTimeout(300)
    const png = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(shots, `${baseline ? 'before' : 'after'}-${name}.png`), Buffer.from(png, 'base64'))
  }

  await rail('home').waitFor()
  assert.equal(await rail('dots').count(), 0)
  await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 820), width)
  await page.evaluate(async () => {
    await window.helm.dots.create({ name: 'Scout', look: { color: 'teal', shape: 'circle' } })
    const base = await window.helm.knowledge.create('Studio notes', 'note')
    await window.helm.knowledge.addNote(base.id, 'Launch checklist', 'Double-check the preview before publishing.')
  })
  await page.keyboard.press(`${mod}+o`)
  await sidebar().locator('[data-workspace="Harbor Studio"]').waitFor()
  await shot('home')
  if (!baseline && process.platform === 'darwin') await checkMic(page.locator('[data-codex-home] [data-composer]'), '[data-codex-home] textarea')
  await page.evaluate(async () => {
    await window.helm.automations.save({
      name: 'Monday site check', prompt: 'Check the local site.', workspace: null, brain: 'claude',
      model: 'sonnet', effort: 'default', access: 'ask', schedule: { kind: 'weekly', days: [1], time: '09:00' },
      notify: { finished: false, needsYou: true }, enabled: false
    })
  })

  const areas = {
    skills: ['extensions', 'Connectors'],
    sites: ['sites', 'All sites'],
    automations: ['automations', 'Active'],
    together: ['together', 'Friends'],
    knowledge: ['knowledge', 'Knowledge bases']
  }
  for (const [area, [name, label]] of Object.entries(areas)) {
    if (!baseline) {
      const firstFrame = await page.evaluate((item) => {
        document.querySelector(`[data-rail-item="${item}"]`).click()
        return new Promise((resolve) => requestAnimationFrame(() => resolve({
          sidebar: document.querySelector('[data-area-sidebar]')?.getAttribute('data-area-sidebar'),
          page: document.querySelector('[data-feature-page]')?.getAttribute('data-feature-page'),
          transitioning: document.documentElement.matches(':active-view-transition') ||
            document.getAnimations().some((animation) => animation.animationName === 'helm-view-in')
        })))
      }, area)
      assert.deepEqual(firstFrame, { sidebar: name, page: area, transitioning: false }, `${name} sidebar and page must swap on the first frame`)
    } else await rail(area).click()
    await page.locator(`[data-feature-page="${area}"] h1, [data-skills-page]`).first().waitFor()
    if (!baseline) {
      assert.equal(await sidebar().getByText('New chat', { exact: true }).count(), 0, `${name} must not show chat navigation`)
      await sidebar().getByText(label, { exact: true }).first().waitFor()
    }
    await shot(name)
    if (area === 'skills') {
      const installed = baseline ? page.locator('[data-extensions-installed]') : sidebar().getByRole('button', { name: 'Installed', exact: true })
      await installed.click()
      await page.locator('[data-installed-list]').waitFor()
      await shot('extensions-installed')
      if (baseline) await installed.click()
      else await sidebar().getByRole('button', { name: 'Skills', exact: true }).click()
    }
  }
  await page.keyboard.press(`${mod}+,`)
  await page.locator('[data-settings-title]').waitFor()
  await shot('settings')
  await page.keyboard.press(`${mod}+,`)
  if (baseline) {
    await rail('sites').click()
    assert.equal(await sidebar().getByText('New chat', { exact: true }).count(), 0, 'Sites must not show chat navigation')
  }
  await rail('sites').click()
  await sidebar().getByRole('button', { name: 'Harbor Studio', exact: true }).click()
  await page.locator('[data-site][data-area-selected]').waitFor()
  await sidebar().getByRole('button', { name: 'Search sites', exact: true }).click()
  const siteSearch = sidebar().getByRole('textbox', { name: 'Search sites', exact: true })
  await siteSearch.fill('does not match')
  await sidebar().getByText('No matching sites').waitFor()
  await siteSearch.press('Escape')
  await sidebar().getByRole('button', { name: 'Running', exact: true }).click()
  await rail('automations').click()
  await sidebar().getByRole('button', { name: 'Paused', exact: true }).click()
  await sidebar().getByRole('button', { name: 'Monday site check' }).waitFor()
  await rail('knowledge').click()
  await sidebar().getByRole('button', { name: 'Studio notes' }).click()
  await sidebar().getByRole('button', { name: 'Launch checklist' }).click()
  await page.getByText('Double-check the preview before publishing.').waitFor()
  await rail('together').click()
  await sidebar().getByRole('button', { name: 'Friends', exact: true }).click()
  await page.getByText('No friends here yet').waitFor()
  await rail('knowledge').click()
  await page.locator('[data-kb-preview="Launch checklist"]').waitFor()
  await rail('skills').click()
  await sidebar().getByRole('button', { name: 'Connectors', exact: true }).click()
  await rail('sites').click()
  assert.equal(await sidebar().getByRole('button', { name: 'Running', exact: true }).getAttribute('aria-current'), 'page')
  await rail('skills').click()
  assert.equal(await sidebar().getByRole('button', { name: 'Connectors', exact: true }).getAttribute('aria-current'), 'page')
  await rail('home').click()
  await sidebar().getByText('New chat', { exact: true }).waitFor()
  const modeSwitch = page.getByRole('switch', { name: 'Heroes workspace' })
  const switchBox = await modeSwitch.boundingBox()
  assert.equal(await modeSwitch.getAttribute('aria-checked'), 'false')
  await shot('mode-switch-code')
  const firstFrameMode = await modeSwitch.evaluate((item) => {
    item.click()
    return new Promise((resolve) => requestAnimationFrame(() => resolve({
      dots: !!document.querySelector('[data-dots-sidebar]'),
      code: !!document.querySelector('[data-codex-sidebar]'),
      transitioning: document.documentElement.matches(':active-view-transition')
    })))
  })
  assert.deepEqual(firstFrameMode, { dots: true, code: false, transitioning: false })
  const dock = () => page.locator('[data-dots-sidebar]')
  const currentDot = (name) => page.getByRole('textbox', { name: `Message ${name}` })
  await currentDot('Scout').waitFor()
  assert.equal(await page.locator('[data-rail], [data-codex-sidebar], [data-dots-roster], [data-feature-page=dots]').count(), 0)
  assert.deepEqual(await modeSwitch.boundingBox(), switchBox)
  assert.equal(await modeSwitch.getAttribute('aria-checked'), 'true')
  // The sidebar: 225 wide, round 30 pt search / + / grid buttons, the user's avatar and name at the foot.
  assert.equal((await dock().boundingBox()).width, 225)
  for (const selector of ['[data-dots-search-button]', '[data-dots-new]', '[data-dots-grid]']) {
    const box = await dock().locator(selector).boundingBox()
    assert.deepEqual([box.width, box.height], [30, 30])
    assert.ok(parseFloat(await dock().locator(selector).evaluate((el) => getComputedStyle(el).borderRadius)) >= 15, `${selector} is round`)
  }
  assert.equal(await dock().locator('[data-dots-row]').count(), 1)
  assert.equal(await dock().locator('[data-sidebar-footer] [data-blob]').evaluate((el) => el.getBoundingClientRect().width), 28)
  await shot('dots-home')
  await dock().locator('[data-sidebar-footer]').click()
  await page.getByRole('menuitem', { name: 'Activity', exact: true }).click()
  // No roster page: Activity is the shown dot's own activity panel.
  await page.locator('[data-dot-panel="activity"]').waitFor()
  assert.equal(await page.locator('[data-dots-roster], [data-feature-page=dots]').count(), 0)
  await dock().waitFor()
  await shot('dots-activity')
  await currentDot('Scout').waitFor()

  const composer = page.locator('[data-dots-desktop-composer]')
  if (process.platform === 'darwin') await checkMic(composer, '[data-dots-desktop-composer] textarea')
  await composer.getByRole('button', { name: 'Attach files' }).click()
  await composer.getByText('Plant care.txt').waitFor()
  const voiceCall = '[Helm voice call 725F9D48-8DA9-4756-8CFE-13F9237F2841] Reply in the language I spoke. Keep it short and conversational. Use plain text with no markdown.\n\nWater the basil.'
  await currentDot('Scout').fill(voiceCall)
  await composer.getByRole('button', { name: 'Send', exact: true }).click()
  await page.locator('[data-user-message]').getByText('Water the basil.').waitFor()
  await page.locator('[data-dot-working]').waitFor()
  assert.equal(await page.locator('[data-dot-working], [data-bot-status]').count(), 1)
  // Its one working line sits in the conversation right under the user's message, not above the
  // message box, and no reply
  // bubble is drawn before it has a word to read.
  const working = await page.evaluate(() => {
    const line = document.querySelector('[data-dot-working]')
    const users = document.querySelectorAll('[data-user-message]')
    const last = users[users.length - 1]
    return {
      inFlow: !!line?.closest('[data-chat-content]'),
      gap: line && last ? line.getBoundingClientRect().top - last.getBoundingClientRect().bottom : null,
      empty: [...document.querySelectorAll('[data-answer-text]')].filter((el) => !el.textContent.trim()).length
    }
  })
  assert.ok(working.inFlow, 'the working line is in the conversation')
  assert.ok(working.gap !== null && working.gap >= 0 && working.gap < 48, `the working line sits right under the user's message (gap ${working.gap})`)
  assert.equal(working.empty, 0, 'no empty reply bubble')
  await page.locator('[data-voice-call]').getByText('Voice call', { exact: true }).waitFor()
  assert.equal(await page.getByText('Reply in the language I spoke', { exact: false }).count(), 0)
  await page.locator('[data-attachment-file="Plant care.txt"]').waitFor()
  await page.locator('[data-dot-turn-time]').first().waitFor()
  // The Share pill copies the conversation.
  await page.locator('[data-dots-share]').click()
  const copied = await app.evaluate(() => globalThis.__helmTest.testSink.clipboard.at(-1))
  assert.match(copied, /You \(Voice call\): Water the basil/)
  assert.doesNotMatch(copied, /Helm voice call|Reply in the language I spoke/)

  // The profile menu opens the Dots computer overview. Choosing a Dot returns to its chat.
  await dock().locator('[data-sidebar-footer]').click()
  await page.getByRole('menuitem', { name: 'Heroes computer', exact: true }).click()
  await page.locator('[data-dots-computer-view] [data-dots-computer="not-connected"]').waitFor()
  await dock().getByRole('button', { name: 'Scout', exact: true }).click()
  await currentDot('Scout').waitFor()

  await dock().getByRole('button', { name: 'New Hero' }).click()
  const sheet = page.getByRole('dialog', { name: 'Create new Hero' })
  await sheet.getByRole('textbox', { name: 'Name' }).fill('Beacon')
  await sheet.getByRole('button', { name: 'Create', exact: true }).click()
  await currentDot('Beacon').waitFor()
  assert.equal(await page.locator('[data-dot-panel]').count(), 0)
  await currentDot('Beacon').fill('Remember this draft')
  await dock().getByRole('button', { name: 'Beacon', exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
  assert.equal(await dock().locator('[data-dots-pinned] [data-dots-avatar]').first().getAttribute('aria-label'), 'Beacon')

  const firstFrameDot = await dock().getByRole('button', { name: 'Scout', exact: true }).evaluate((avatar) => {
    avatar.click()
    return new Promise((resolve) => requestAnimationFrame(() => resolve({
      selected: avatar.getAttribute('aria-current'),
      composer: document.querySelector('[data-dots-desktop-composer] textarea')?.getAttribute('aria-label')
    })))
  })
  assert.deepEqual(firstFrameDot, { selected: 'page', composer: 'Message Scout' })
  await dock().getByRole('button', { name: 'Beacon', exact: true }).click()
  assert.equal(await currentDot('Beacon').inputValue(), 'Remember this draft')
  await dock().getByRole('button', { name: 'Scout', exact: true }).click()
  await dock().locator('[data-sidebar-footer]').click()
  await page.getByRole('menuitem', { name: 'Tinihero areas', exact: true }).hover()
  await page.getByRole('menuitem', { name: 'Sites', exact: true }).click()
  await sidebar().getByText('All sites', { exact: true }).waitFor()
  await rail('home').click()
  await currentDot('Scout').waitFor()
  await page.keyboard.press(`${mod}+1`)
  await sidebar().getByText('New chat', { exact: true }).waitFor()
  await page.keyboard.press(`${mod}+2`)
  await currentDot('Scout').waitFor()
  await page.keyboard.press(`${mod}+1`)
  await rail('sites').click()
  await sidebar().getByRole('button', { name: 'Sites', exact: true }).click()
  await page.getByRole('menuitemradio', { name: /^Dots/ }).click()
  await currentDot('Scout').waitFor()

  const beaconId = await dock().getByRole('button', { name: 'Beacon', exact: true }).getAttribute('data-dots-avatar')
  assert.ok(beaconId)
  await page.keyboard.press(`${mod}+1`)
  await sidebar().getByText('New chat', { exact: true }).waitFor()
  await page.keyboard.press(`${mod}+,`)
  await page.locator('[data-settings-title]').waitFor()
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.getAllWindows()[0].webContents.send('helm:notify:clicked', id), `dot_${beaconId}`)
  await currentDot('Beacon').waitFor()
  await page.locator('[data-dot-panel=activity]').waitFor()
  assert.equal(await page.locator('[data-codex-sidebar], [data-feature-page=dots], [data-settings-title]').count(), 0)
  await shot('dot-notification')
  await page.waitForTimeout(1800)
  await app.close()
  app = undefined
  page = await launch()
  await currentDot('Beacon').waitFor()
  await app.close()
  app = undefined
  // The Codex look (the default; Helm outline shares its layout): no rail; every area on the floating dock, ⌘3-5 still work.
  writeFileSync(join(env.HELM_USER_DATA, 'settings.json'), JSON.stringify({ appearance: { layout: 'codex', desktopMode: 'code' } }))
  page = await launch()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.locator('[data-code-sidebar]').waitFor()
  assert.equal(await page.locator('[data-rail]').count(), 0, 'the outline look has no icon rail')
  // The default Codex look: the sections layout in the Codex skin (no outline identity).
  assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.shell, document.documentElement.dataset.identity ?? null]), ['sections', null])
  // The floating dock: every pinned area one click away, "..." holds them all (pin + order), then Usage and Settings.
  const dockItem = (id) => page.locator(`[data-dock] [data-dock-item="${id}"]`)
  for (const area of ['automations', 'skills', 'sites', 'together', 'knowledge']) {
    await dockItem(area).click()
    await page.locator(`[data-feature-page="${area}"] h1, [data-skills-page]`).first().waitFor()
  }
  await dockItem('home').click()
  await page.locator('[data-code-sidebar] [data-code-new]').waitFor()
  await page.keyboard.press(`${mod}+3`)
  await page.locator('[data-feature-page], [data-skills-page]').first().waitFor()
  await dockItem('more').click()
  await page.locator('[data-areas-menu] [data-area-row="terminal"]').waitFor()
  await page.locator('[data-area-pin="terminal"]').click()
  await dockItem('terminal').waitFor()
  await page.keyboard.press('Escape')
  await dockItem('usage').click()
  await page.locator('[data-subscription-usage]').waitFor()
  await page.keyboard.press('Escape')
  await dockItem('settings').click()
  await page.locator('[data-settings-title]').waitFor()
  await dockItem('home').click()
  // Projects: a new one, a chat moved in through its menu, the project deleted (the chat comes back).
  await page.locator('[data-codex-home] textarea').fill('Plan the launch week')
  await page.keyboard.press('Enter')
  const row = page.locator('[data-code-sidebar] [data-chat-row]').first()
  await row.waitFor()
  // Where it is listed before: its folder's section, or Chats. A project never changes where it runs.
  const home = await row.evaluate((el) => el.closest('section')?.getAttribute('aria-label'))
  const chatId = await row.getAttribute('data-chat-row')
  await page.locator('[data-new-project]').click()
  await page.keyboard.type('Launch')
  await page.keyboard.press('Enter')
  const launchGroup = page.locator('[data-code-sidebar] [data-group="Launch"]')
  await launchGroup.waitFor()
  await row.click({ button: 'right' })
  await page.locator('[data-menu]').getByText('Move to project', { exact: true }).hover()
  await page.locator('[data-menu]').getByText('Launch', { exact: true }).click()
  await launchGroup.locator('[data-chat-row]').waitFor()
  assert.equal(await page.locator(`[data-code-sidebar] section[aria-label="${home}"] [data-chat-row="${chatId}"]`).count(), 0, 'the moved chat leaves its old section')
  await launchGroup.locator('[data-section-toggle]').click({ button: 'right' })
  await page.locator('[data-menu]').getByText('Delete project', { exact: true }).click()
  await page.locator(`[data-code-sidebar] section[aria-label="${home}"] [data-chat-row="${chatId}"]`).waitFor()
  assert.equal(await launchGroup.count(), 0)
  await app.close()
  app = undefined
  writeFileSync(join(env.HELM_USER_DATA, 'settings.json'), JSON.stringify({ appearance: { layout: 'classic', desktopMode: 'dots' } }))
  page = await launch()
  const classic = page.locator('[data-sidebar-nav]')
  await classic.locator('[data-nav-item="sites"]').click()
  await page.locator('[data-page="sites"]').waitFor()
  await classic.waitFor()
  assert.equal(await page.locator('[data-area-sidebar], [data-rail]').count(), 0)
  await page.locator('[data-sidebar-dot]').filter({ hasText: 'Beacon' }).click()
  await page.locator('[data-feature-page=dots] [data-dot-panel=activity]').waitFor()
  assert.equal(await dock().count(), 0)
  assert.deepEqual(errors, [])
  console.log('PASS: area sidebars, one Dots workspace, Activity, mode links, notifications, dot creation, the composer, restart, the Codex look sections layout (dock, pins, ⌘3, usage, settings, projects), and Classic.')
} finally {
  await app?.close()
  rmSync(scratch, { recursive: true, force: true })
}
