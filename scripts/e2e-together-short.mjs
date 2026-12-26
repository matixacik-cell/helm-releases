#!/usr/bin/env node
/**
 * Short share codes end to end, hidden, free: two Helms, the fake realtime server, a scratch bare remote.
 *   owner online: share -> a short code -> the friend joins with it (the real clone)
 *   a typo in the code -> a plain error at once
 *   owner closed: the short code says so in plain words after the retries
 *   owner closed: the helm:// link still joins (it carries everything)
 *
 *   npm run build && node scripts/e2e-together-short.mjs --dev
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeRealtime } from './lib/fake-realtime.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dev = process.argv.includes('--dev')
const exe = dev ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (exe && !existsSync(exe)) (console.error(`No app at ${exe}.`), process.exit(2))
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-short-'))
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const bare = join(out, 'site.git')
git(out, 'init', '-q', '--bare', '-b', 'main', bare)
const repo = join(out, 'morgan', 'site')
mkdirSync(repo, { recursive: true })
git(repo, 'init', '-q', '-b', 'main')
git(repo, 'config', 'user.name', 'Morgan')
git(repo, 'config', 'user.email', 'morgan@example.com')
writeFileSync(join(repo, 'index.html'), 'hi\n')
git(repo, 'add', '-A')
git(repo, 'commit', '-q', '-m', 'first')
git(repo, 'remote', 'add', 'origin', bare)
const realtime = await startFakeRealtime({ key: 'anon-test' })
const empty = join(out, 'empty.env')
writeFileSync(empty, '')

async function launch(who) {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^(HELM_|DEEPSEEK_GATE|ANTHROPIC_|OPENAI_API|ELECTRON_RUN)/.test(k)) delete env[k]
  Object.assign(env, {
    HELM_HIDDEN: '1',
    HELM_FAKE_ENGINE: '1',
    HELM_USER_DATA: join(out, `${who}-data`),
    HELM_ENV_FILE: empty,
    HELM_CHATS_DIR: join(out, `${who}-chats`),
    HELM_WORKTREES_DIR: join(out, `${who}-worktrees`),
    HELM_HOME: join(out, `${who}-home`),
    HELM_KNOWLEDGE_DIR: join(out, `${who}-kb`),
    HELM_SKILLS_DIR: join(out, `${who}-skills`),
    HELM_CLAUDE_DIR: join(out, `${who}-claude`),
    HELM_AUTOMATIONS_OS: 'off',
    HELM_UPDATE_DELAY_MS: '600000000',
    HELM_TOGETHER_URL: realtime.url,
    HELM_TOGETHER_KEY: 'anon-test'
  })
  const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: out, timeout: 90_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(40_000)
  await page.waitForFunction(() => !!window.helm?.together)
  await page.evaluate((n) => window.helm.onboarding.finish({ name: n, about: '' }), who === 'a' ? 'Morgan' : 'Parker')
  await page.reload()
  await page.waitForFunction(() => !!window.helm?.together)
  return { app, page, join: (code) => page.evaluate((c) => window.helm.together.join({ code: c }).then((p) => ({ ok: p.workspace }), (e) => ({ err: e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })), code) }
}

const results = []
const record = (name, pass, detail = '') => {
  results.push(pass)
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 200)}` : ''}`)
}
let A
let B
let failed = false
try {
  ;[A, B] = await Promise.all([launch('a'), launch('b')])
  const share = await A.page.evaluate((w) => window.helm.together.share({ workspace: w }), repo)
  record('sharing gives a short code', /^HELM-[2-9A-Z]{4}-[2-9A-Z]{3}$/.test(share.code))
  record('the helm:// link carries the full code', /^helm:\/\/join\/HELM(-[0-9A-Z]{1,4}){8,}$/.test(share.link))
  const again = await A.page.evaluate((w) => window.helm.together.share({ workspace: w }), repo)
  record('sharing again gives the same short code', again.code === share.code)

  const t0 = Date.now()
  const typo = await B.join(`${share.code.slice(0, -1)}${share.code.at(-1) === 'A' ? 'B' : 'A'}`)
  record('a typo in the code: a plain error at once', /typo/.test(typo.err ?? '') && Date.now() - t0 < 2000, typo.err)

  const t1 = Date.now()
  const joined = await B.join(share.code)
  const askMs = Date.now() - t1
  const clone = join(out, 'b-home', 'Projects', 'site', 'index.html')
  record('the owner online: joining with the short code clones the project', !!joined.ok && existsSync(clone), `${askMs} ms`)
  await B.page.evaluate((w) => window.helm.together.leave({ workspace: w }), joined.ok)

  await A.app.close()
  A = null
  const t2 = Date.now()
  const offline = await B.join(share.code)
  record('the owner closed: says so in plain words after the retries', /needs to be open/.test(offline.err ?? ''), `${offline.err} (${Date.now() - t2} ms)`)

  const viaLink = await B.join(share.link)
  record('the owner closed: the link still joins', !!viaLink.ok, viaLink.err ?? viaLink.ok)
} catch (err) {
  failed = true
  console.error(`FAILED: ${err instanceof Error ? err.message : String(err)}`)
} finally {
  await B?.app.close().catch(() => undefined)
  await A?.app.close().catch(() => undefined)
  await realtime.close?.()
}
const pass = results.filter(Boolean).length
console.log(`\n${pass}/${results.length} passed`)
process.exit(failed || pass !== results.length ? 1 : 0)
