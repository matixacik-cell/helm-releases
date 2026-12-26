#!/usr/bin/env node
/**
 * Proof on the REAL packaged app (after `npm run package` with the Together env exported): its
 * app.asar holds the Together URL in the one generated file, no .env and no gate value.
 * Prints pass/fail only, never a value.
 *
 *   node scripts/check-packaged-together.mjs [--launch] [--resources=<folder holding app.asar>] [--exe=<installer>]
 *
 * --launch also starts the packaged app hidden, on a scratch profile with no HELM_TOGETHER_* in
 * its environment, and asks its live channel: 'online' proves a friend's Helm gets the baked
 * config (one plain HEAD request to the project URL, no key, no chat, no AI).
 */
import './lib/forget-dist-on-exit.mjs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkListing, checkPublicConfig, listTree } from './lib/release-check.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const launch = process.argv.includes('--launch')
const resourcesArg = process.argv.find((a) => a.startsWith('--resources='))?.slice('--resources='.length)
const exeArg = process.argv.find((a) => a.startsWith('--exe='))?.slice('--exe='.length)
const resourcesDir = resourcesArg ? resolve(resourcesArg) : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'Resources')
const asar = createRequire(import.meta.url)('@electron/asar')
const asarPath = join(resourcesDir, 'app.asar')
const url = process.env.HELM_TOGETHER_URL
const key = process.env.HELM_TOGETHER_KEY
const gate = [process.env.DEEPSEEK_GATE_TOKEN, process.env.DEEPSEEK_GATE_URL].filter(Boolean)
if (!url || !key || gate.length !== 2) {
  console.error('needs HELM_TOGETHER_URL, HELM_TOGETHER_KEY, DEEPSEEK_GATE_TOKEN and DEEPSEEK_GATE_URL in the environment (the same ones the build saw).')
  process.exit(2)
}
const entries = listTree(resourcesDir).filter((e) => e.path.startsWith('app.asar!'))
const read = (e) => asar.extractFile(asarPath, e.inner).toString('latin1')
const cfgEntry = entries.find((e) => e.inner === 'out/main/public-client-config.json')
const checks = [
  ['the generated config is in app.asar', !!cfgEntry],
  ['it holds the Together URL', !!cfgEntry && JSON.parse(read(cfgEntry)).url === url],
  ['it holds the publishable key', !!cfgEntry && JSON.parse(read(cfgEntry)).key === key],
  ['no .env file in app.asar', !entries.some((e) => /(^|\/)\.env(\.|$)/.test(e.inner))],
  ['no DEEPSEEK_GATE value anywhere in app.asar', !entries.some((e) => gate.some((g) => read(e).includes(g)))],
  ['the key is in no other file', !entries.some((e) => e !== cfgEntry && read(e).includes(key))],
  ['the URL is in no other file', !entries.some((e) => e !== cfgEntry && read(e).includes(url))]
]
const secrets = [
  { value: key, label: 'HELM_TOGETHER_KEY', allowIn: /(^|\/)app\.asar!\/out\/main\/public-client-config\.json$/ },
  ...gate.map((value, i) => ({ value, label: i ? 'DEEPSEEK_GATE_URL' : 'DEEPSEEK_GATE_TOKEN' }))
]
const listing = checkListing(entries.map((e) => ({ ...e })), { secrets, personal: [] }).problems
if (exeArg) checks.push(['the installer has no secret value in its raw bytes', checkListing([{ path: 'Tinihero-Setup.exe', abs: resolve(exeArg) }], { secrets, personal: [], maxBytes: Infinity }).problems.length === 0])
checks.push(['the release check passes on it', listing.length === 0], ['the release check accepts the config', checkPublicConfig(entries).problems.length === 0])
if (launch) {
  const { _electron } = await import('./lib/hidden-app.mjs')
  const out = mkdtempSync(join(tmpdir(), 'helm-check-together-'))
  const empty = join(out, 'empty.env')
  writeFileSync(empty, '')
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('HELM_TOGETHER_') && !k.startsWith('DEEPSEEK_GATE_')))
  Object.assign(env, { HELM_HIDDEN: '1', HELM_FAKE_ENGINE: '1', HELM_USER_DATA: join(out, 'profile'), HELM_ENV_FILE: empty, HELM_CHATS_DIR: join(out, 'chats'), HELM_WORKTREES_DIR: join(out, 'worktrees'), HELM_HOME: join(out, 'home'), HELM_KNOWLEDGE_DIR: join(out, 'kb'), HELM_SKILLS_DIR: join(out, 'skills'), HELM_CLAUDE_DIR: join(out, 'claude'), HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000000' })
  const app = await _electron.launch({ executablePath: join(resourcesDir, '..', 'MacOS', 'Helm'), args: [], env, cwd: root, timeout: 60_000 })
  try {
    const page = await app.firstWindow()
    await page.waitForFunction(() => !!window.helm?.together)
    const status = await page.evaluate(() => window.helm.together.channelStatus())
    checks.push(['a Tinihero with no .env reaches the baked channel (Online)', status === 'online'])
  } finally {
    await app.close()
    rmSync(out, { recursive: true, force: true })
  }
}
let failed = 0
for (const [name, ok] of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  if (!ok) failed++
}
process.exit(failed ? 1 : 0)
