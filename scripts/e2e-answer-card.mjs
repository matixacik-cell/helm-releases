#!/usr/bin/env node
/**
 * Answering a card (a question, several answers, his own words, Allow, Deny) in Hero chats and in ordinary chats:
 * hidden, free (FakeEngine), a real click and the page read on every animation frame. Fails on a jump (anything on
 * screen that moves further in one frame than the closing card explains), a gap left behind, or an answer sent twice.
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-answer-card.mjs [--only=pick,multi,own,allow,deny,short,back,reduced,code-allow,code-deny]
 *   --root=<folder with another build> --observe (print, never fail) --frames=<dir> (every painted frame + times.json)
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun, sanitizeEnv } from './lib/safe-run.mjs'

const arg = (key) => process.argv.find((v) => v.startsWith(`--${key}=`))?.slice(key.length + 3)
const root = resolve(arg('root') ?? join(dirname(fileURLToPath(import.meta.url)), '..'))
const ALL = ['pick', 'multi', 'own', 'allow', 'deny', 'short', 'back', 'reduced', 'code-allow', 'code-deny']
const names = (arg('only') ?? ALL.join(',')).split(',')
const observe = process.argv.includes('--observe')
const framesTo = arg('frames')
const scratch = mkdtempSync(join(tmpdir(), 'helm-answer-card-'))
mkdirSync(join(scratch, 'home'))
const env = { ...sanitizeEnv(process.env).env, HOME: join(scratch, 'home'), HELM_HIDDEN: '1', HELM_FAKE_ENGINE: '1', HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: join(scratch, 'helm.env'), HELM_HOME: join(scratch, 'Helm'), HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'), HELM_SKILLS_DIR: join(scratch, 'skills'), HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000000' }
writeFileSync(env.HELM_ENV_FILE, '')
guardRun(env, { scratch })
let failed = 0

const app = await _electron.launch({ args: [root, '--mute-audio'], env, cwd: root, frameRate: 60 })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  const chats = await page.evaluate(async (names) => {
    const made = {}
    for (const name of names) {
      const code = name.startsWith('code')
      const asks = /allow|deny/.test(name)
      const now = Date.now()
      const dot = code ? null : await window.helm.dots.create({ name: `Scout ${name}`, look: { color: 'blue', shape: 'circle' } })
      if (dot) await window.helm.dots.update({ id: dot.id, setupDone: true, group: 'Answers' })
      const id = dot ? `dot_${dot.id}` : `chat-${name}`
      made[name] = { id, dot: dot?.id, title: `Chat ${name}` }
      const count = name === 'short' ? 1 : 12
      const timeline = Array.from({ length: count }, (_, n) => [
        { kind: 'user', id: `u${n}`, text: `Can you check item ${n + 1}?`, at: now - (count - n) * 60_000 },
        { kind: 'text', id: `a${n}`, text: `I checked item ${n + 1}. The checklist and the status page match.`, done: true }
      ]).flat()
      if (!asks) timeline.push({ kind: 'dot-setup', id: 'question', proposal: { cards: [{ kind: 'question', question: 'Where should I put the checklist?',
        options: ['In this chat', 'In a note', 'In my inbox', 'In the project folder'], ...(name === 'multi' ? { multi: true } : {}) }] } })
      const chat = { id, title: made[name].title, projectId: null, brain: dot?.brain ?? 'claude', access: asks ? 'ask' : 'full', running: false, needsYou: false, timeline, createdAt: now - 3_600_000, updatedAt: now, ...(dot ? { dir: dot.dir } : {}) }
      await window.helm.state.save({ chats: { [id]: JSON.stringify(chat) } })
    }
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, layout: 'codex', desktopMode: names.every((n) => n.startsWith('code')) ? 'code' : 'dots' } })
    return made
  }, names)
  await app.evaluate(() => {
    for (const brain of ['claude', 'deepseek']) {
      const engine = globalThis.__helmTest.chats.getEngine(brain)
      engine.opts.stepMs = 64
      engine.opts.chunkChars = 90
    }
  })
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    if (w.isVisible()) throw new Error('This needs a hidden window')
    w.setContentSize(1100, 760)
  })
  await page.reload()

  for (const name of names) {
    const { id, dot, title } = chats[name]
    const code = !dot
    const asks = /allow|deny/.test(name)
    await page.emulateMedia({ reducedMotion: name === 'reduced' ? 'reduce' : 'no-preference' })
    const mode = page.locator(`[data-mode-switch="${code ? 'code' : 'dots'}"]`)
    if (code && (await page.locator('[data-dots-row]').count())) {
      await page.evaluate(async () => { const s = await window.helm.settings.get(); await window.helm.settings.save({ ...s, appearance: { ...s.appearance, desktopMode: 'code' } }) })
      await page.reload()
      await page.waitForTimeout(800)
    } else if (!code && await mode.isVisible().catch(() => false)) await mode.click()
    if (dot) await page.locator(`:is([data-dots-row="${dot}"], [data-dots-pinned-dot="${dot}"])`).click()
    else await page.getByText(title, { exact: true }).first().click()
    await page.locator('[data-chat-scroller]').waitFor()
    await app.evaluate((_e, asks) => {
      const script = [
        ...(asks ? [{ do: 'approval-tool', kind: 'edit', title: 'Edit the launch checklist', detail: 'checklist.md', summary: '+2 -1' }] : []),
        { do: 'pause', ms: 1100 },
        { do: 'text', text: 'Done. The checklist is where you asked for it.' }, { do: 'message-done' }
      ]
      for (const brain of ['claude', 'deepseek']) globalThis.__helmTest.chats.getEngine(brain).opts.script = script
    }, asks)
    if (asks) {
      const box = page.locator(dot ? '[data-dot-composer] textarea' : '[data-composer] textarea').first()
      await box.fill('Add the new item to the checklist.')
      await box.press('Enter')
    }
    const target = asks
      ? page.locator(dot ? `[data-dot-approval] [data-choice-option="${name === 'allow' ? 0 : 2}"]` : '[data-approval="waiting"] button').nth(code && name === 'code-allow' ? 1 : 0)
      : page.locator('[data-dot-choice] [data-choice-option="2"]')
    await target.waitFor()
    await page.waitForTimeout(700)
    if (name === 'multi') {
      await page.locator('[data-choice-option="0"]').click()
      await page.locator('[data-choice-option="2"]').click()
    }
    if (name === 'own') {
      await page.locator('[data-choice-option="4"]').click()
      await page.locator('[data-choice-text]').fill('On the shared drive, next to the brief')
    }
    if (name === 'back') await page.locator('[data-chat-scroller]').evaluate((el) => {
      el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -60 }))
      el.scrollTop -= 60
    })
    await page.waitForTimeout(250)
    const button = ['multi', 'own'].includes(name) ? page.locator('[data-choice-done]') : target
    const box = await button.boundingBox()
    await app.evaluate(({ BrowserWindow }, keep) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents
      globalThis.__shots = []
      globalThis.__onPaint = (_e, _d, image) => globalThis.__shots.push({ t: Date.now(), jpg: image.toJPEG(92) })
      if (keep) wc.on('paint', globalThis.__onPaint)
    }, !!framesTo)
    await page.evaluate(() => {
      const trace = []
      const scroller = document.querySelector('[data-chat-scroller]')
      const list = scroller.querySelector('[data-chat-list]')
      const card = scroller.querySelector('[data-dot-choice], [data-dot-approval-wrap], [data-approval="waiting"]')
      const cardRow = card.closest('[data-row]')
      const rowKey = cardRow.dataset.row
      const old = [...list.querySelectorAll('[data-answer-text]')].at(-1)
      const known = new Set([...list.children].map((e) => e.dataset.row))
      let start = 0
      window.addEventListener('pointerdown', () => { start ||= performance.now(); window.__answerAt = Date.now() }, { capture: true, once: true })
      const seen = (el) => { let o = 1; for (let n = el; n && n !== scroller; n = n.parentElement) o *= +getComputedStyle(n).opacity; return o }
      const at = (el) => el ? Math.round(el.getBoundingClientRect().top * 10) / 10 : null
      let frame = requestAnimationFrame(function tick() {
        const row = [...list.children].find((e) => e.dataset.row === rowKey)
        const fresh = [...list.children].filter((e) => e.dataset.row && !known.has(e.dataset.row) && row && e.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING)
        const s = scroller.getBoundingClientRect()
        const last = scroller.querySelector('[data-chat-content]')
        trace.push({ t: start ? Math.round(performance.now() - start) : null, scroll: scroller.scrollTop, max: scroller.scrollHeight - scroller.clientHeight,
          old: at(old), top: at(row), bottom: row ? Math.round(row.getBoundingClientRect().bottom * 10) / 10 : null,
          content: last.offsetHeight, view: s.height,
          rows: fresh.map((e) => ({ key: e.dataset.row.slice(0, 12), top: at(e), h: e.offsetHeight, o: +seen(e.firstElementChild ?? e).toFixed(2), who: e.querySelector('[data-user-message]') ? 'him' : e.querySelector('[data-answer-text]') ? 'reply' : e.querySelector('[data-dot-working]') ? 'work' : '?' })) })
        frame = requestAnimationFrame(tick)
      })
      window.__stopTrace = () => { cancelAnimationFrame(frame); return trace }
    })
    await page.waitForTimeout(120)
    await app.evaluate(() => {
      const manager = globalThis.__helmTest.chats
      const respond = manager.respond
      globalThis.__answers = 0
      manager.respond = function (...a) { globalThis.__answers++; return respond.apply(this, a) }
      globalThis.__respondBack = () => { manager.respond = respond }
    })
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount: 2, delay: 5 })
    await page.waitForTimeout(1000)
    const answers = await app.evaluate(() => (globalThis.__respondBack(), globalThis.__answers))
    const trace = await page.evaluate(() => window.__stopTrace())
    const answerAt = await page.evaluate(() => window.__answerAt)
    if (framesTo) {
      const shots = await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.off('paint', globalThis.__onPaint)
        return globalThis.__shots.splice(0).map((s) => ({ t: s.t, b64: s.jpg.toString('base64') }))
      })
      const dir = join(framesTo, name)
      mkdirSync(dir, { recursive: true })
      shots.forEach((s, i) => writeFileSync(join(dir, `${String(i).padStart(3, '0')}.jpg`), Buffer.from(s.b64, 'base64')))
      writeFileSync(join(dir, 'times.json'), JSON.stringify(shots.map((s) => s.t - answerAt)))
      writeFileSync(join(dir, 'trace.json'), JSON.stringify(trace))
    }
    const from = trace.findLastIndex((f) => f.t === null)
    const run = trace.slice(Math.max(0, from))
    // Speed per frame, normalised to 60 fps: a frame the machine dropped is not a jump.
    const step = (read) => Math.max(0, ...run.slice(1).map((f, i) => {
      const a = read(run[i]); const b = read(f)
      return a == null || b == null ? 0 : Math.abs(b - a) / Math.max(1, ((f.t ?? 0) - (run[i].t ?? 0)) / 16.7)
    }))
    const popped = run.slice(1).some((f, i) => f.rows.some((r) => r.who !== 'reply' && r.o > 0.35 && !run[i].rows.some((p) => p.key === r.key)))
    const end = run.at(-1)
    const facts = {
      frames: run.length, content: [run[0].content, end.content], scroll: [Math.round(run[0].scroll), Math.round(end.scroll)],
      cardHeight: [Math.round(run[0].bottom - run[0].top), Math.round(end.bottom - end.top)],
      oldStep: +step((f) => f.old).toFixed(1), edgeStep: +step((f) => f.bottom).toFixed(1), heightStep: +step((f) => f.content).toFixed(1),
      popped, answers, atEnd: Math.abs(end.max - end.scroll) <= 1, his: end.rows.filter((r) => r.who === 'him').length
    }
    const moving = name !== 'reduced'
    // The calm curve's fastest frame covers about an eighth of the way; the old card did a third to all of it in one.
    const limit = (a, b) => 8 + Math.abs(b - a) * 0.15
    const ok = facts.atEnd && facts.his === (asks ? 0 : 1) && answers === (asks ? 1 : 0) && (!moving || (facts.oldStep <= limit(run[0].old, end.old) && facts.edgeStep <= limit(run[0].bottom, end.bottom) && facts.heightStep <= limit(...facts.content) && !popped))
    if (!ok && !observe) failed++
    console.log(`${ok ? 'PASS' : observe ? 'SEEN' : 'FAIL'} ${name}`, JSON.stringify(facts))
    if (process.argv.includes('--trace')) for (const f of run.filter((f, i) => i < 45)) console.log(`   ${f.t}ms scroll ${Math.round(f.scroll)}/${Math.round(f.max)} old ${f.old} card ${f.top}..${f.bottom} content ${f.content} ${f.rows.map((r) => `${r.who}@${r.top}+${r.h} o${r.o}`).join(' ')}`)
    await page.waitForTimeout(1200)
  }
} finally {
  await app.close().catch(() => undefined)
  rmSync(scratch, { recursive: true, force: true })
}
process.exitCode = failed ? 1 : 0
