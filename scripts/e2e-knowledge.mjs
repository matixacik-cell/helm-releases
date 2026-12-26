#!/usr/bin/env node
/**
 * Hidden end-to-end test of KNOWLEDGE BASES in the real app, on the free path:
 * the API-key brain (bundled Pi) against a local fake OpenAI-compatible server
 * (scripts/lib/fake-openai.mjs): no key, no cost, no Claude usage.
 *
 *   npm run package && npm run e2e:knowledge        (drives dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-knowledge.mjs --dev    (drives out/ with the dev Electron)
 *   --exe=<Helm executable>  --shots=<dir>  --no-shots
 *
 * Never on screen, never a sound: HELM_HIDDEN=1, scratch profile, scratch ~/Helm
 * (so ~/Helm/Knowledge is scratch too), scratch chats folder, an empty .env.
 *
 *   k1  the Knowledge page shows the dashed empty state; Create makes a base (a plain folder)
 *   k2  "Add knowledge > A folder…" ingests the fixture folder (md, txt, csv, html; junk skipped)
 *   k3  the page's "Search files" finds a passage by its words
 *   k4  a Pi chat with "@Bakery docs" attaches the base; the model calls `helm-knowledge search`;
 *       the answer carries the passage; a "Sources" citation chip shows under it
 *   k5  attach to a workspace from the base's header: the card lists the workspace
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addWorkspace } from './lib/add-workspace.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const dev = argv.includes('--dev')
const shots = !argv.includes('--no-shots')
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe} (run npm run package, or pass --dev)`)
  process.exit(2)
}
mkdirSync(shotDir, { recursive: true })

// ------------------------------------------------------------- scratch world
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-knowledge-'))
const helmHome = join(scratch, 'Tinihero-Home')
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const docs = join(scratch, 'Bakery docs')
mkdirSync(join(docs, 'recipes'), { recursive: true })
mkdirSync(join(docs, 'node_modules', 'junk'), { recursive: true })
writeFileSync(join(docs, 'node_modules', 'junk', 'x.md'), 'never indexed')
writeFileSync(
  join(docs, 'handbook.md'),
  '# Harbor Lights handbook\n\nWelcome to the bakery.\n\n## Refund policy\n\nCustomers get a full refund within 14 days if a cake arrives damaged. Bring the receipt.\n\n## Opening hours\n\nWe open at 6am every weekday.\n'
)
writeFileSync(join(docs, 'notes.txt'), 'The sourdough starter is called Bubbles and lives in the walk-in fridge.\n')
writeFileSync(join(docs, 'prices.csv'), 'item,price\ncroissant,3.50\nbaguette,2.80\n')
writeFileSync(join(docs, 'about.html'), '<html><head><title>About</title></head><body><nav>menu</nav><main><h1>Our story</h1><p>Founded in 1987 by the Marsh family.</p></main></body></html>')
writeFileSync(join(docs, 'recipes', 'focaccia.md'), '# Focaccia\n\nRosemary, flaky salt, olive oil. Proof for 18 hours.\n')
const site = join(scratch, 'harbor-site')
mkdirSync(site)
writeFileSync(join(site, 'index.html'), '<!doctype html><title>Harbor</title>')

const fake = await startFakeOpenAI({ model: 'fake-coder' })
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: helmHome,
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_TEST_KNOWLEDGE: docs,
  HELM_TEST_FOLDER: site,
  HELM_UPDATE_DELAY_MS: '600000'
})

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 240)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)

/** Dark AND light shot of the current screen (toasts gone first: they last 3.2 s). */
async function shot(name) {
  if (!shots) return
  await sleep(3400)
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme)
    await sleep(500)
    const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    const file = join(shotDir, `real-knowledge-${name}${theme === 'light' ? '--light' : ''}.png`)
    writeFileSync(file, Buffer.from(b64, 'base64'))
    console.log(`shot: ${file}`)
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
}
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
const composer = () => page.getByLabel('Message')
/** The sidebar's "Knowledge" row (helm-ux's nav; a second click would close the page, so only when closed). */
async function openKnowledge() {
  if (await page.locator('[data-feature-page="knowledge"]').count()) return
  await page.locator('[data-nav-item="knowledge"]').click()
  await page.locator('[data-feature-page="knowledge"]').waitFor()
}

try {
  // Skip the first-run screen; record every engine event.
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  await composer().waitFor()
  // The free brain: "Other (OpenAI-compatible)" pointed at the fake server (same as e2e-win step s).
  await page.getByRole('button', { name: /^Settings and more/ }).click()
  await page.getByRole('menuitem', { name: /^Settings/ }).click()
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).click()
  await page.locator('summary[aria-label="Your own server settings"]').click()
  const row = page.locator('[data-setting="key-custom"]')
  await row.getByLabel('Server address').fill(fake.url)
  await row.getByLabel('Model name').fill('fake-coder')
  await row.getByRole('button', { name: 'Save', exact: true }).click()
  await row.getByRole('button', { name: 'Check' }).waitFor()
  await sleep(800)
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })

  // ----------------------------------------------------------- k1 empty state + Create
  await openKnowledge()
  await page.locator('[data-kb-empty]').waitFor()
  record('k1', 'the Knowledge page shows the dashed empty state', true)
  await shot('empty')
  await page.locator('[data-kb-empty] [data-kb-create]').click()
  await page.getByLabel('Name', { exact: true }).fill('Bakery docs')
  await page.locator('[data-knowledge-dialog]').getByRole('button', { name: 'Create', exact: true }).click()
  await page.locator('[data-kb-base="Bakery docs"]').waitFor()
  const kbDir = join(helmHome, 'Knowledge', 'Bakery docs')
  record('k1', 'Create makes a plain folder with knowledge.json', existsSync(join(kbDir, 'knowledge.json')), kbDir)

  // ----------------------------------------------------------- k2 add the fixture folder
  await page.locator('[data-kb-add]').click()
  await page.getByRole('menuitem', { name: /A folder/ }).click()
  await page.locator('[data-kb-source="handbook.md"]').waitFor({ timeout: 30_000 })
  const titles = await page.locator('[data-kb-source]').evaluateAll((els) => els.map((e) => e.getAttribute('data-kb-source')).sort())
  record('k2', 'the folder is ingested (md, txt, csv, html, a subfolder; node_modules skipped)', JSON.stringify(titles) === JSON.stringify(['about.html', 'focaccia.md', 'handbook.md', 'notes.txt', 'prices.csv']), JSON.stringify(titles))
  const copied = existsSync(join(kbDir, 'files', 'Bakery docs', 'recipes', 'focaccia.md')) && existsSync(join(kbDir, 'text'))
  record('k2', 'copies live in files/, extracted HTML text is cached as .md in text/', copied, readdirSync(join(kbDir, 'files', 'Bakery docs')).join(','))
  await page.locator('[data-kb-source="handbook.md"]').click()
  await page.locator('[data-kb-preview="handbook.md"]').getByText('full refund within 14 days').waitFor()
  await shot('base')

  // ----------------------------------------------------------- k3 search inside the base
  await page.getByLabel('Search files').fill('sourdough starter')
  await page.locator('[data-kb-source="notes.txt"]').getByText(/Bubbles/).waitFor()
  const shownAfter = await page.locator('[data-kb-source]').count()
  record('k3', '"Search files" finds the passage by its words (full-text)', shownAfter === 1, `${shownAfter} shown`)
  await page.getByLabel('Search files').fill('')

  // ----------------------------------------------------------- k4 a Pi chat cites it
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
  // The saved server shows in the picker once the brains list refreshes: reopen until it does.
  const fakeItem = page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first()
  for (let i = 0; i < 15; i++) {
    await page.locator('[aria-label^="Brain:"]').click()
    await page.locator('[role="tab"][data-provider="custom"]').click({ timeout: 2_000 }).catch(() => undefined)
    if (await fakeItem.waitFor({ timeout: 2_000 }).then(() => true, () => false)) break
    await page.keyboard.press('Escape')
    await sleep(500)
  }
  await fakeItem.click()
  const before = await page.evaluate(() => Object.keys(JSON.parse(window.helm.state.loadSync() ?? '{}').chats ?? {}))
  await composer().fill('@Bakery docs search knowledge refund policy damaged cake')
  await composer().press('Enter')
  let id = null
  for (let i = 0; i < 100 && !id; i++) {
    await sleep(200)
    id = await page.evaluate((ex) => Object.keys(JSON.parse(window.helm.state.loadSync() ?? '{}').chats ?? {}).find((c) => !ex.includes(c)) ?? null, before)
  }
  for (let i = 0; i < 400; i++) {
    if ((await events(id)).some((e) => e.type === 'turn-done')) break
    await sleep(250)
  }
  const evs = await events(id)
  const answer = evs.filter((e) => e.type === 'message-done').map((e) => e.text).join('\n')
  const tool = evs.find((e) => e.type === 'tool-start')
  record('k4', 'the brain got the knowledge tool and ran it', /helm-knowledge search/.test(tool?.detail ?? '') || /Searched knowledge/.test(tool?.title ?? ''), `${tool?.title} | ${tool?.detail}`)
  record('k4', 'the answer carries the passage from the base', /full refund within 14 days/.test(answer) && /Bakery docs\/files\/Bakery docs\/handbook\.md/.test(answer), answer.slice(0, 200))
  const cited = evs.find((e) => e.type === 'knowledge-sources')
  record('k4', 'a knowledge-sources event lists handbook.md', !!cited?.sources.some((s) => s.title === 'handbook.md'), JSON.stringify(cited?.sources?.map((s) => s.title)))
  await page.locator('[data-citation="handbook.md"]').waitFor({ timeout: 10_000 }).catch(() => undefined)
  record('k4', 'a "Sources" citation chip shows under the answer', (await page.locator('[data-citation="handbook.md"]').count()) === 1)
  record('k4', 'the composer shows the attached base as a chip', (await page.locator('[data-knowledge-chip="Bakery docs"]').count()) === 1)
  await page.getByText(/^Ran 1 (tool|command)/).first().click({ timeout: 5_000 }).catch(() => undefined)
  await page.getByText(/Searched knowledge for/).first().waitFor({ timeout: 5_000 }).catch(() => undefined)
  const toolTitle = await page.getByText(/Searched knowledge for/).count()
  record('k4', 'the step row reads "Searched knowledge for …"', toolTitle > 0, toolTitle ? '' : (await page.locator('[data-chat-scroller]').first().innerText().catch(() => '')).slice(0, 400))
  const sys = fake.log.length > 0
  record('k4', 'the fake server answered (no real model, no cost)', sys)
  await shot('chat-cited')

  // ----------------------------------------------------------- k5 attach to a workspace
  // The folder comes from HELM_TEST_FOLDER.
  await addWorkspace(page)
  await sleep(600)
  await openKnowledge()
  await page.locator('[data-kb-card="Bakery docs"]').click()
  await page.locator('[data-kb-workspaces]').click()
  await page.getByRole('menuitemradio', { name: /harbor-site/ }).click()
  await page.keyboard.press('Escape')
  await page.locator('[data-feature-page="knowledge"]').getByRole('button', { name: 'Knowledge', exact: true }).click()
  const card = page.locator('[data-kb-card="Bakery docs"]')
  await card.getByText('harbor-site').waitFor({ timeout: 10_000 }).catch(() => undefined)
  const cardText = (await card.textContent()) ?? ''
  record('k5', 'the card shows items, size and the attached workspace', /5 items/.test(cardText) && /harbor-site/.test(cardText), cardText)
  await shot('list')
} catch (err) {
  record('!', 'unexpected error', false, err instanceof Error ? err.stack : String(err))
  await shot('error').catch(() => undefined)
} finally {
  const passed = results.filter((r) => r.pass).length
  console.log(`\n${passed}/${results.length} passed`)
  await app.close().catch(() => undefined)
  fake.close()
  // Disk is shared by several builders: never leave the scratch world behind (--keep keeps it).
  if (argv.includes('--keep')) writeFileSync(join(scratch, 'results.json'), JSON.stringify(results, null, 2))
  else rmSync(scratch, { recursive: true, force: true })
  process.exitCode = passed === results.length ? 0 : 1
}
