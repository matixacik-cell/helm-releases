/** Adds the folder HELM_TEST_FOLDER names through the sidebar's Add workspace form, as it is or with more done in it first. */
export async function addWorkspace(page, inTheForm) {
  await page.getByRole('button', { name: 'Add workspace' }).first().click()
  const form = page.locator('[data-add-workspace]')
  await form.locator('[data-add-workspace-select]').click()
  await form.locator('[data-add-workspace-zone="chosen"]').waitFor()
  await inTheForm?.(form)
  await form.locator('[data-add-workspace-confirm]').click()
  await form.waitFor({ state: 'detached' })
}
