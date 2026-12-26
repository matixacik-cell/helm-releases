#!/usr/bin/env node
/**
 * The saved conversation is gone. The REAL app, hidden, on the fake Claude (it keeps its conversations in the scratch
 * home like the real one, and ends like 2.1.357 when one is gone): a dot and a plain chat finish a turn, their file is
 * deleted, Helm is started again, and the next message must be answered, with the older messages told again. No model, no
 * usage.
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-lost-chat.mjs
 *     --app=<folder>   another built copy of Helm (its out/), to see the dead end "before"
 *     --out=<folder>   shots of both chats
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const appRoot = resolve(arg('app') ?? root)
const outDir = arg('out')
if (outDir) mkdirSync(outDir, { recursive: true })

const scratch = mkdtempSync(join(tmpdir(), 'helm-lost-'))
const at = (...p) => join(scratch, ...p)
for (const d of ['user-data', 'tmp', 'home', 'Chats/zz']) mkdirSync(at(d), { recursive: true })
execFileSync('git', ['init', '-q', at('Chats/zz')], { timeout: 10_000, killSignal: 'SIGKILL' })
writeFileSync(at('Chats/zz/readme.md'), 'ZZ-TEST\n')
writeFileSync(at('empty.env'), '')
writeFileSync(at('tmp/fake-claude-sessions'), '')
writeFileSync(at('user-data/settings.json'), JSON.stringify({
  appearance: { palette: 'mint', colorway: 'codex', layout: 'codex', look: 'codex', theme: 'dark' }, profile: { onboarded: true, name: 'ZZ-TEST' }
}))
const env = { ...process.env }
for (const key of ['HELM_FAKE_ENGINE', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CLAUDE_CONFIG_DIR', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[key]
Object.assign(env, {
  HOME: at('home'), TMPDIR: `${at('tmp')}/`, HELM_USER_DATA: at('user-data'), HELM_HIDDEN: '1', HELM_SCALE: '1', HELM_ENV_FILE: at('empty.env'),
  HELM_HOME: at('Helm'), HELM_CHATS_DIR: at('Chats'), HELM_CLAUDE_DIR: at('Claude'), HELM_SKILLS_DIR: at('Skills'), HELM_WORKTREES_DIR: at('Worktrees'),
  HELM_CLAUDE_PATH: join(root, 'scripts/lib/fake-claude.mjs'), HELM_CODEX_PATH: join(root, 'scripts/lib/fake-codex.mjs'),
  HELM_GEMINI_PATH: join(root, 'scripts/lib/fake-agy.mjs'), HELM_COPILOT_PATH: join(root, 'scripts/lib/fake-copilot.mjs'),
  HELM_CHATGPT_APPS: '', HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000000', HELM_GITHUB_API: 'http://127.0.0.1:9', HELM_GITHUB_RAW: 'http://127.0.0.1:9'
})
guardRun(env, { scratch, cwd: root })

let failed = 0
const check = (name, pass, detail) => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : `  -- ${JSON.stringify(detail)?.slice(0, 700)}`}`)
}
const until = async (fn, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    const v = await fn()
    if (v) return v
  }
  return null
}
const log = () => (existsSync(at('tmp/helm-fake-claude.jsonl')) ? readFileSync(at('tmp/helm-fake-claude.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
const conversations = () => {
  const dir = join(env.HOME, '.claude/projects') // the scratch home (guardRun makes sure of that)
  return existsSync(dir) ? readdirSync(dir).flatMap((d) => readdirSync(join(dir, d)).map((f) => join(dir, d, f))) : []
}

async function open(run) {
  const app = await _electron.launch({ args: [appRoot], env, cwd: appRoot, timeout: 60_000 })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(6_000)
    await page.waitForFunction(() => !!window.helm)
    await page.getByLabel('Message').first().waitFor()
    return await run(page).catch(async (err) => {
      if (outDir) await page.screenshot({ path: join(outDir, 'lost-failed.png') })
      throw err
    })
  } finally {
    await app.close().catch(() => undefined)
  }
}
const chatOf = (page, id) => page.evaluate((id) => {
  const c = JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1') ?? '{}').chats?.[id]
  return typeof c === 'string' ? JSON.parse(c) : c
}, id)
async function show(page, id) {
  await page.locator(`[data-rail-item="${id === 'zz' ? 'home' : 'dots'}"]`).click()
  if (id === 'zz') await page.locator('[data-chat-row="zz"] button').first().click()
  else await page.locator(`[data-dots-pinned-dot="${id.slice(4)}"], [data-sidebar-dot="${id.slice(4)}"]`).first().click()
}
/** One message: the chat once that turn is over and saved. */
async function say(page, id, text) {
  const box = page.locator(id === 'zz' ? 'textarea[aria-label="Message"]' : '[data-dot-composer] textarea').first()
  await box.fill(text)
  await box.press('Enter')
  return until(async () => {
    const c = await chatOf(page, id)
    const mine = c?.timeline.findIndex((i) => i.kind === 'user' && i.text === text) ?? -1
    return mine >= 0 && !c.running && c.timeline.slice(mine + 1).some((i) => i.kind === 'text' || i.kind === 'error') ? c : null
  })
}

try {
  const ids = await open(async (page) => {
    const dot = await page.evaluate(async () => {
      const made = await window.helm.dots.create({ name: 'ZZ-TEST', brain: 'claude', model: 'haiku', look: { color: 'blue', shape: 'circle' } })
      await window.helm.dots.update({ id: made.id, setupDone: true, pinned: true })
      return { id: `dot_${made.id}`, dir: made.dir }
    })
    await page.evaluate(({ dot, work }) => {
      const now = Date.now()
      const chat = (id, dir) => JSON.stringify({ id, title: `ZZ-TEST ${id}`, createdAt: now, updatedAt: now, projectId: null, dir, brain: 'claude', access: 'full', running: false, needsYou: false, timeline: [] })
      return window.helm.state.save({ chats: { [dot.id]: chat(dot.id, dot.dir), zz: chat('zz', work) } })
    }, { dot, work: at('Chats/zz') })
    await page.reload()
    await page.locator('[data-rail-item="dots"]').waitFor()
    for (const id of [dot.id, 'zz']) {
      await show(page, id)
      const c = await say(page, id, 'ZZ-TEST my cat is called Biscuit')
      check(`${id}: the first turn is answered`, !!c?.sessionId && !c.timeline.some((i) => i.kind === 'error'), c)
    }
    await page.waitForTimeout(1500) // the state is saved after a quiet moment
    return [dot.id, 'zz']
  })

  const files = conversations()
  check('Claude kept one conversation per chat', files.length === 2, files)
  for (const f of files) rmSync(f)

  await open(async (page) => {
    for (const id of ids) {
      await show(page, id)
      const dead = (await chatOf(page, id)).sessionId
      const c = await say(page, id, 'ZZ-TEST what is my cat called?')
      if (outDir) await page.screenshot({ path: join(outDir, `lost-${id === 'zz' ? 'chat' : 'dot'}.png`) })
      const items = c?.timeline ?? []
      const after = items.slice(items.findLastIndex((i) => i.kind === 'user'))
      check(`${id}: the message is answered, no error line, no Retry`, after.some((i) => i.kind === 'text') && !items.some((i) => i.kind === 'error') && !(await page.getByRole('button', { name: 'Retry' }).count()), after)
      check(`${id}: one quiet line says so`, items.filter((i) => i.kind === 'marker' && /^Older messages reloaded/.test(i.label)).length === 1, items)
      check(`${id}: the dead id is gone`, c && c.sessionId && c.sessionId !== dead, c?.sessionId)
      const told = log().filter((l) => l.said?.endsWith('what is my cat called?') && l.resumed !== dead).slice(id === 'zz' ? 1 : 0)
      check(`${id}: Claude heard the message once, with the older ones`, told.length === 1 && /fresh session in the same chat[^]*Biscuit/.test(told.at(-1)?.said), told)
      const again = await say(page, id, 'ZZ-TEST thanks')
      check(`${id}: the next message goes on in the new conversation`, again?.sessionId === c?.sessionId && !again?.timeline.some((i) => i.kind === 'error') && log().filter((l) => l.lost === dead).length === 1, { again: again?.sessionId, lost: log().filter((l) => l.lost) })
    }
  })
} catch (err) {
  failed++
  console.log(`FAIL  ${err instanceof Error ? err.stack : err}`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED')
process.exit(failed ? 1 : 0)
