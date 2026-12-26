#!/usr/bin/env node
// After npm run build:
// node scripts/safe-run.mjs node scripts/e2e-menu-width.mjs [--shot=/tmp/menu.png]
import assert from 'node:assert/strict'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const shot = process.argv.find((arg) => arg.startsWith('--shot='))?.slice(7)
assertSafeRun({ env: process.env })
const app = await _electron.launch({
  args: [root],
  cwd: root,
  env: {
    ...process.env,
    HELM_HIDDEN: '1',
    HELM_SCALE: '1',
    HELM_SHOTS: '1',
    HELM_SCENARIO: 'dots-title-menu',
    HELM_SHOTS_DIR: process.env.HELM_USER_DATA,
    HELM_SHOTS_SIZES: '1440x900,250x667',
    HELM_SHOTS_SETTLE: '30000'
  }
})

try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(5000)
  const title = page.locator('[data-dots-title-pill]')
  const tile = (id) => page.locator(`[data-dots-pinned-dot="${id}"]`)
  const openMenu = (name) => page.locator('[data-menu][data-state="open"]').and(page.getByRole('menu', { name, exact: true }))

  async function checkWidth(menu) {
    await menu.waitFor()
    const size = await menu.evaluate(async (el) => {
      // Placement is refreshed on the next frame after the menu or window changes size.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return {
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        left: el.offsetLeft,
        right: el.offsetLeft + el.offsetWidth,
        windowWidth: window.innerWidth
      }
    })
    assert.ok(size.scrollWidth <= size.clientWidth, `${await menu.getAttribute('aria-label')} scrolls sideways: ${JSON.stringify(size)}`)
    assert.ok(size.left >= 8 && size.right <= size.windowWidth - 8, `Menu crosses the window edge: ${JSON.stringify(size)}`)
    return size
  }

  await title.click()
  const titleMenu = openMenu('Personal Assistant')
  await titleMenu.waitFor()
  if (shot) await page.screenshot({ path: shot })
  await checkWidth(titleMenu)
  assert.deepEqual(await titleMenu.locator('[data-menu-label]').allTextContents(), [
    'Unpin', 'Change character', 'Activity and memory', 'Schedules and events', 'Watch computer', 'Copy chat'
  ])
  assert.equal(await titleMenu.locator('[data-menu-label]').evaluateAll((labels) =>
    labels.every((el) => el.scrollWidth <= el.clientWidth)), true, 'Every title menu label fits')

  await page.keyboard.press('Escape')
  const longName = 'W'.repeat(32)
  await tile('penny').click({ button: 'right' })
  await openMenu('Penny').getByRole('menuitem', { name: 'Rename Hero' }).click()
  const rename = page.getByRole('textbox', { name: 'Rename Penny' })
  await rename.fill(longName)
  await rename.press('Enter')
  await tile('penny').click()
  await title.click()
  await checkWidth(openMenu(longName))
  await page.keyboard.press('Escape')

  const primary = tile('scout')
  // Put the context menu at the far right to exercise flipping the submenu.
  await primary.evaluate((el) => el.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, button: 2, clientX: window.innerWidth - 1, clientY: 100
  })))
  const botMenu = openMenu('Personal Assistant')
  await checkWidth(botMenu)
  const replace = botMenu.getByRole('menuitem', { name: 'Replace with different Bot' })
  const replaceLabel = replace.locator('[data-menu-label]')
  assert.equal(await replaceLabel.evaluate((el) => el.scrollWidth <= el.clientWidth), true, 'Replace label fits')
  await replace.press('ArrowRight')
  const submenu = openMenu('Replace with different Bot')
  const wide = await checkWidth(submenu)
  assert.ok(wide.clientWidth > 196, 'A long label grows the submenu past its preferred width')

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(250, 667))
  await page.waitForFunction(() => window.innerWidth === 250)
  const narrow = await checkWidth(submenu)
  assert.ok(narrow.clientWidth < wide.clientWidth, 'A narrow window caps the submenu width')
  const truncation = await submenu.locator('[data-menu-label]').first().evaluate((el) => ({
    clipped: el.scrollWidth > el.clientWidth,
    ellipsis: getComputedStyle(el).textOverflow === 'ellipsis'
  }))
  assert.deepEqual(truncation, { clipped: true, ellipsis: true })
  console.log('PASS title menus and right-edge bot submenus fit without horizontal scrolling')
} finally {
  await app.close()
}
