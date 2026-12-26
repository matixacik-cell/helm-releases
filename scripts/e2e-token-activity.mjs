#!/usr/bin/env node
/**
 * Hidden end-to-end test of Profile's token grid on the REAL app (FakeEngine, no
 * AI usage, no model anywhere), reading a scratch Claude folder and scratch Pi sessions:
 *
 *   npm run package && npm run e2e:token-activity     (drives dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-token-activity.mjs --dev
 *
 * Steps: the reader thread starts from the packaged app; a day's total, split and
 * tooltip; cache reads, forks and the ledger never add twice; the cache holds no
 * content; a relaunch adds only new data; no Claude folder at all still works.
 * Never on screen (HELM_HIDDEN), never the user's real ~/.claude or profile.
 */
import './lib/forget-dist-on-exit.mjs'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const keep = argv.includes('--keep')
const exe = argv.find((a) => a.startsWith('--exe='))?.slice(6)
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-tokens-'))
const userData = join(out, 'userData')
const claudeDir = join(out, 'claude')

const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const today = new Date()
today.setHours(12, 0, 0, 0)
const earlier = new Date(today)
earlier.setDate(today.getDate() - 3)
const tipDate = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' })

// ---------------------------------------------------------------- fixtures
const usage = (input, cw, output) => ({ input_tokens: input, cache_creation_input_tokens: cw, output_tokens: output, cache_read_input_tokens: 500_000_000 })
const claude = (id, u, when = today) =>
  `${JSON.stringify({ type: 'assistant', timestamp: when.toISOString(), message: { id, model: 'claude-opus-5-5', role: 'assistant', content: [{ type: 'text', text: 'SECRET-E2E-WORDS' }], usage: u } })}\n`
const session = join(claudeDir, 'projects', '-scratch-site', 'one.jsonl')
const fork = join(claudeDir, 'projects', '-scratch-site', 'fork.jsonl')
const sub = join(claudeDir, 'projects', '-scratch-site', 'one', 'subagents', 'agent-a.jsonl')
mkdirSync(dirname(sub), { recursive: true })
writeFileSync(session, claude('m1', usage(1_000_000, 3_500_000, 1)) + claude('m1', usage(1_000_000, 3_500_000, 2_500_000)) + claude('old', usage(100_000, 0, 0), earlier))
writeFileSync(fork, claude('m1', usage(1_000_000, 3_500_000, 2_500_000)))
writeFileSync(sub, claude('m2', usage(300_000, 0, 500_000)))

// One DeepSeek reply: in a saved Pi session AND in Helm's ledger, as a live chat leaves it.
const piMessage = { role: 'assistant', model: 'deepseek-v4-flash', timestamp: today.getTime(), content: [{ type: 'text', text: 'SECRET-E2E-WORDS' }], usage: { input: 1_000_000, output: 300_000, cacheRead: 40_000_000, cacheWrite: 0 } }
mkdirSync(join(userData, 'pi-sessions'), { recursive: true })
writeFileSync(join(userData, 'pi-sessions', 's.jsonl'), `${JSON.stringify({ type: 'message', id: 'a', timestamp: today.toISOString(), message: piMessage })}\n`)
mkdirSync(join(userData, 'token-activity'), { recursive: true })
writeFileSync(join(userData, 'token-activity', 'engine-ledger.jsonl'), `${JSON.stringify({ key: `p:deepseek-v4-flash:${today.getTime()}:1000000:0:300000`, at: today.getTime(), model: 'deepseek-v4-flash', input: 1_000_000, cacheWrite: 0, output: 300_000 })}\n`)

// ---------------------------------------------------------------- launch hidden
const baseEnv = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete baseEnv[k]
writeFileSync(join(out, 'empty.env'), '')
const executablePath = dev ? undefined : (exe ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

async function launch(claude, data) {
  const env = {
    ...baseEnv,
    HELM_HIDDEN: '1',
    HELM_FAKE_ENGINE: '1',
    HELM_USER_DATA: data,
    HELM_ENV_FILE: join(out, 'empty.env'),
    HELM_CHATS_DIR: join(out, 'chats'),
    HELM_HOME: join(out, 'Helm'),
    HELM_SKILLS_DIR: join(out, 'skills'),
    HELM_CLAUDE_DIR: claude,
    HELM_WORKTREES_DIR: join(out, 'worktrees'),
    HELM_UPDATE_DELAY_MS: '600000000'
  }
  const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.getByLabel('Message').waitFor()
  await page.locator('[data-sidebar-footer]').click()
  await page.locator('[role="menu"][aria-label="Settings and more"] [role="menuitem"]', { hasText: 'Profile' }).click()
  await page.locator('[data-settings-page="Profile"]').waitFor()
  return { app, page }
}

const results = []
const record = (name, pass, detail = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`)
}
const totalIs = (page, text) => page.locator('[data-heatmap-total]', { hasText: text }).waitFor()
const tip = async (page, day) => {
  await page.locator('[data-settings-page="Profile"] h2').first().hover()
  await page.locator(`[data-day="${day}"]`).hover()
  return page.locator('[data-heatmap-tip]').evaluate((el) => ({
    date: el.querySelector('time')?.textContent,
    providers: Array.from(el.querySelectorAll('[data-heatmap-provider]'), (row) => [
      row.getAttribute('data-heatmap-provider'),
      row.querySelector('[data-brand]')?.getAttribute('data-brand'),
      row.querySelector('dd')?.textContent
    ]),
    total: el.querySelector('[data-heatmap-tip-total] dd')?.textContent ?? null,
    empty: el.querySelector('p')?.textContent ?? null
  }))
}
const checkTip = (actual, date, providers, total = null, empty = null) =>
  JSON.stringify(actual) === JSON.stringify({ date: tipDate.format(date), providers, total, empty })
const levelOf = (page, day) => page.locator(`[data-day="${day}"]`).getAttribute('data-level')

let running = null
try {
  // ------------------------------------------------------------ cold
  running = await launch(claudeDir, userData)
  let { page } = running
  await totalIs(page, '9.2M tokens in the last year')
  record('the reader thread ran from this build; the line under the grid has the year total', true, (await page.locator('[data-heatmap-total]').textContent()) ?? '')
  const cold = await tip(page, dayKey(today))
  record('tooltip: dated provider rows with marks and total; cache reads, fork and ledger copy excluded',
    checkTip(cold, today, [['Claude', 'claude', '7.8M'], ['DeepSeek', 'deepseek', '1.3M']], '9.1M'), JSON.stringify(cold))
  const small = await tip(page, dayKey(earlier))
  record('one provider hides the total', checkTip(small, earlier, [['Claude', 'claude', '100k']]), JSON.stringify(small))
  record('today and the quiet day have colors; both are on the grid', Number(await levelOf(page, dayKey(today))) === 4 && Number(await levelOf(page, dayKey(earlier))) >= 1)
  const empty = new Date(today)
  empty.setDate(today.getDate() - 1)
  record('a day with nothing stays empty', (await levelOf(page, dayKey(empty))) === '0' &&
    checkTip(await tip(page, dayKey(empty)), empty, [], null, 'No tokens'))
  await running.app.close()
  running = null
  const cacheFile = join(userData, 'token-activity', 'cache.json')
  const cached = readFileSync(cacheFile, 'utf8')
  record('the cache has numbers only: no content, no folder names', !cached.includes('SECRET') && !cached.includes('scratch-site') && !cached.includes(out), `${cached.length} bytes`)

  // ------------------------------------------------------------ warm + new data
  appendFileSync(session, claude('m3', usage(900_000, 0, 0)))
  running = await launch(claudeDir, userData)
  page = running.page
  await totalIs(page, '10.1M tokens in the last year')
  const warm = await tip(page, dayKey(today))
  record('a relaunch adds only the new reply',
    checkTip(warm, today, [['Claude', 'claude', '8.7M'], ['DeepSeek', 'deepseek', '1.3M']], '10M'), JSON.stringify(warm))
  await running.app.close()
  running = null

  // ------------------------------------------------------------ a new install
  running = await launch(join(out, 'no-such-claude'), join(out, 'friend-data'))
  page = running.page
  await totalIs(page, '0 tokens in the last year')
  record('no Claude folder at all: an empty grid, no error', (await page.locator('[data-heatmap] [data-level="0"]').count()) > 300)
} catch (e) {
  record('run finished', false, e instanceof Error ? e.message : String(e))
} finally {
  await running?.app.close().catch(() => undefined)
  if (!keep) rmSync(out, { recursive: true, force: true })
}
const failed = results.filter((r) => !r.pass)
console.log(`${failed.length ? 'FAILED' : 'ALL PASS'}: ${results.length - failed.length}/${results.length}`)
process.exit(failed.length ? 1 : 0)
