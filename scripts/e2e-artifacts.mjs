#!/usr/bin/env node
/** Hidden, fake-brain test of the bundled writer and file cards. Build first. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const output = process.argv.find((arg) => arg.startsWith('--shots='))?.slice(8)
if (output) mkdirSync(output, { recursive: true })
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'helm-e2e-artifacts-')))
const dir = join(scratch, 'work')
mkdirSync(dir)

const spreadsheet = 'Operations budget.xlsx'
const pdf = 'Operations brief.pdf'
const word = 'Operations notes.docx'
const report = {
  title: 'Operations brief',
  paragraphs: ['January 2027', 'The budget covers equipment, software renewals and office supplies. Equipment accounts for most of the planned spend.']
}
const fixtures = [
  [spreadsheet, { columns: ['Category', 'Budget', 'Actual'], rows: [['Equipment', 2400, 2180], ['Software', 1200, 1090], ['Office supplies', 450, 490], ['Total', 4050, 3760]] }],
  [pdf, report],
  [word, report]
]
const files = fixtures.map(([name, data]) => {
  execFileSync(process.execPath, [join(root, 'out', 'main', 'document-cli.js'), '-', name], { cwd: dir, input: JSON.stringify(data) })
  return { path: name, name, status: 'added', binary: true, adds: 0, dels: 0, bytes: statSync(join(dir, name)).size }
})

const at = Date.now()
const chat = (id, title, prompt, reply, documents) => ({
  id, dir, title, projectId: null, brain: 'deepseek', access: 'full', running: false, needsYou: false, createdAt: at, updatedAt: at,
  timeline: [
    { kind: 'user', id: 'ask', text: prompt, at },
    { kind: 'text', id: 'reply', text: reply, done: true },
    { kind: 'changes', id: 'files', files: documents, saved: false }
  ]
})
const budget = chat('budget', 'January operations budget', 'Put the January budget in an Excel file and make a short PDF brief.', 'I created the Excel workbook with the budget and actuals, and a one-page PDF with the summary.', files.slice(0, 2))
const notes = chat('notes', 'Operations notes', 'Put the notes in a Word document.', 'I saved the notes as a Word document.', files.slice(2))

async function run(fallback) {
  const profile = join(scratch, fallback ? 'without-default' : 'with-default')
  mkdirSync(profile)
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ appearance: { layout: 'codex', theme: 'dark', desktopMode: 'code' }, profile: { name: 'Alex', onboarded: true } }))
  const env = {
    ...process.env,
    HELM_HIDDEN: '1', HELM_FAKE_ENGINE: '1', HELM_SCALE: '1',
    HELM_USER_DATA: profile, HELM_ENV_FILE: join(scratch, 'empty.env'),
    HELM_CHATS_DIR: join(scratch, 'chats'), HELM_HOME: join(scratch, 'Helm'),
    HELM_SKILLS_DIR: join(scratch, 'skills'), HELM_CLAUDE_DIR: join(scratch, 'claude'),
    HELM_WORKTREES_DIR: join(scratch, 'worktrees'), HELM_AUTOMATIONS_OS: 'off',
    HELM_TEST_ARTIFACT_NO_APP: fallback ? '1' : '0'
  }
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[key]
  writeFileSync(env.HELM_ENV_FILE, '')
  guardRun(env, { scratch })
  const app = await _electron.launch({ args: [root, '--mute-audio'], env, cwd: root })
  try {
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.locator('[data-codex-sidebar]').waitFor()
    await page.evaluate((chats) => localStorage.setItem('helm.state.v1', JSON.stringify({ projects: [], chats, draft: { brain: 'deepseek', access: 'full' } })), { budget, notes })
    await page.reload()
    await page.getByText(budget.title, { exact: true }).first().click()
    const card = (name) => page.locator(`[data-artifact-card="${name}"]`)
    const open = (name) => card(name).getByRole('button', { name: 'Open', exact: true })
    const preview = (name) => card(name).getByRole('button', { name: 'Preview', exact: true })
    const panel = page.getByRole('complementary', { name: 'Preview', exact: true })
    const close = () => panel.getByRole('button', { name: 'Close preview', exact: true }).click()
    const shot = async (name) => {
      if (!output) return
      await page.waitForTimeout(300)
      const png = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
      writeFileSync(join(output, name + '.png'), Buffer.from(png, 'base64'))
    }
    await card(pdf).waitFor()
    assert.match(await card(spreadsheet).innerText(), /XLSX · [\d.]+ KB/)
    for (const [file, type] of [[spreadsheet, 'xlsx'], [pdf, 'pdf']]) {
      const icon = card(file).locator(`img[data-artifact-icon="${type}"]`)
      await icon.evaluate((image) => image.decode())
      assert.equal(await icon.evaluate((image) => image.getBoundingClientRect().width), 40)
    }
    if (!fallback) {
      await shot('files-1440x900')
      const button = open(spreadsheet)
      const before = await button.evaluate((element) => getComputedStyle(element).backgroundColor)
      await button.hover()
      await shot('files-hover-1440x900')
      await page.waitForTimeout(160)
      const after = await button.evaluate((element) => getComputedStyle(element).backgroundColor)
      assert.notEqual(after, before)
      await button.click()
      assert.deepEqual(await app.evaluate(() => globalThis.__helmTest.testSink.opened), [join(dir, spreadsheet)])
      await card(pdf).getByRole('button', { name: /^Show in / }).click()
      assert.deepEqual(await app.evaluate(() => globalThis.__helmTest.testSink.revealed), [join(dir, pdf)])
      await preview(spreadsheet).click()
      await panel.getByRole('cell', { name: 'Equipment', exact: true }).waitFor()
    } else {
      await open(spreadsheet).click()
      await panel.getByRole('cell', { name: 'Equipment', exact: true }).waitFor()
      await shot('excel-preview-1440x900')
      await close()
      await open(pdf).click()
      await panel.locator('[data-artifact-pdf] canvas:not([hidden])').waitFor()
      await shot('pdf-preview-1440x900')
      await close()
      await page.getByText(notes.title, { exact: true }).first().click()
      await open(word).click()
      await panel.getByText('Equipment accounts', { exact: false }).waitFor()
      assert.deepEqual(await app.evaluate(() => globalThis.__helmTest.testSink.opened), [])
    }
    assert.deepEqual(errors, [])
    console.log(fallback ? 'PASS Excel, PDF and Word opened in Tinihero with no default app' : 'PASS Open, Show in Finder and explicit Preview')
  } finally {
    await app.close()
  }
}

try {
  await run(false)
  await run(true)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
