#!/usr/bin/env node
/**
 * Hidden end-to-end check of Compress context on Claude: the REAL app, the button in the context
 * popover and /compact, with scripts/lib/fake-claude.mjs as the Claude CLI (it streams "/compact" like the real 2.1.319 does).
 * Free: no model runs. Pi's side is `npm run e2e:context`.
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-compress.mjs     (dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-compress.mjs --dev
 *   --real-cli  the real Claude program (temp HOME, made-up key) against scripts/lib/fake-anthropic.mjs: no login, no model, no usage
 *   --only=u,a,r,t,k,b,f,s  (o = offline, real CLI only and only when asked: it retries for a while)
 *
 * Steps: u = auto-compact at the default 50k (no click: one quiet divider, the next message carries on), then it is
 * switched off for the rest; a = the button: meter and chat say Compacting…, divider, meter drops, exact launch; r = a no-folder chat reopened after a
 * restart; t = typed /compact; k = Ask for approval; b = mid-turn explains why; f = failures are plain messages; s = split view.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeAnthropic } from './lib/fake-anthropic.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const only = argv.find((a) => a.startsWith('--only='))?.slice(7).split(',') ?? null
const want = (k) => (only ? only.includes(k) : k !== 'o')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-compress-'))
const tmp = join(scratch, 'tmp')
const home = join(scratch, 'home')
mkdirSync(tmp, { recursive: true })
mkdirSync(home, { recursive: true })
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const claudeLog = join(tmp, 'helm-fake-claude.jsonl')
const modeFile = join(tmp, 'helm-fake-claude-compact')
const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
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
  TMPDIR: `${tmp}/`
})
// --real-cli: the real Claude program, talking to a local stand-in for the API (no login, no model, no usage).
const realCli = argv.includes('--real-cli')
const api = realCli ? await startFakeAnthropic() : null
if (api) {
  const wrapper = join(tmp, 'claude-real.sh')
  writeFileSync(wrapper, `#!/bin/sh\nexport HOME='${home}' ANTHROPIC_BASE_URL='${api.url}' ANTHROPIC_API_KEY=sk-ant-local-fake CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1\nprintf '%s\\n' "$*" | cut -c1-1500 >> '${tmp}/claude.argv'\n/opt/homebrew/bin/claude "$@" 2>>'${tmp}/claude.stderr' | tee -a '${tmp}/claude.stdout'\n`, { mode: 0o755 })
  env.HELM_CLAUDE_PATH = wrapper
}
assertSafeRun({ env, cwd: root })

const results = []
const record = (name, pass, detail = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const lines = () => (existsSync(claudeLog) ? readFileSync(claudeLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const setMode = (m) => writeFileSync(modeFile, m)

let app
let page
async function boot() {
  app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
  page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
}
async function listen() {
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
}
await boot()
const state = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? '{}'))
const composer = () => page.getByLabel('Message')
const meter = () => page.locator('[data-context-meter]')
const popover = () => page.locator('[data-context-popover][data-state="open"]')
const compress = () => page.locator('[data-compress]')
const note = () => page.locator('[data-compress-note]').textContent()
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
async function waitFor(fn, ms = 20_000, what = 'condition') {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await sleep(100)
  }
}
async function send(text) {
  await composer().fill(text)
  await composer().press('Enter')
}
const turnsDone = async (id) => (await events(id)).filter((e) => e.type === 'turn-done').length
async function waitTurns(id, n, ms = 20_000) {
  await waitFor(async () => (await turnsDone(id)) >= n, ms, `turn ${n}`)
  await waitFor(async () => (await state()).chats?.[id]?.running === false, 5000, 'idle').catch(() => undefined)
}
const openPopover = async () => {
  if (!(await popover().count())) await meter().click()
  await popover().waitFor()
}
const closePopover = async () => {
  await page.keyboard.press('Escape')
  await page.locator('[data-context-popover]').waitFor({ state: 'detached' })
}
const meterText = async () => (await meter().textContent()).trim()
async function newClaudeChat(tag, { keep = false } = {}) {
  if (!keep) {
    await page.getByRole('button', { name: /^New Task/ }).first().click()
    await composer().waitFor()
  }
  await page.locator('[aria-label^="Brain:"]').click()
  await page.locator('[role^="menuitem"]', { hasText: 'Claude' }).first().click()
  const before = Object.keys((await state()).chats ?? {})
  await send(`${tag}\nusage 18000`)
  const id = await waitFor(async () => Object.keys((await state()).chats ?? {}).find((c) => !before.includes(c)), 10_000, 'the new chat')
  await waitTurns(id, 1)
  await send('usage 44000')
  await waitTurns(id, 2)
  return id
}
const pageText = () => page.evaluate(() => document.body.innerText)
const toast = async () => (await page.locator('[data-toast="shown"]').textContent().catch(() => '')) ?? ''
const openChat = (id) => page.locator(`[data-chat-row="${id}"]`).first().click()
const errorsOf = async (id) => (await events(id)).filter((e) => e.type === 'error').map((e) => e.message)
const lastCompact = () => lines().filter((l) => l.compact).at(-1)
const lastLean = () => lines().filter((l) => l.lean).at(-1)
/** Lean and compress launches, with the only differences they may have taken out. */
function launchShape(a) {
  const out = []
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--disable-slash-commands') continue
    if (a[i] === '--resume') {
      i++
      continue
    }
    out.push(a[i])
  }
  return out
}
async function clickCompress(id) {
  await openPopover()
  const n = await turnsDone(id)
  await compress().click()
  return n
}
async function compressed(id, turnsBefore, ms = 20_000) {
  await waitTurns(id, turnsBefore + 1, ms)
  return (await events(id)).filter((e) => e.type === 'compacted').length > 0
}

let failed
try {
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await listen()
  await composer().waitFor()
  if (api) api.delayMs = 1500

  if (want('u')) {
    // Always on: a turn that ends over 50k compacts by itself.
    const s0 = await page.evaluate(() => window.helm.settings.get())
    record('[u] auto-compact is on by default, at 50k tokens', s0.general?.autoCompactTokens === 50_000, String(s0.general?.autoCompactTokens))
    // Two turns at 18k and 44k (under the limit), then one at 60k.
    const id = await newClaudeChat('auto')
    const compactedAt = async () => (await events(id)).filter((e) => e.type === 'compacted').length
    record('[u] under the limit: nothing happens', (await compactedAt()) === 0)
    const meterBefore = await meterText()
    await send('usage 60000')
    const done = await waitFor(async () => (await compactedAt()) > 0 && (await state()).chats?.[id]?.running === false, 60_000, 'the auto-compact').catch(() => false)
    record('[u] over the limit: compacted by itself right after the turn (no click)', !!done && (await turnsDone(id)) === 4, `turns ${await turnsDone(id)}`)
    const text = await pageText()
    record('[u] one quiet divider: "Compacted earlier messages"', /Compacted earlier messages( · [\d.]+k → [\d.]+k?)?/.test(text) && !/Conversation compressed/.test(text), text.split('\n').filter((l) => /ompact/i.test(l)).join(' | '))
    record('[u] no error, no dialog', !(await errorsOf(id)).length && (await page.locator('[role="dialog"], [role="alertdialog"]').count()) === 0, JSON.stringify(await errorsOf(id)))
    const meterAfter = await meterText()
    record('[u] the meter drops', meterAfter !== meterBefore && !/Compacting/.test(meterAfter), `${meterBefore} -> ${meterAfter}`)
    await send('still with me?')
    await waitTurns(id, 5)
    record('[u] the chat carries on afterwards', !(await errorsOf(id)).length && (await compactedAt()) === 1)
    // The other steps press the button themselves: off from here on.
    await app.evaluate(() => void (process.env.HELM_AUTO_COMPACT_TOKENS = '0'))
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    await listen()
    await composer().waitFor()
  } else {
    await app.evaluate(() => void (process.env.HELM_AUTO_COMPACT_TOKENS = '0'))
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    await listen()
    await composer().waitFor()
  }

  if (want('a')) {
    const id = await newClaudeChat('alpha')
    const before = await meterText()
    await openPopover()
    record('[a] the button is on after a real conversation', !(await compress().isDisabled()), await note())
    const n = await clickCompress(id)
    const saw = await waitFor(async () => (await meterText()) === 'Compacting…', 3000, 'the meter').catch(() => false)
    record('[a] the card steps aside and the meter says Compacting…', !!saw && (await popover().count()) === 0, await meterText())
    const indicator = await page.evaluate(() => {
      const el = document.querySelector('[data-thinking="Compacting…"]')
      const meter = document.querySelector('[data-context-meter]')
      return {
        text: el?.textContent,
        thinking: !!el?.matches('.chat-thinking') && !!el.querySelector('.activity-sweep'),
        meterSweep: !!meter?.querySelector('.activity-sweep'),
        stripes: !!meter?.querySelector('.meter-rest'),
        grid: !!document.querySelector('[data-matrix]'),
        cards: document.querySelectorAll('[data-compress-card], [role="progressbar"]').length
      }
    })
    record('[a] the chat and composer shimmer with a plain Compacting… label', indicator.text === 'Compacting…' && indicator.thinking && indicator.meterSweep && !indicator.stripes && !indicator.grid && indicator.cards === 0, JSON.stringify(indicator))
    record('[a] Claude compacts', await compressed(id, n))
    await sleep(200)
    const after = await meterText()
    record('[a] the meter drops right after', after !== before && !/Compacting/.test(after), `${before} -> ${after}`)
    const text = await pageText()
    record('[a] a calm divider says what happened', /Conversation compressed · [\d.]+k → [\d.]+k?/.test(text), text.split('\n').filter((l) => /compressed/i.test(l)).join(' | '))
    if (!realCli) {
      const run = lastCompact()
      const lean = lastLean()
      record('[a] resumed this session with slash commands on', run?.fullArgv.includes('--resume') && !run.fullArgv.includes('--disable-slash-commands'), run ? '' : 'no compact run')
      record('[a] launched exactly like the chat, every extra setting included', JSON.stringify(launchShape(run.fullArgv)) === JSON.stringify(launchShape(lean.fullArgv)), `${run.fullArgv.length} args`)
      const settings = JSON.parse(run.fullArgv[run.fullArgv.indexOf('--settings') + 1])
      record('[a] the shell guard hook and MCP config are there', settings.hooks?.PreToolUse?.length >= 1 && run.fullArgv.includes('--mcp-config') && run.fullArgv.includes('--strict-mcp-config'), JSON.stringify(settings).slice(0, 160))
    } else {
      const n2 = api.requests.length
      await send('one more after compress')
      await waitTurns(id, n + 2)
      const next = api.requests.slice(n2).find((r) => !r.summary)
      record('[a] the next message really carries the shrunk conversation', !!next && next.extra === 0, JSON.stringify(next?.shape))
      console.log('      meter after the next message:', await meterText())
    }
  }

  if (want('r')) {
    // The case that failed on the user's Mac: a no-folder chat opened again after Helm restarted.
    const id = await newClaudeChat('reopened')
    const dir = (await state()).chats[id].dir
    await waitFor(() => !existsSync(dir), 8000, 'the empty folder removed').catch(() => undefined)
    record('[r] the talk-only chat has no folder any more', !existsSync(dir))
    // Saved to disk before the restart (the state is written a moment after each change).
    await waitFor(async () => (await state()).chats[id]?.usage?.usedTokens > 40_000, 5000, 'the chat saved')
    await app.close()
    await boot()
    await listen()
    await openChat(id)
    await waitFor(async () => (await meterText()) !== '', 5000, 'the meter')
    const n = await clickCompress(id)
    const ok = await compressed(id, n)
    record('[r] Compress works on the reopened chat', ok && !(await errorsOf(id)).length, JSON.stringify(await errorsOf(id)))
    record('[r] the divider shows', /Conversation compressed/.test(await pageText()))
    await waitFor(() => !existsSync(dir), 8000, 'folder removed again').catch(() => undefined)
    record('[r] no empty folder is left behind', !existsSync(dir))
    await send('still here?')
    await waitTurns(id, n + 2)
    record('[r] the chat carries on afterwards', !(await errorsOf(id)).length)
  }

  if (want('t')) {
    const id = await newClaudeChat('typed')
    const n = await turnsDone(id)
    await send('/compact')
    record('[t] typing /compact does the same', await compressed(id, n), JSON.stringify(await errorsOf(id)))
    record('[t] with the same divider', /Conversation compressed/.test(await pageText()))
  }

  if (want('k')) {
    await page.getByRole('button', { name: /^New Task/ }).first().click()
    await composer().waitFor()
    await page.locator('[aria-label^="Access:"]').first().click()
    await page.locator('[role^="menuitem"]', { hasText: 'Ask for approval' }).first().click()
    const id = await newClaudeChat('asking', { keep: true })
    const n = await clickCompress(id)
    record('[k] works on Ask for approval', await compressed(id, n), JSON.stringify(await errorsOf(id)))
    if (!realCli) record('[k] with the same approval flag as the chat', lastCompact()?.fullArgv.includes('--permission-prompt-tool'))
    await page.getByRole('button', { name: /^New Task/ }).first().click()
    await composer().waitFor()
    await page.locator('[aria-label^="Access:"]').first().click()
    await page.locator('[role^="menuitem"]', { hasText: 'Bypass permissions' }).first().click()
  }

  if (want('b') && !realCli) {
    const id = await newClaudeChat('busy')
    const n = await turnsDone(id)
    await send('bash sleep 4')
    await waitFor(async () => (await state()).chats[id]?.running === true, 5000, 'running')
    await openPopover()
    record('[b] mid-turn the button is off and says why', (await compress().isDisabled()) && /Wait for the AI/.test(await note()), await note())
    await closePopover()
    await send('/compact')
    const said = await waitFor(toast, 3000, 'toast').catch(() => '')
    record('[b] typing /compact mid-turn explains too', /Wait for the AI/.test(said), said)
    await waitTurns(id, n + 1, 15_000)
  }

  if (want('f')) {
    const cases = realCli
      ? [['empty', /Could not compress this chat: summarization produced empty response/]]
      : [
          ['too-small', /Nothing to compress yet/],
          ['silent', /Could not compress this chat: Claude finished without doing it/],
          ['exit', /Claude|stopped|exited|compress/i]
        ]
    for (const [mode, want2] of cases) {
      if (api) api.summary = mode
      else setMode(mode)
      const id = await newClaudeChat(`fail ${mode}`)
      const before = await meterText()
      const replies = (await events(id)).filter((e) => e.type === 'message-done').length
      const n = await clickCompress(id)
      await waitTurns(id, n + 1, 30_000)
      await sleep(200)
      const errs = await errorsOf(id)
      record(`[f] ${mode}: a plain message says so`, errs.length === 1 && want2.test(errs[0]) && (await pageText()).includes(errs[0]), JSON.stringify(errs))
      record(`[f] ${mode}: never dressed up as an AI answer; meter unchanged, no longer "Compacting…"`, (await events(id)).filter((e) => e.type === 'message-done').length === replies && (await meterText()) === before, await meterText())
      if (api) api.summary = 'ok'
      else setMode('ok')
    }
  }

  if (want('s')) {
    const a = await newClaudeChat('left pane')
    const b = await newClaudeChat('right pane')
    await openChat(a)
    await page.keyboard.press('Meta+d')
    await page.locator('[data-chat-area][data-pane-count="2"]').waitFor()
    await openChat(b)
    await page.locator(`[data-pane-chat="${b}"]`).waitFor()
    const n = await turnsDone(a)
    await page.locator(`[data-pane-chat="${a}"] [data-context-meter]`).click()
    await popover().waitFor()
    await compress().click()
    await waitTurns(a, n + 1)
    const evs = async (c) => (await events(c)).filter((e) => e.type === 'compacted').length
    record('[s] split view: Compress works on the chat in its own pane only', (await evs(a)) === 1 && (await evs(b)) === 0, `${await evs(a)} / ${await evs(b)}`)
  }

  if (want('o') && realCli) {
    // Only asked for: the real CLI retries a dead network for a while.
    api.summary = 'down'
    const id = await newClaudeChat('offline')
    const t0 = Date.now()
    const n = await clickCompress(id)
    await waitTurns(id, n + 1, Number(arg('offline-ms') ?? 150_000)).catch((e) => console.log(String(e)))
    console.log(`      offline: ${Math.round((Date.now() - t0) / 1000)} s, errors ${JSON.stringify(await errorsOf(id))}, meter ${await meterText()}`)
    api.summary = 'ok'
  }
} catch (err) {
  failed = err
  record('the run finished', false, String(err?.stack ?? err).split('\n').slice(0, 7).join(' / '))
  console.log('      on screen:', await pageText().then((t) => t.replace(/\s+/g, ' ').slice(0, 500)).catch(() => '(no page)'))
  console.log('      note:', await note().catch(() => '(no popover)'))
}
const passed = results.filter((r) => r.pass).length
console.log(`${passed}/${results.length} passed`)
if (realCli) {
  const tail = (f) => (existsSync(join(tmp, f)) ? readFileSync(join(tmp, f), 'utf8') : '')
  console.log('--- argv lines'); console.log(tail('claude.argv').split('\n').map((l) => l.slice(0, 700)).join('\n'))
  console.log('--- stderr'); console.log(tail('claude.stderr').slice(-1500))
  console.log('--- stdout types'); console.log(tail('claude.stdout').split('\n').filter(Boolean).map((l) => { try { const o = JSON.parse(l); return `${o.type}/${o.subtype ?? o.event?.type ?? ''}${o.status !== undefined ? `:${o.status}` : ''}${o.compact_metadata ? JSON.stringify(o.compact_metadata) : ''}${o.type === 'result' ? ` ${JSON.stringify(o.result)?.slice(0, 200)} err=${o.is_error}` : ''}` } catch { return l.slice(0, 200) } }).filter((l) => !l.startsWith('stream_event')).join('\n'))
  console.log('--- api requests'); console.log(api.requests.map((r) => JSON.stringify(r)).join('\n'))
  api.close()
}
await app.close().catch(() => undefined)
if (!argv.includes('--keep')) rmSync(scratch, { recursive: true, force: true })
process.exit(failed || passed !== results.length ? 1 : 0)
