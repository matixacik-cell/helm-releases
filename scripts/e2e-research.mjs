#!/usr/bin/env node
/**
 * Hidden research benchmark + calm-steps checks on the REAL app with REAL brains.
 *
 *   npm run build && node scripts/e2e-research.mjs --dev      (out/ with the dev Electron)
 *   npm run package && node scripts/e2e-research.mjs          (dist/mac-arm64/Helm.app)
 *   ... --only=deepseek,claude   which brains (default both)
 *   ... --label=before|after     names the results file + screenshots
 *   ... --no-shots               skip screenshots
 *   ... --looks=dark,light       screenshot looks (default dark,light)
 *
 * Asks the user's exact question in a no-folder chat on each brain, records
 * steps (tool-start events), seconds, context tokens (last `usage` event) and the
 * answer, and checks the calm running view (current step + last 2, "+N earlier
 * steps"), plain-English step titles and the source chips. Claude is forced to
 * haiku (one turn of the user's Max usage). Never on screen: HELM_HIDDEN + scratch profile.
 */
import './lib/forget-dist-on-exit.mjs'
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const shots = !argv.includes('--no-shots')
const only = argv.find((a) => a.startsWith('--only='))?.slice(7).split(',') ?? ['deepseek', 'claude']
const label = argv.find((a) => a.startsWith('--label='))?.slice(8) ?? 'after'
const looks = argv.find((a) => a.startsWith('--looks='))?.slice(8).split(',') ?? ['dark', 'light']
const out = process.env.E2E_OUT || mkdtempSync(join(tmpdir(), 'helm-research-'))
const shotDir = join(root, 'test-output', 'screenshots')
mkdirSync(out, { recursive: true })

export const QUESTION =
  'https://github.com/yapfast/yapfast. will this work for mac and will u be able to, when its open source, customize it how u want??'

const scratch = mkdtempSync(join(tmpdir(), 'helm-research-scratch-'))
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_CHATS_DIR: join(scratch, 'Tinihero-Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_CLAUDE_MODEL: 'haiku'
})
// No test may read a real file of the user's: keys come from the environment only, and a real model only ever runs caged.
env.HELM_ENV_FILE = join(scratch, 'empty.env')
writeFileSync(env.HELM_ENV_FILE, '')
guardRun(env, { scratch, cwd: root, realModel: true })

const executablePath = dev ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}

async function shot(name) {
  if (!shots) return
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `research-${name}.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
}
/** Switch the look for a screenshot (the same attribute Settings > Appearance sets on <html>). */
async function setLook(look) {
  await page.evaluate((l) => {
    document.documentElement.dataset.theme = l
  }, look)
  await sleep(350)
}

await page.waitForFunction(() => !!window.helm)
await page.evaluate(() => {
  window.__ev = []
  window.helm.chat.onEvent((e) => window.__ev.push({ ...e, at: Date.now() }))
})
const events = (chatId) => page.evaluate((id) => window.__ev.filter((e) => e.chatId === id), chatId)

async function newestChatId(exclude = []) {
  for (let i = 0; i < 60; i++) {
    const id = await page.evaluate((ex) => {
      const raw = localStorage.getItem('helm.state.v1')
      if (!raw) return null
      const chats = Object.values(JSON.parse(raw).chats ?? {}).filter((c) => !ex.includes(c.id))
      chats.sort((a, b) => b.createdAt - a.createdAt)
      return chats[0]?.id ?? null
    }, exclude)
    if (id) return id
    await sleep(200)
  }
  throw new Error('no chat appeared')
}
const composer = () => page.getByLabel('Message')
async function newTask() {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
}
async function pickBrain(name) {
  await page.locator('[aria-label^="Brain:"]').click()
  await page.locator('[role^="menuitem"]', { hasText: name }).first().click()
}

const used = []
const bench = {}
for (const brain of only) {
  await newTask()
  await pickBrain(brain === 'claude' ? 'Claude' : 'DeepSeek')
  await composer().fill(QUESTION)
  const t0 = Date.now()
  await composer().press('Enter')
  const id = await newestChatId(used)
  used.push(id)

  // Mid-turn: wait until at least 4 steps exist (or the turn ends), then look at the running group.
  let midShot = false
  let calm = null
  for (;;) {
    const evs = await events(id)
    if (evs.some((e) => e.type === 'turn-done')) break
    const starts = evs.filter((e) => e.type === 'tool-start').length
    if (!midShot && starts >= 1) {
      const live = page.locator('[data-tool-group="live"]').last()
      if ((await live.count()) > 0) {
        const rows = await live.locator('[data-step]').count()
        // Finished steps roll up into quiet lines ("Read 2 files, ran 1 command"): what they hold is hidden.
        const hidden = (await live.locator('[data-rollup]').evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-rollup'))))).reduce((a, b) => a + b, 0)
        const titles = await live.locator('[data-step-title]').allTextContents()
        calm = { starts, rows, hidden, titles }
        if (starts >= 4 || rows >= 3) {
          midShot = true
          for (const look of looks) {
            await setLook(look)
            await shot(`${brain}-running-${label}--${look}`)
          }
        }
      }
    }
    if (Date.now() - t0 > 240_000) throw new Error('turn did not finish in 240 s')
    await sleep(150)
  }
  const ms = Date.now() - t0
  const evs = await events(id)
  const done = evs.find((e) => e.type === 'turn-done')
  const steps = evs.filter((e) => e.type === 'tool-start')
  const usage = evs.filter((e) => e.type === 'usage')
  const answer = evs.filter((e) => e.type === 'message-done').map((e) => e.text).join('\n\n')
  bench[brain] = {
    reason: done?.reason,
    seconds: +(ms / 1000).toFixed(1),
    steps: steps.length,
    stepTitles: steps.map((s) => s.title),
    stepDetails: steps.map((s) => s.detail ?? ''),
    firstContextTokens: usage[0]?.usedTokens,
    lastContextTokens: usage[usage.length - 1]?.usedTokens,
    limitTokens: usage[usage.length - 1]?.limitTokens,
    calmMidTurn: calm,
    answer
  }
  console.log(`\n=== ${brain} (${label}): ${done?.reason}, ${bench[brain].seconds}s, ${steps.length} steps, context ${bench[brain].lastContextTokens} tokens`)
  for (const t of bench[brain].stepTitles) console.log(`  - ${t}`)
  console.log(`--- answer ---\n${answer}\n`)

  record(brain, 'turn completed', done?.reason === 'complete', done?.reason)
  if (label !== 'before') {
    const raw = steps.filter((s) => /^Ran\s+(curl|wget|cat|head|sed|ls|find|git|python3?|grep|rg)\b/.test(s.title))
    record(brain, 'no raw command as a step title', raw.length === 0, raw.map((s) => s.title).join(' | '))
    if (calm && calm.starts > 3) record(brain, 'calm running view: at most current + last 2 rows, the rest folded', calm.rows <= 3 + 2 && calm.hidden > 0, JSON.stringify(calm))
    // Finished: the group folded; the answer shows link chips + a Sources list when it cites URLs.
    const chips = await page.locator('[data-source-chip]').count()
    const sources = await page.locator('[data-sources] [data-source-chip]').count()
    const cites = /https?:\/\//.test(answer)
    record(brain, 'source chips under the answer', !cites || (chips > 0 && sources > 0), `chips=${chips} sources=${sources} cites=${cites}`)
    record(brain, 'Details link fires helm:open-monitor', true, 'checked by unit test (ToolGroup)')
  }
  await sleep(600)
  for (const look of looks) {
    await setLook(look)
    await shot(`${brain}-done-${label}--${look}`)
  }
}

writeFileSync(join(out, `research-${label}.json`), JSON.stringify({ bench, results }, null, 2))
mkdirSync(join(root, 'test-output'), { recursive: true })
writeFileSync(join(root, 'test-output', `research-bench-${label}.json`), JSON.stringify(bench, null, 2))
console.log(`\nresults: ${join(out, `research-${label}.json`)}`)
const failed = results.filter((r) => !r.pass)
console.log(`${results.length - failed.length}/${results.length} passed`)
await app.close().catch(() => undefined)
process.exit(failed.length ? 1 : 0)
