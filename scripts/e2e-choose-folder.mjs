#!/usr/bin/env node
/**
 * Hidden end-to-end check of choosing a folder (docs/HANDOFF-choose-folder.md) on the REAL app, FakeEngine
 * (no AI usage), scratch profile and folders:
 *
 *   npm run package && node scripts/e2e-choose-folder.mjs
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-choose-folder.mjs --dev [--shots=<dir>]
 *
 * The system's folder window is answered by HELM_TEST_FOLDER (empty = Cancel). Drops are Chromium's own drag input,
 * so a real File with a real path. Never on screen (HELM_HIDDEN), never his real profile.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addWorkspace } from './lib/add-workspace.mjs'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shotDir = arg('shots')
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-folder-'))
if (shotDir) mkdirSync(shotDir, { recursive: true })

const pickedDir = join(out, 'picked-project')
const droppedDir = join(out, 'dropped-project')
const droppedFile = join(out, 'notes.txt')
mkdirSync(pickedDir)
mkdirSync(droppedDir)
const formDir = join(out, 'form-project')
mkdirSync(formDir)
const iconDir = join(out, 'with-icon')
mkdirSync(join(iconDir, 'public'), { recursive: true })
writeFileSync(join(iconDir, 'public', 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5" fill="#3a7"/></svg>')
writeFileSync(droppedFile, 'not a folder')

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_TEST_FOLDER: '',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_HOME: join(out, 'Helm'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000'
})
writeFileSync(env.HELM_ENV_FILE, '')
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(15_000)

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const mod = process.platform === 'win32' ? 'Control' : 'Meta'
const box = () => page.locator('[data-codex-home] textarea[aria-label="Message"], textarea[aria-label="Message"]').first()
const folder = () => page.locator('[data-folder-button]').getAttribute('aria-label')
const answer = (dir) => app.evaluate((_e, dir) => void (process.env.HELM_TEST_FOLDER = dir), dir)
const shot = async (name) => {
  if (!shotDir) return
  await sleep(300)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `${name}.png`), Buffer.from(b64, 'base64'))
}
/** The saved state; its save is debounced, so give it a moment first. */
const saved = async () => {
  await sleep(700)
  return page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? '{}'))
}
const projects = async () => (await saved()).projects ?? []
const inFolder = (name) => page.locator(`[data-folder-button][aria-label="Folder: ${name}"]`).waitFor()
/** Where the cursor is: the message box, and at which letter. */
const cursor = () => page.evaluate(() => {
  const el = document.activeElement
  return el?.getAttribute('aria-label') === 'Message' ? el.selectionStart : null
})
const choose = async () => {
  await page.locator('[data-folder-button]').click()
  await page.locator('[role^="menuitem"]', { hasText: 'Choose a folder' }).first().click()
}
const noForm = async () => (await page.locator('[role="dialog"][aria-modal="true"]').count()) === 0

const cdp = await page.context().newCDPSession(page)
/** Chromium's own drag input: the page gets real Files backed by these paths. */
async function drop(target, ...files) {
  const b = await target.boundingBox()
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2, data: { items: [], files, dragOperationsMask: 1 } }
  for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, ...at })
  await sleep(400)
}

let failed = false
try {
  await box().waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))

  // ------------------------------------------------------------ in a new chat, with a message half written
  await box().click()
  await page.keyboard.type('Make the menu bigger on phones')
  await drop(box(), droppedFile)
  record('new chat', 'a dropped file is attached', (await page.locator('textarea[aria-label="Message"]').inputValue()) === 'Make the menu bigger on phones' && (await page.getByText('notes.txt').count()) > 0)
  await page.evaluate(() => document.querySelector('textarea[aria-label="Message"]').setSelectionRange(8, 8))
  await page.locator('textarea[aria-label="Message"]').press('ArrowRight')
  const before = await saved()

  await choose()
  await sleep(500)
  const after = await saved()
  record('cancel', 'Cancel in the system window changes nothing', (after.projects ?? []).length === 0 && after.activeProjectId === before.activeProjectId && (await folder()) === 'Folder: No folder' && (await box().inputValue()) === 'Make the menu bigger on phones', await folder())

  await answer(pickedDir)
  await choose()
  await inFolder('picked-project')
  await sleep(300)
  record('pick', 'one pick and the new chat is in that folder, with no form', await noForm())
  record('pick', 'the text and the attached file are still there', (await box().inputValue()) === 'Make the menu bigger on phones' && (await page.getByText('notes.txt').count()) > 0, await box().inputValue())
  record('pick', 'the cursor is back in the message box where it was', (await cursor()) === 9, String(await cursor()))
  const picked = await saved()
  record('pick', 'the folder is in the list with its own name', picked.projects.length === 1 && picked.projects[0].name === 'picked-project' && picked.projects[0].path === pickedDir)
  record('pick', 'model, effort and access are as they were', JSON.stringify([picked.draft, picked.settings?.models]) === JSON.stringify([before.draft, before.settings?.models]))
  await shot('picked')

  await choose()
  await sleep(500)
  record('known', 'the same folder again is selected, never added twice', (await projects()).length === 1 && (await folder()) === 'Folder: picked-project')

  // ------------------------------------------------------------ the other ways in
  await answer(iconDir)
  await page.keyboard.press(`${mod}+o`)
  await inFolder('with-icon')
  record('ways', 'Cmd/Ctrl+O: pick, done', await noForm())
  const own = (await projects()).find((p) => p.path === iconDir)?.icon
  record('ways', "the project's own icon is used", own?.kind === 'image', JSON.stringify(own)?.slice(0, 60))
  await drop(page.locator('[data-workspace="with-icon"]').first(), droppedDir)
  await inFolder('dropped-project')
  record('ways', 'a folder dropped on the sidebar: done, and the text is still there', (await projects()).length === 3 && (await box().inputValue()) === 'Make the menu bigger on phones')
  await drop(box(), pickedDir)
  await inFolder('picked-project')
  record('ways', 'a folder dropped on the message box is where the chat works, not a file', (await projects()).length === 3 && (await page.locator('[data-codex-home], [data-composer]').first().getByText('picked-project', { exact: true }).count()) <= 1)
  await drop(page.locator('[data-workspace="with-icon"]').first(), droppedFile)
  record('ways', 'a file dropped on the sidebar says what to do', /drop a folder/i.test((await page.locator('body').innerText()) ?? ''))

  // ------------------------------------------------------------ creating a workspace has its form
  await answer(formDir)
  await addWorkspace(page, async (form) => {
    record('form', 'Add workspace: nothing joins the list before Add', (await projects()).length === 3)
    await form.getByLabel('Workspace name').fill('My bakery')
    await form.getByRole('button', { name: 'Emoji 🛒' }).click()
    await shot('add-workspace')
  })
  const made = (await projects()).find((p) => p.path === formDir)
  record('form', 'the workspace has the name and the icon he gave it', made?.name === 'My bakery' && made?.icon?.emoji === '🛒', JSON.stringify(made?.icon))
  await answer(pickedDir)
  await choose()
  await inFolder('picked-project')

  // ------------------------------------------------------------ a chat that has started
  await box().click()
  await page.keyboard.press('Enter')
  await page.locator('[data-chat-id]').first().waitFor()
  const id = await page.locator('[data-chat-id]').first().getAttribute('data-chat-id')
  await answer(droppedDir)
  await page.locator('[data-folder-button]').click()
  await shot('chat-menu')
  await page.locator('[role^="menuitem"]', { hasText: 'New task in another folder' }).click()
  await inFolder('dropped-project')
  const end = await saved()
  record('chat', 'its menu picks a folder for a NEW chat; this one stays in its own', (await page.locator('[data-chat-id]').count()) === 0 && end.projects.find((p) => p.id === end.chats[id].projectId)?.path === pickedDir)
} catch (err) {
  failed = true
  console.error('FAIL ', err)
  await shot('failure').catch(() => undefined)
} finally {
  await app.close().catch(() => undefined)
}
const bad = results.filter((r) => !r.pass)
console.log(`\n${results.length - bad.length}/${results.length} passed`)
process.exit(failed || bad.length ? 1 : 0)
