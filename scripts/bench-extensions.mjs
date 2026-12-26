#!/usr/bin/env node
/**
 * How fast the Extensions page feels, on the packaged app (hidden, free): a fake GitHub answering every
 * request after 150 ms, with repos as heavy as the real ones outside their skill folders. Times (ms) from the
 * click to the thing on screen: opening Extensions, switching tabs, a detail sheet, Add skill > Find, Install,
 * opening Connectors. Targets: page and tab under 150, sheet under 100, Find under 2000, Install under 3000.
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/bench-extensions.mjs [--label=after] [--dev] [--delay=150] [--bandwidth=2000000]
 * Writes test-output/bench-extensions-<label>.json.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
const execFileAsync = promisify(execFile)
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeGithubApi } from './lib/fake-github.mjs'
import { makeSkillRepos, REPO_INFO } from './lib/skill-market-fixture.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const dev = argv.includes('--dev')
const label = arg('label') ?? 'run'
const delay = Number(arg('delay') ?? 150)
/** Bytes a second (about what the user's Mac got from GitHub: 62 MB in 30 s). */
const bandwidth = Number(arg('bandwidth') ?? 2_000_000)
const exe = dev ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (exe && !existsSync(exe)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const scratch = mkdtempSync(join(tmpdir(), 'helm-bench-ext-'))
const reposRoot = join(scratch, 'fake-github')
const home = join(scratch, 'home')
mkdirSync(home, { recursive: true })
const sourcesFile = join(scratch, 'sources.json')
await makeSkillRepos(reposRoot, sourcesFile, { heavy: true })
const gh = await startFakeGithubApi({ reposRoot, repoInfo: REPO_INFO })
// The list shipped inside Helm, built the release way (a newer Helm reads it; an older one ignores it).
const snapshot = join(scratch, 'snapshot.json')
await execFileAsync('node', [join(root, 'scripts', 'skill-market-snapshot.mjs'), `--out=${snapshot}`, `--sources=${sourcesFile}`], { env: { ...process.env, HELM_GITHUB_API: gh.api, HELM_GITHUB_RAW: gh.raw } })
gh.slow({ api: delay, raw: delay, tarball: delay, bandwidth })

const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: join(scratch, 'helm.env'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'own-skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_CLAUDE_PATH: join(scratch, 'no-claude'),
  HELM_GITHUB_API: gh.api,
  HELM_GITHUB_RAW: gh.raw,
  HELM_GITHUB_CODELOAD: gh.codeload,
  HELM_GITHUB_AVATARS: gh.avatars,
  HELM_SKILL_SOURCES: sourcesFile,
  HELM_SKILL_SNAPSHOT: snapshot,
  TMPDIR: `${join(scratch)}/`
})
writeFileSync(env.HELM_ENV_FILE, '')
assertSafeRun({ env, cwd: root })

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(60_000)
const times = {}
const time = async (name, act, done) => {
  const t0 = Date.now()
  await act()
  await done()
  const ms = Date.now() - t0
  ;(times[name] ??= []).push(ms)
  return ms
}
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]
try {
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.getByLabel('Message').waitFor()
  const row = page.locator('[data-market-card="canvas-design"]').first()
  // A person does not click within the first second: Helm loads page code while idle after start.
  await new Promise((r) => setTimeout(r, 2500))
  {
    const t0 = Date.now()
    await page.locator('[data-nav-item="skills"]').click()
    await page.locator('[data-skills-page]').waitFor()
    times['open Extensions: the page'] = [Date.now() - t0]
    await row.waitFor()
    times['open Extensions (first time)'] = [Date.now() - t0]
  }
  // Away and back (the list is in memory now).
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await page.getByLabel('Message').waitFor()
  await time('open Extensions (again)', () => page.locator('[data-nav-item="skills"]').click(), () => row.waitFor())
  for (let i = 0; i < 5; i++) {
    await time('switch to Connectors', () => page.locator('[data-extensions-tab="mcp"]').click(), () => page.locator('[data-mcp-tab]').waitFor())
    await time('switch to Skills', () => page.locator('[data-extensions-tab="skills"]').click(), () => row.waitFor())
  }
  for (let i = 0; i < 3; i++) {
    await time('open a detail sheet', () => row.click(), () => page.locator('[data-market-sheet="canvas-design"]').waitFor())
    await page.keyboard.press('Escape')
    await page.locator('[data-market-sheet]').waitFor({ state: 'detached' })
  }
  await page.locator('[data-extensions-add]').click()
  await page.getByLabel('GitHub link').fill('https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/tree/main/.claude/skills/ui-ux-pro-max')
  await time('Add skill > Find (a link)', () => page.locator('[data-add-skill-find]').click(), () => page.locator('[data-market-sheet="ui-ux-pro-max"]').waitFor())
  await time('Install one skill', () => page.locator('[data-market-sheet="ui-ux-pro-max"] [data-market-install]').click(), () => page.locator('[data-market-sheet="ui-ux-pro-max"] [data-market-installed]').waitFor({ timeout: 120_000 }))
} catch (err) {
  console.error(`FAILED: ${err instanceof Error ? err.stack : err}`)
  process.exitCode = 1
} finally {
  await app.close().catch(() => undefined)
  await gh.close()
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
const result = Object.fromEntries(Object.entries(times).map(([k, v]) => [k, { median: median(v), runs: v }]))
const tarballs = gh.log.filter((l) => l.path.startsWith('/codeload/')).length
console.log(`\n${label} (fake GitHub, ${delay} ms a request, ${(bandwidth / 1e6).toFixed(1)} MB/s; ${tarballs} tarball downloads)`)
for (const [k, v] of Object.entries(result)) console.log(`  ${k.padEnd(30)} ${String(v.median).padStart(6)} ms   (${v.runs.join(', ')})`)
mkdirSync(join(root, 'test-output'), { recursive: true })
writeFileSync(join(root, 'test-output', `bench-extensions-${label}.json`), `${JSON.stringify({ label, delayMs: delay, bandwidth, tarballs, result }, null, 2)}\n`)
