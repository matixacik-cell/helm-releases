#!/usr/bin/env node
/**
 * How fast does Helm switch views? Hidden, FakeEngine, scratch everything, no AI usage:
 *
 *   npm run package && node scripts/perf-switch.mjs [--label=after]     (drives dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/perf-switch.mjs --dev
 *
 * Seeds 8 real-sized chats (20 to 400 timeline items: markdown with code blocks
 * and tables, tool rows, changes cards) and one workspace, then clicks through:
 *   chat  : 20 switches between the chats (sidebar row clicks)
 *   page  : every nav page (Automations, Sites, Knowledge, Skills, Repo Wiki, Profile), twice
 *   settings : into Settings, every settings page, back out (twice)
 * Each switch is timed inside the page: click -> the new view is in the DOM and
 * PAINTED (rAF + a message after it) = "paint", and -> its enter animations are
 * done = "settled". Results: median / p90 / max per kind, written to
 * test-output/perf-switch-<label>.json. Never on screen (HELM_HIDDEN).
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const label = argv.find((a) => a.startsWith('--label='))?.slice(8) ?? 'run'
const out = mkdtempSync(join(tmpdir(), 'helm-perf-'))

const site = join(out, 'harbor-bakery')
mkdirSync(site)
writeFileSync(join(site, 'index.html'), '<!doctype html><title>Harbor</title><h1>Harbor</h1>')

// ---------------------------------------------------------------- fixtures
const CODE = Array.from({ length: 28 }, (_, i) => `  const step${i} = await load('/api/items/${i}', { cache: 'no-store' }) // fetch item ${i}`).join('\n')
function answer(n) {
  return [
    `## Step ${n}: what I changed`,
    `I updated **the header** and the \`Hero\` component so the page loads faster. Here is what happened, in plain English:`,
    `- The menu now opens on hover, with a [link to the docs](https://react.dev/reference/react) and a local link http://localhost:5173/menu`,
    `- Images are lazy loaded, so the first paint is quicker`,
    `- The footer keeps its old look`,
    '```tsx\nexport async function loadAll() {\n' + CODE + '\n}\n```',
    '| File | Lines | Why |\n| --- | --- | --- |\n| src/Hero.tsx | 42 | lazy images |\n| src/Menu.tsx | 18 | hover open |\n| src/Footer.tsx | 3 | spacing |',
    `That is it for step ${n}. Next I will check the phone layout and run the build once more to be sure nothing broke.`
  ].join('\n\n')
}
function timeline(turns, salt) {
  const items = []
  const t0 = Date.now() - turns * 60_000
  for (let t = 0; t < turns; t++) {
    const at = t0 + t * 60_000
    items.push({ kind: 'user', id: `u${salt}-${t}`, text: `Please improve part ${t} of the bakery site: make it faster and fix the menu on phones.`, at })
    items.push({
      kind: 'tools',
      id: `tl${salt}-${t}`,
      startedAt: at + 1000,
      endedAt: at + 9000,
      steps: Array.from({ length: 5 }, (_, s) => ({
        id: `s${salt}-${t}-${s}`,
        kind: ['read', 'search', 'edit', 'bash', 'read'][s],
        title: ['Read Hero.tsx', 'Searched for "menu"', 'Edited Menu.tsx', 'Ran the build', 'Read package.json'][s],
        detail: s === 3 ? 'npm run build' : undefined,
        status: 'ok',
        startedAt: at + 1000 + s * 1000,
        endedAt: at + 1800 + s * 1000
      }))
    })
    items.push({ kind: 'text', id: `x${salt}-${t}`, text: answer(t), done: true })
    items.push({ kind: 'changes', id: `c${salt}-${t}`, saved: true, files: [
      { path: 'src/Hero.tsx', name: 'src/Hero.tsx', status: 'modified', adds: 12, dels: 4 },
      { path: 'src/Menu.tsx', name: 'src/Menu.tsx', status: 'modified', adds: 6, dels: 2 }
    ] })
    items.push({ kind: 'worked', id: `w${salt}-${t}`, ms: 9000 })
  }
  return items
}
// Turns per chat (x5 timeline items): 4, 8, 12, 16, 24, 40, 60, 80 = 20..400 items.
const SIZES = [4, 8, 12, 16, 24, 40, 60, 80]
const project = { id: 'proj_perf', name: 'harbor-bakery', path: site, color: '#5b9cf5' }
const now = Date.now()
const chats = {}
SIZES.forEach((turns, i) => {
  const id = `chat_perf_${i}`
  chats[id] = {
    id,
    projectId: i % 2 ? project.id : null,
    ...(i % 2 ? {} : { dir: join(out, 'chats', id) }),
    title: `Perf chat ${i + 1} (${turns * 5} items)`,
    brain: i % 3 === 2 ? 'deepseek' : 'claude',
    access: 'full',
    timeline: timeline(turns, i),
    running: false,
    needsYou: false,
    usage: { usedTokens: 40_000 + i * 9000, limitTokens: 200_000 },
    createdAt: now - (10 - i) * 3600_000,
    updatedAt: now - (10 - i) * 3600_000
  }
})
const seed = JSON.stringify({ projects: [project], chats, draft: { brain: 'claude', access: 'full' }, activeProjectId: project.id, helpers: {} })

// ---------------------------------------------------------------- launch hidden
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_TEST_FOLDER: site,
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_HOME: join(out, 'Helm'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_AUTOMATIONS_OS: 'off'
})
writeFileSync(env.HELM_ENV_FILE, '')
const executablePath = dev ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const launch = () => _electron.launch({ frameRate: 60, ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })

let app = await launch()
let page = await app.firstWindow()
page.setDefaultTimeout(20_000)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * In the page: do `action` ({ click: selector } or { key: KeyboardEvent init }), wait for `ready`
 * (JS predicate source), then time:
 *   paint    = the new view is in the DOM and a frame with it has been painted
 *   settled  = every finite animation/transition in the MAIN PANEL (the view itself) has ended
 *   whole    = the same for the whole window (adds the sidebar's own 150 ms highlight glide)
 */
async function timed(action, ready) {
  return page.evaluate(
    async ({ action, ready }) => {
      const frame = () => new Promise((r) => requestAnimationFrame(() => r()))
      const afterPaint = () =>
        new Promise((r) => {
          requestAnimationFrame(() => {
            const ch = new MessageChannel()
            ch.port1.onmessage = () => r()
            ch.port2.postMessage(0)
          })
        })
      const finite = (a) => a.playState === 'running' && a.effect?.getComputedTiming().iterations !== Infinity
      const inMain = (a) => {
        const t = a.effect?.target
        return t instanceof Element && !!t.closest('[data-main-panel]')
      }
      const settle = async (pick, t0, deadline) => {
        for (;;) {
          const live = document.getAnimations().filter((a) => finite(a) && pick(a))
          if (live.length === 0) break
          await Promise.race([Promise.all(live.map((a) => a.finished.catch(() => undefined))), new Promise((r) => setTimeout(r, 2000))])
          if (performance.now() > deadline) break
        }
        return performance.now() - t0
      }
      const isReady = new Function(`return (${ready})`)
      const t0 = performance.now()
      if (action.click) {
        const el = document.querySelector(action.click)
        if (!el) throw new Error(`nothing to click: ${action.click}`)
        el.click()
      } else window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, ...action.key }))
      const deadline = t0 + 10_000
      while (!isReady()) {
        if (performance.now() > deadline) throw new Error(`never ready: ${ready}`)
        await frame()
      }
      await afterPaint()
      const paint = performance.now() - t0
      const running = document.getAnimations().filter(finite).map((a) => {
        const t = a.effect?.target
        const what = a.animationName ?? (a.transitionProperty ? `transition:${a.transitionProperty}` : 'anim')
        const el = t instanceof Element ? `${t.closest('[data-main-panel]') ? 'main' : 'side'}:${t.tagName.toLowerCase()}.${String(t.className).split(' ').slice(0, 3).join('.')}` : '?'
        return `${what}@${el}:${Math.round(a.effect?.getComputedTiming().endTime ?? 0)}`
      })
      const settled = await settle(inMain, t0, deadline)
      const whole = await settle(() => true, t0, deadline)
      return { paint, settled, whole, running }
    },
    { action, ready }
  )
}

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]
  return { n: s.length, median: +q(0.5).toFixed(1), p90: +q(0.9).toFixed(1), max: +s[s.length - 1].toFixed(1) }
}

const rows = []
const log = (kind, name, r) => {
  const { running, ...keep } = r
  rows.push({ kind, name, ...keep })
  if (process.env.PERF_DEBUG && running?.length) console.log('   running:', [...new Set(running)].slice(0, 8).join(' | '))
  console.log(`${kind.padEnd(9)} ${name.padEnd(34)} paint ${r.paint.toFixed(1).padStart(7)} ms   settled ${r.settled.toFixed(1).padStart(7)} ms   whole ${r.whole.toFixed(1).padStart(7)} ms`)
}

try {
  await page.getByLabel('Message').waitFor()
  await page.evaluate((s) => localStorage.setItem('helm.state.v1', s), seed)
  await app.close()
  // A fresh launch with the seeded chats (the real cold start path).
  app = await launch()
  page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  const t = Date.now()
  await page.locator('[data-chat-row="chat_perf_0"]').waitFor()
  console.log(`launch -> sidebar with chats: ${Date.now() - t} ms (from first window)`)
  await sleep(2500) // startup settles (health checks, idle preloads)

  const chatIds = Object.keys(chats)
  const chatReady = (id) => `!!document.querySelector('[data-chat-id="${id}"]:not([hidden]) [data-chat-scroller] [data-item]') && getComputedStyle(document.querySelector('[data-chat-id="${id}"]')).display !== 'none'`

  // ---- chats: 20 switches, a fixed pseudo-random walk over all 8 (big ones too).
  const walk = [7, 0, 5, 3, 7, 1, 6, 2, 4, 7, 5, 0, 6, 3, 1, 7, 2, 5, 4, 6]
  for (const i of walk) {
    const id = chatIds[i]
    log('chat', `${chats[id].title}`, await timed({ click: `[data-chat-row="${id}"] button` }, chatReady(id)))
  }

  // ---- pages: each nav page twice, coming from a chat each time.
  const featureReady = (key) => `!!document.querySelector('[data-feature-page="${key}"] h1, [data-feature-page="${key}"] [data-page-ready]')`
  for (let round = 0; round < 2; round++) {
    for (const key of ['automations', 'sites', 'knowledge', 'skills']) {
      log('page', `${key} (${round ? 'again' : 'first'})`, await timed({ click: `[data-nav-item="${key}"]` }, featureReady(key)))
      await timed({ click: `[data-chat-row="${chatIds[round ? 6 : 1]}"] button` }, chatReady(chatIds[round ? 6 : 1]))
    }
    // Repo Wiki: More > Repo Wiki (the active workspace).
    await page.locator('[data-nav-item="more"]').click()
    await page.locator('[role="menu"][aria-label="More"]').waitFor()
    await page.evaluate(() => {
      const item = [...document.querySelectorAll('[role="menu"][aria-label="More"] [role^="menuitem"]')].find((e) => /Repo Wiki/.test(e.textContent ?? ''))
      item?.setAttribute('data-perf-wiki', '')
    })
    log('page', `wiki (${round ? 'again' : 'first'})`, await timed({ click: '[data-perf-wiki]' }, featureReady('wiki')))
    await timed({ click: `[data-chat-row="${chatIds[2]}"] button` }, chatReady(chatIds[2]))
    // Profile: the footer menu's Profile (a settings page).
    await page.locator('[data-sidebar-footer]').click({ position: { x: 40, y: 18 } })
    await page.locator('[role="menu"][aria-label="Settings and more"]').waitFor()
    await page.evaluate(() => {
      const item = [...document.querySelectorAll('[role="menu"][aria-label="Settings and more"] [role^="menuitem"]')].find((e) => /Profile/.test(e.textContent ?? ''))
      item?.setAttribute('data-perf-profile', '')
    })
    log('page', `profile (${round ? 'again' : 'first'})`, await timed({ click: '[data-perf-profile]' }, `!!document.querySelector('main[aria-label="Settings"] [data-profile-page], main[aria-label="Settings"] h1')`))
    await page.keyboard.press('Escape')
    await page.locator('main[aria-label="Settings"]').waitFor({ state: 'detached' })
  }

  // ---- settings: in, every page, out (twice).
  const pages = await (async () => {
    await page.keyboard.press('Meta+,')
    await page.locator('main[aria-label="Settings"]').waitFor()
    const labels = await page.locator('nav[aria-label="Settings pages"] button').allTextContents()
    await page.keyboard.press('Escape')
    await page.locator('main[aria-label="Settings"]').waitFor({ state: 'detached' })
    return labels.map((l) => l.trim())
  })()
  for (let round = 0; round < 2; round++) {
    await timed({ click: `[data-chat-row="${chatIds[round ? 3 : 5]}"] button` }, chatReady(chatIds[round ? 3 : 5]))
    // Into Settings with ⌘, (a synthetic key event on the window, timed like a click).
    log('settings', `open (${round ? 'again' : 'first'})`, await timed({ key: { key: ',', metaKey: true } }, `!!document.querySelector('main[aria-label="Settings"] h1')`))
    for (const [i, name] of pages.entries()) {
      if (i === 0 && round === 0) continue
      await page.evaluate((n) => {
        document.querySelectorAll('[data-perf-settings]').forEach((e) => e.removeAttribute('data-perf-settings'))
        const b = [...document.querySelectorAll('nav[aria-label="Settings pages"] button')].find((e) => e.textContent?.trim() === n)
        b?.setAttribute('data-perf-settings', '')
      }, name)
      log('settings', `page ${name}`, await timed({ click: '[data-perf-settings]' }, `document.querySelector('nav[aria-label="Settings pages"] [aria-current="page"]')?.textContent?.trim() === ${JSON.stringify(name)} && !!document.querySelector('main[aria-label="Settings"] h1')`))
    }
    const back = chatIds[round ? 3 : 5]
    log('settings', 'back to the chat', await timed({ key: { key: 'Escape' } }, `!!document.querySelector('[data-chat-id="${back}"] [data-item]')`))
  }

  const summary = {}
  for (const kind of ['chat', 'page', 'settings']) {
    const rs = rows.filter((r) => r.kind === kind)
    summary[kind] = { paint: stats(rs.map((r) => r.paint)), settled: stats(rs.map((r) => r.settled)), whole: stats(rs.map((r) => r.whole)) }
  }
  console.log('\nsummary (ms):')
  for (const [k, v] of Object.entries(summary)) console.log(`  ${k.padEnd(9)} paint median ${v.paint.median} p90 ${v.paint.p90} max ${v.paint.max}   settled median ${v.settled.median} p90 ${v.settled.p90} max ${v.settled.max}   whole median ${v.whole.median}`)
  mkdirSync(join(root, 'test-output'), { recursive: true })
  writeFileSync(join(root, 'test-output', `perf-switch-${label}.json`), JSON.stringify({ label, at: new Date().toISOString(), packaged: !dev, summary, rows }, null, 2) + '\n')
  console.log(`wrote test-output/perf-switch-${label}.json`)
} finally {
  await app.close().catch(() => undefined)
  rmSync(out, { recursive: true, force: true })
}
