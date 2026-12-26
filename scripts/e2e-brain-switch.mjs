#!/usr/bin/env node
/**
 * Switching AI in the middle of a chat, on the REAL app, hidden, free: Claude (scripts/lib/fake-claude.mjs),
 * then Google AI (FakeAgy over ACP), then ChatGPT (FakeCodex), then Claude again, all in ONE chat.
 *   1. each AI starts its own conversation: none is handed another AI's conversation code
 *      (FakeCodex refuses an id it never made, like the real Codex), so there is no red
 *      "Couldn't find the earlier ChatGPT conversation" line;
 *   2. the AI that did not see the earlier turns gets a short recap of them in front of the user's
 *      message (asserted on what each fake was sent); the user's bubble shows only what the user typed;
 *   3. back on Claude: it resumes its OWN conversation and hears only what was said since.
 * Shots (dark + light) of the chat: test-output/screenshots/brain-switch/ (or --shots=<dir>).
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-brain-switch.mjs   (--dev: out/, --no-shots, --shots=<dir>, --keep)
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const shots = !argv.includes('--no-shots')
const keep = argv.includes('--keep')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const shotDir = arg('shots') || join(root, 'test-output/screenshots/brain-switch')
if (shots) mkdirSync(shotDir, { recursive: true })

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-brain-switch-'))
const tmp = join(scratch, 'tmp')
const home = join(scratch, 'home')
const codexHome = join(scratch, 'codex-home')
mkdirSync(tmp, { recursive: true })
mkdirSync(codexHome, { recursive: true })
// Both subscriptions already signed in (the fakes' own sign-in files): no Connect needed.
writeFileSync(join(codexHome, 'fake-auth.json'), JSON.stringify({ email: 'amy@example.com', plan: 'plus' }))
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const claudeLog = join(tmp, 'helm-fake-claude.jsonl')
const codexLog = join(scratch, 'codex-calls.jsonl')
const acpLog = join(scratch, 'acp-calls.jsonl')
const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL', 'HELM_FAKE_ENGINE']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_CLAUDE_PATH: join(root, 'scripts', 'lib', 'fake-claude.mjs'),
  HELM_CODEX_PATH: join(root, 'scripts', 'lib', 'fake-codex.mjs'),
  CODEX_HOME: codexHome,
  HELM_FAKE_CODEX_LOG: codexLog,
  HELM_GEMINI_PATH: join(root, 'scripts', 'lib', 'fake-agy.mjs'),
  HELM_FAKE_ACP_HOME: home,
  HELM_FAKE_ACP_LOG: acpLog,
  // Never the user's real ChatGPT app.
  HELM_CHATGPT_APPS: '',
  TMPDIR: `${tmp}/`
})
assertSafeRun({ env, cwd: root })
// (after the check, which wants a fresh HOME) Google AI already signed in too.
mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
writeFileSync(join(home, '.gemini', 'antigravity-cli', 'fake-auth.json'), JSON.stringify({ tier: 'Google AI Pro' }))

let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 500)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms, what) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await sleep(150)
  }
}
const jsonl = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const LOST = "Couldn't find the earlier ChatGPT conversation"

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
const appPid = app.process().pid
const out = []
app.process().stdout?.on('data', (d) => out.push(String(d)))
app.process().stderr?.on('data', (d) => out.push(String(d)))
let theme = 'dark'
/** The chat scrolled to its first message (the Claude and Google AI turns), then the shot. */
async function topShot(page, name) {
  if (!shots) return
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('*')) if (el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) el.scrollTop = 0
  })
  await shot(name)
}
async function shot(name) {
  if (!shots) return
  await sleep(500)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `${name}${theme === 'dark' ? '' : '--light'}.png`), Buffer.from(b64, 'base64'))
}
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(60_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  const composer = () => page.getByLabel('Message')
  const chip = () => page.locator('[aria-label^="Brain:"]')
  /** Pick a model in the open chat's picker (the provider logo, then the model row). */
  async function pick(provider, label) {
    const item = page.locator('[role^="menuitem"]', { hasText: label }).first()
    await waitFor(async () => {
      await chip().click({ force: true })
      await page.locator(`[data-provider="${provider}"]`).click({ force: true }).catch(() => undefined)
      if (await item.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
      await page.keyboard.press('Escape')
      await sleep(500)
      return false
    }, 40_000, `${label} in the menu`)
    await item.click({ force: true })
    await waitFor(async () => (await chip().innerText().catch(() => '')).includes(label.replace(/^Claude /, '')), 10_000, `the chip to name ${label}`)
  }
  let turns = 0
  async function say(text) {
    const before = await page.evaluate(() => window.__ev.filter((e) => e.type === 'turn-done').length)
    await composer().fill(text)
    await composer().press('Enter')
    await waitFor(async () => (await page.evaluate(() => window.__ev.filter((e) => e.type === 'turn-done').length)) > before, 60_000, `the answer to "${text}"`)
    turns++
    await sleep(300)
  }

  await page.getByRole('button', { name: /^New Task/ }).first().click({ force: true })
  await composer().waitFor()

  // 1. Claude.
  await pick('anthropic', 'Claude Sonnet 5.5')
  await say('hi, my favourite colour is teal')
  const c1 = jsonl(claudeLog).filter((l) => 'said' in l)
  check('Claude answered the first message (no recap: nothing came before)', c1.length === 1 && c1[0].said.trim() === 'hi, my favourite colour is teal', JSON.stringify(c1).slice(0, 300))

  // 2. Google AI (Antigravity over ACP).
  await pick('google', 'Gemini 4 Carbon')
  await say('what is my favourite colour?')
  const acp = jsonl(acpLog).filter((c) => c.vendor === 'gemini')
  const gPrompt = acp.filter((c) => c.method === 'session/prompt').at(-1)?.params?.prompt?.map((b) => b.text ?? '').join('\n') ?? ''
  check('Google AI started its own conversation (session/new, never Claude\'s code)', acp.some((c) => c.method === 'session/new') && !acp.some((c) => c.method === 'session/load' || c.method === 'session/resume'), JSON.stringify(acp.map((c) => c.method)))
  check('Google AI was sent a recap of the Claude turn in front of the user\'s message', /Note from Tinihero/.test(gPrompt) && /favourite colour is teal/.test(gPrompt) && /Hello from the fake Claude/.test(gPrompt) && gPrompt.trim().endsWith('what is my favourite colour?'), gPrompt.slice(-900))

  // 3. ChatGPT (Codex) + a picture, like the user's chat.
  await pick('openai', 'GPT-6.2 Sol')
  await say('make me a picture of a whale')
  const codex = jsonl(codexLog)
  const resumes = codex.filter((c) => c.method === 'thread/resume')
  check('ChatGPT was never handed another AI\'s conversation code (no thread/resume)', resumes.length === 0 && codex.some((c) => c.method === 'thread/start'), JSON.stringify(resumes.map((c) => c.params?.threadId)))
  const cInput = (codex.filter((c) => c.method === 'turn/start').at(-1)?.params?.input ?? []).filter((i) => i.type === 'text').map((i) => i.text).join('\n')
  check('ChatGPT was sent a recap of BOTH earlier turns (Claude and Google AI) in front of the user\'s message', /Note from Tinihero/.test(cInput) && /favourite colour is teal/.test(cInput) && /what is my favourite colour\?/.test(cInput) && /Hello from Gemini/.test(cInput) && cInput.trim().endsWith('make me a picture of a whale'), cInput.slice(-1200))
  const errs = await page.evaluate(() => window.__ev.filter((e) => e.type === 'error'))
  check('no red line: no error event at all', errs.length === 0, JSON.stringify(errs))
  check(`the chat never says "${LOST}"`, (await page.getByText(LOST).count()) === 0)
  await page.getByText('Here is the picture.').first().waitFor({ timeout: 20_000 })
  check('the picture turn still finished', true)
  const bubbles = await page.locator('[data-user-message], [data-message-role="user"]').allInnerTexts().catch(() => [])
  const shown = await page.evaluate(() => document.body.innerText)
  check('the user\'s bubbles show only what the user typed (the recap never shows)', !/Note from Tinihero/.test(shown) && !/earlier-chat/.test(shown), bubbles.join(' | ').slice(0, 300))
  await shot('brain-switch-chat')
  await topShot(page, 'brain-switch-chat-top')

  // 4. Back to Claude: its own conversation again, plus only what was said since.
  await pick('anthropic', 'Claude Sonnet 5.5')
  await say('thanks, back to you Claude')
  const c4 = jsonl(claudeLog).filter((l) => 'said' in l)
  const last = c4.at(-1) ?? {}
  const firstSession = jsonl(claudeLog).find((l) => l.rawArgv && !/--resume/.test(l.rawArgv))
  check('Claude resumed its OWN conversation (--resume with its code)', !!last.resumed && /--resume/.test(jsonl(claudeLog).filter((l) => l.rawArgv).at(-1)?.rawArgv ?? ''), JSON.stringify({ resumed: last.resumed, first: !!firstSession }))
  check('Claude heard only what was said since its turn (Google AI + ChatGPT), not its own turn again', /Note from Tinihero/.test(last.said ?? '') && /what is my favourite colour\?/.test(last.said) && /make me a picture of a whale/.test(last.said) && !/favourite colour is teal/.test(last.said) && last.said.trim().endsWith('thanks, back to you Claude'), (last.said ?? '').slice(-900))
  check('still no red line after four turns on three AIs', (await page.evaluate(() => window.__ev.filter((e) => e.type === 'error').length)) === 0 && (await page.getByText(LOST).count()) === 0)
  await shot('brain-switch-back')

  // Light theme shots of the same chat.
  if (shots) {
    theme = 'light'
    await page.evaluate(async () => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: 'light' } })
    })
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    // Open the chat again from the sidebar (a reload starts on the home screen).
    await page.getByText('hi, my favourite colour is teal').first().click({ force: true })
    await page.getByText('Here is the picture.').first().waitFor({ timeout: 20_000 })
    await page.getByText('thanks, back to you Claude').first().scrollIntoViewIfNeeded().catch(() => undefined)
    await shot('brain-switch-back')
    await topShot(page, 'brain-switch-chat-top')
  }
  console.log(`(${turns} turns)`)
} catch (e) {
  failed++
  console.log('FAIL  stopped early:', e?.stack ?? e)
  console.log(out.join('').slice(-3000))
} finally {
  await app.close().catch(() => undefined)
  try {
    process.kill(appPid, 0)
    process.kill(appPid, 'SIGKILL')
  } catch {
    // already gone
  }
}
if (keep) console.log(`kept: ${scratch}`)
else rmSync(scratch, { recursive: true, force: true })
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
