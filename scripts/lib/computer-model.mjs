/** Shared by the hidden computer tests and the benchmark. A cold start can save its first
 * preferences over a settings change, so check the saved model after reloading the window. */
export async function setupComputerModel(page, url) {
  await page.evaluate(async (url) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: 'dark' }, brains: { ...s.brains, custom: { baseUrl: url, model: 'fake-coder' } } })
  }, url)
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.getByLabel('Message').waitFor()
  const check = () => page.evaluate(async () => {
    const b = await window.helm.brains.setup(true)
    return { pi: b.pi, model: b.custom?.model ?? null, listed: b.keys.includes('custom') }
  })
  const setup = await check()
  console.log('Fake server after reload', setup)
  if (setup.model === 'fake-coder' && setup.listed && setup.pi) return
  await page.keyboard.press('Meta+,')
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).click({ force: true })
  await page.locator('summary[aria-label="Your own server settings"]').click()
  const row = page.locator('[data-setting="key-custom"]')
  await row.getByLabel('Server address').fill(url)
  await row.getByLabel('Model name').fill('fake-coder')
  await row.getByRole('button', { name: 'Save', exact: true }).click({ force: true })
  await row.getByRole('button', { name: 'Test' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
  const saved = await check()
  console.log('Fake server after Save', saved)
  if (saved.model !== 'fake-coder' || !saved.listed || !saved.pi) throw new Error('Fake server was not registered.')
}

export async function pickComputerModel(page, label) {
  const provider = label === 'Claude' ? 'anthropic' : 'custom'
  const tab = page.locator('[data-provider-tabs] [role="tab"][data-provider="' + provider + '"]')
  const item = page.locator('[role^="menuitem"]', { hasText: label }).first()
  const end = Date.now() + 30_000
  do {
    await page.locator('[aria-label^="Brain:"]').click({ force: true })
    await tab.click({ force: true })
    if (await item.waitFor({ timeout: 2000 }).then(() => true, () => false)) {
      await item.click({ force: true })
      return
    }
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
  } while (Date.now() < end)
  throw new Error(label + ' was not in the model menu.')
}
