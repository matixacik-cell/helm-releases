#!/usr/bin/env node
/**
 * Send in the real Dots chat, offscreen and with a fake model. Record every animation
 * frame through the reply. The latest content must keep its normal composer gap.
 * npm run build && node scripts/safe-run.mjs node scripts/e2e-dot-send-jump.mjs --out=<dir>
 * --only=first,short,long,reading,streaming,card,card-keys,card-reduced,returned,files,summary,overflow,read-stream --sizes=1280x800,1440x900
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (key) => process.argv.find((value) => value.startsWith(`--${key}=`))?.slice(key.length + 3)
const names = (arg('only') ?? 'first,short,long,reading,streaming,card,card-keys,card-reduced,returned,files,summary,overflow,read-stream').split(',')
const sizes = (arg('sizes') ?? '1280x800,1440x900').split(',')
const out = arg('out')
if (out) mkdirSync(out, { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'helm-dot-send-jump-'))
const home = join(scratch, 'home')
const deliverables = join(scratch, 'deliverables')
mkdirSync(home)
mkdirSync(deliverables)
const env = { ...sanitizeEnv(process.env).env, HOME: home, HELM_HIDDEN: '1', HELM_FAKE_ENGINE: '1', HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: join(scratch, 'helm.env'), HELM_HOME: join(scratch, 'Helm'), HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'), HELM_SKILLS_DIR: join(scratch, 'skills'), HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000000' }
writeFileSync(env.HELM_ENV_FILE, '')
guardRun(env, { scratch })
const scroll = '[data-chat-scroller]'
const message = '[data-user-message] [data-chat-text]'
const composer = '[data-dot-composer]'
const normalGap = 52 // Existing Dots chat padding above the composer.
const sendText = 'Can you check this for me?'
let failed = 0

const app = await _electron.launch({ args: [root, '--mute-audio'], env, cwd: root })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  const dots = await page.evaluate(async ({ names, deliverables }) => {
    const results = {}
    for (const [index, name] of names.entries()) {
      const dot = await window.helm.dots.create({ name: `Scout ${name} ${index}`, look: { color: 'blue', shape: 'circle' } })
      await window.helm.dots.update({ id: dot.id, setupDone: true, group: 'Scroll tests' })
      const id = `dot_${dot.id}`
      const dir = name.startsWith('files') ? deliverables : dot.dir
      results[name] = { dot: dot.id, id, dir }
      if (name.startsWith('first')) continue
      const now = Date.now()
      const count = /^(first|short)/.test(name) ? 1 : 70
      const timeline = Array.from({ length: count }, (_, n) => [
        { kind: 'user', id: `u${n}`, text: `Can you check item ${n}?`, at: now - (count - n) * 60_000 },
        { kind: 'text', id: `a${n}`, text: `I checked item ${n}. The checklist and the status page match.`, done: true }
      ]).flat()
      if (name.startsWith('card')) timeline.push({
        kind: 'dot-setup', id: 'question', proposal: { cards: [{ kind: 'question', question: 'Where should I put the checklist?', options: ['In this chat', 'In a note', 'In my inbox', 'In the project folder'] }] }
      })
      if (name.startsWith('returned')) timeline.push({
        kind: 'approval', id: 'handoff', title: 'Sign in to the test page', toolKind: 'other', state: 'waiting', takeover: true
      })
      const chat = { id, title: dot.name, dir, projectId: null, brain: dot.brain, access: 'full', running: false, needsYou: false, timeline, createdAt: now - 3_600_000, updatedAt: now }
      await window.helm.state.save({ chats: { [id]: JSON.stringify(chat) } })
    }
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, general: { ...s.general, enterWhileRunning: 'steer' },
      appearance: { ...s.appearance, layout: 'codex', desktopMode: 'dots' } })
    return results
  }, { names: sizes.flatMap((size) => names.map((name) => `${name}-${size}`)), deliverables })

  await app.evaluate(() => {
    // A repeatable short reply, with the fake engine's long-stream keyword available too.
    for (const brain of ['claude', 'deepseek']) {
      const options = globalThis.__helmTest.chats.getEngine(brain).opts
      options.stepMs = 64
      options.chunkChars = 90
    }
  })
  await page.reload()
  const mode = page.locator('[data-mode-switch="code"]')
  if (await mode.isVisible()) await mode.click()
  const cdp = await page.context().newCDPSession(page)
  let frames = []
  cdp.on('Page.screencastFrame', (frame) => {
    frames.push({ t: frame.metadata.timestamp, data: frame.data })
    void cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => undefined)
  })

  for (const size of sizes) {
    const [width, height] = size.split('x').map(Number)
    await app.evaluate(({ BrowserWindow }, bounds) => {
      const window = BrowserWindow.getAllWindows()[0]
      if (window.isVisible()) throw new Error('The probe needs a hidden Electron window')
      window.setContentSize(...bounds)
      window.webContents.setFrameRate(60)
    }, [width, height])
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height])
    for (const name of names) {
      const card = name.startsWith('card')
      const reduced = name === 'card-reduced'
      await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
      const key = `${name}-${size}`
      const { dot, id, dir } = dots[key]
      const openDot = (dotId) => page.locator(`:is([data-dots-row="${dotId}"], [data-dots-pinned-dot="${dotId}"])`).click()
      await openDot(dot)
      await app.evaluate((_electron, { name, card }) => {
        const script = [
          ...(name === 'summary' || card ? [{ do: 'tool', kind: 'read', title: 'Read the checklist', ms: card ? 450 : 250 }] : []),
          { do: 'text', text: 'I checked the status page. Here is what I found.' },
          { do: 'message-done' }
        ]
        for (const brain of ['claude', 'deepseek']) globalThis.__helmTest.chats.getEngine(brain).opts.script = script
      }, { name, card })
      const box = page.locator('[data-dot-composer] textarea')
      const stop = page.getByRole('button', { name: 'Stop', exact: true })
      await box.waitFor()
      const readBack = () => page.locator(scroll).evaluate((el) => {
        el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -330 }))
        el.scrollTop -= 330
      })
      if (name === 'reading') await readBack()
      if (name === 'streaming') {
        await box.fill('Please stream a long answer')
        await box.press('Enter')
        await stop.waitFor()
        await page.locator('[data-answer-text] .md').last().filter({ hasText: 'Line 1 of a long answer' }).waitFor()
      }
      let gaveBackAtBottom = true
      if (name === 'returned') {
        await page.locator('[data-takeover="waiting"]').waitFor()
        // Replay the real engine event sent when the runner accepts Give back control.
        await app.evaluate((_electron, chatId) => globalThis.__helmTest.chats.forward({
          type: 'approval-done', chatId, requestId: 'handoff', allowed: true
        }), id)
        await page.locator('[data-takeover="allowed"]').waitFor()
        gaveBackAtBottom = await page.locator(scroll).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop <= 1)
      }
      const words = card ? 'In this chat'
        : ['overflow', 'read-stream'].includes(name) ? 'Please stream a long answer'
          : name === 'files' ? 'Create a text file called report.txt.' : sendText
      if (!card) await box.fill(words)
      const sentBubble = page.locator(message).filter({ hasText: words })
      frames = []
      if (out) await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 65, maxWidth: 720, maxHeight: 450, everyNthFrame: 1 })
      await page.evaluate(({ words, scroll, message, composer, streaming }) => {
        const previous = document.querySelector('[data-dot-choice]') && [...document.querySelectorAll('[data-answer-text]')].at(-1)
        let start = 0
        const trace = []
        let sentAt
        window.stopDotSendTrace = () => {
          cancelAnimationFrame(frame)
          document.removeEventListener('keydown', send, true)
          document.removeEventListener('click', send, true)
          return trace
        }
        const send = (e) => {
          if (e.type === 'keydown' && e.key !== 'Enter') return
          if (!start) start = performance.now()
        }
        document.addEventListener('keydown', send, true)
        document.addEventListener('click', send, true)
        let frame = requestAnimationFrame(function tick(now) {
          const scroller = document.querySelector(scroll)
          const box = document.querySelector(composer)
          const s = scroller.getBoundingClientRect()
          const composerTop = box.getBoundingClientRect().top
          const list = scroller.querySelector('[data-chat-list]')
          const row = list.lastElementChild
          const bubble = row?.querySelector(`${message}, [data-answer-text]`)
          const working = scroller.querySelector('[data-dot-working]')
          const confirmation = scroller.querySelector('[data-answer-fold="closing"]')
          // A virtual spacer represents older or newer messages outside the rendered window.
          // The last real row's box is stable while a newly arrived bubble settles a few pixels.
          const tail = working ?? (row?.hasAttribute('data-row') ? row : null)
          const b = [...list.querySelectorAll(message)].findLast((el) => el.textContent.includes(words))
          if (b) sentAt = Number(b.closest('[data-item]').dataset.item)
          const answer = [...list.querySelectorAll('[data-answer-text] .md')].at(-1)
          const count = answer?.textContent.length ?? 0
          const reply = sentAt != null && (streaming || Number(answer?.closest('[data-item]')?.dataset.item) > sentAt) && count > 0
          const max = scroller.scrollHeight - scroller.clientHeight
          const gap = (el) => el ? +(composerTop - el.getBoundingClientRect().bottom).toFixed(2) : null
          trace.push({
            t: start ? +(performance.now() - start).toFixed(1) : null, frameTime: now,
            scroll: scroller.scrollTop, max, composerTop, previousTop: previous?.getBoundingClientRect().top,
            duration: confirmation?.getAnimations()[0]?.effect.getComputedTiming().endTime,
            bubbleGap: gap(bubble), sentGap: gap(b), tailGap: gap(tail),
            blankBelow: max > 0 && tail ? +(s.bottom - tail.getBoundingClientRect().bottom + max - scroller.scrollTop).toFixed(2) : 0,
            phase: working ? 'thinking' : reply ? (box.querySelector('button[aria-label="Stop"]') ? 'reply' : 'done') : 'send',
            sent: sentAt != null, count,
            reading: window.dotProbeReading === true
          })
          frame = requestAnimationFrame(tick)
        })
        window.dotProbeReading = false
      }, { words, scroll, message, composer, streaming: name === 'streaming' })
      await page.waitForTimeout(45)
      if (name === 'card-keys') {
        await page.locator('[data-dot-choice] [data-choice-option="1"]').focus()
        await page.keyboard.press('ArrowUp')
        await page.keyboard.press('Enter')
      } else if (card) await page.locator('[data-dot-choice] [data-choice-option="0"]').click()
      else await box.press('Enter')
      await sentBubble.waitFor()
      if (name === 'read-stream') {
        await page.waitForFunction(() => document.querySelector('[data-answer-text] .md')?.closest('[data-chat-scroller]')?.scrollTop > 0 &&
          [...document.querySelectorAll('[data-answer-text] .md')].at(-1)?.textContent.includes('Line 30'))
        await page.evaluate(() => { window.dotProbeReading = true })
        await readBack()
      }
      await stop.waitFor({ state: 'detached' })
      if (name === 'files') {
        writeFileSync(join(dir, 'report.txt'), 'Status page checked.\n')
        await app.evaluate((_electron, chatId) => globalThis.__helmTest.chats.forward({
          type: 'changes', chatId, turnId: 'report', saved: false,
          files: [{ path: 'report.txt', name: 'report.txt', status: 'added', adds: 1, dels: 0 }]
        }), id)
        await page.locator('[data-turn-files="report"]').waitFor()
      }
      if (name === 'summary') await page.locator('[data-worked-toggle]').waitFor()
      await page.waitForTimeout(180)
      if (out) await cdp.send('Page.stopScreencast')
      const trace = await page.evaluate(() => window.stopDotSendTrace())
      const sent = trace.filter((f) => f.t != null && f.sent && !f.reading)
      const followed = sent.filter((f) => f.max > 0)
      const blank = Math.max(0, ...followed.map((f) => f.blankBelow))
      const deviation = Math.max(0, ...followed.filter((f) => f.tailGap != null).map((f) => Math.abs(f.tailGap - normalGap)))
      const beforeSend = trace[trace.findIndex((f) => f.sent) - 1]
      const motion = beforeSend ? [beforeSend, ...sent] : sent
      const directions = motion.slice(1).map((f, index) => {
        const delta = f.scroll - motion[index].scroll
        return Math.abs(delta) > 1 ? Math.sign(delta) : 0
      }).filter(Boolean)
      const reversals = directions.filter((dir, index) => index > 0 && dir !== directions[index - 1]).length
      const reading = trace.filter((f) => f.reading).slice(3)
      const readingDrift = reading.length ? Math.max(...reading.map((f) => f.scroll)) - Math.min(...reading.map((f) => f.scroll)) : 0
      const stayedReading = name !== 'read-stream' || (reading.length > 10 && readingDrift <= 2 && reading.at(-1).max - reading.at(-1).scroll > 160)
      const gotReply = sent.some((f) => f.phase === 'reply') && trace.some((f) => f.phase === 'done')
      const gotThinking = name === 'streaming' || sent.some((f) => f.phase === 'thinking')
      const continued = name !== 'streaming' || trace.at(-1).count > sent[0]?.count
      const last = trace.at(-1)
      const frameSteps = trace.slice(1).map((f, index) => f.frameTime - trace[index].frameTime).sort((a, b) => a - b)
      const medianFrameMs = +frameSteps[Math.floor(frameSteps.length / 2)].toFixed(1)
      const rested = !(name === 'first' || name === 'short') || trace.every((f) => f.scroll === 0)
      const returnedFromReading = name !== 'reading' || (beforeSend?.max - beforeSend?.scroll > 160 && sent[0].max - sent[0].scroll <= 1)
      const tall = name !== 'overflow' || last.max - (trace[0]?.max ?? 0) > height
      // Compare against the last frame before selection, including the first pressed frame.
      // Include the handoff to the new message and working line until the reply arrives.
      const baseline = trace.findLast((f) => f.t == null)
      const fold = trace.filter((f) => f.t != null && (!f.sent || f.phase === 'thinking'))
      const expectedMotion = reduced ? fold.every((f) => !f.duration) : fold.some((f) => f.duration > 0)
      const steady = card
        // The card closes and the chat settles with it: no gap kept, never more than a few pixels in one frame.
        ? reversals === 0 && expectedMotion && baseline?.previousTop != null && fold.every((f, i) =>
          (reduced || Math.abs(f.previousTop - (fold[i - 1] ?? baseline).previousTop) <= 12) && f.composerTop === baseline.composerTop &&
          Math.abs(f.max - f.scroll) <= 1)
        : reversals === 0
      let reopened = true
      if (['short', 'long', 'files', 'overflow'].includes(name)) {
        const other = Object.values(dots).find((candidate) => candidate.dot !== dot)
        if (other) {
          await openDot(other.dot)
          await page.locator(`[data-dot-chat="${other.dot}"]`).waitFor()
          await openDot(dot)
          await page.locator(`[data-dot-chat="${dot}"]`).waitFor()
          const again = await page.locator(scroll).evaluate(async (el, composer) => {
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
            const row = el.querySelector('[data-chat-list]').lastElementChild
            return {
              gap: document.querySelector(composer).getBoundingClientRect().top - row.getBoundingClientRect().bottom,
              end: el.scrollHeight - el.clientHeight - el.scrollTop
            }
          }, composer)
          reopened = Math.abs(again.gap - last.tailGap) <= 2 && again.end <= 1
        }
      }
      const pass = gotReply && gotThinking && continued && rested && returnedFromReading && stayedReading && tall && reopened && gaveBackAtBottom &&
        blank <= normalGap + 2 && deviation <= 2 && steady
      if (!pass) failed++
      console.log(`${pass ? 'PASS' : 'FAIL'} ${key}`, JSON.stringify({
        frames: sent.length, medianFrameMs, blank, deviation, reversals, foldFrames: fold.length, steady, rested, gotReply, gotThinking, continued, returnedFromReading, stayedReading, tall, reopened, gaveBackAtBottom, lastGap: last.tailGap
      }))
      if (out) {
        const dir = join(out, key)
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'trace.json'), JSON.stringify(trace, null, 2))
        if (frames.length) {
          const start = frames[0].t
          const samples = [0, 0.1, 0.2, 0.32, 0.55, 0.85, 1.25, Infinity]
          for (const [i, offset] of samples.entries()) {
            const frame = frames.find((value) => value.t >= start + offset) ?? frames.at(-1)
            writeFileSync(join(dir, `frame-${i}.jpg`), Buffer.from(frame.data, 'base64'))
          }
        }
      }
    }
  }
} finally {
  await app.close().catch(() => undefined)
  rmSync(scratch, { recursive: true, force: true })
}
process.exitCode = failed ? 1 : 0
