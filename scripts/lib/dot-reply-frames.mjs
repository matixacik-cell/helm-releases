// The December 12 CEO setup. Send the actual native call in fragments, then
// deliberately ignore its instruction to finish silently, as the model did.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export const setup = {
  intro: "Hi Morgan, I'm CEO. What should I take off your plate first?\n\n",
  proposal: { cards: [{ kind: 'question', question: 'What should I run for you?', options: [
    'Email and calendar: triage, drafts, reminders', "Research and briefings on things I'm deciding",
    'Writing and editing: drafts, docs, posts', 'Watching a site, repo or competitor for changes',
    'Admin and follow-ups: chasing people, tracking tasks', 'Running several Dots on a bigger project'
  ] }] },
  tail: "I've put a question on your screen. Pick an option or type your own answer."
}
const report = 'Here is the weekly plan.\n\n| Day | Task | Owner |\n| --- | --- | --- |\n| Monday | Review the budget | Sam |\n| Friday | Send the final report | Alex |\n\n1. Check the **final figures**.\n2. Share the report.'
async function chunks(text, size, ms, send) {
  for (let i = 0; i < text.length; i += size) {
    send(text.slice(i, i + size))
    await delay(ms)
  }
}
export async function streamReply({ emit, history, table }) {
  const followup = history.at(-1)?.role === 'tool'
  if (table || followup) {
    await delay(380)
    await chunks(table ? report : setup.tail, 4, 80, (content) => emit({ content }))
    emit({}, 'stop')
    return
  }
  await chunks('The user just created me. I should say hello in one line, then ask a question card about what job they want me to do. One question, 2-6 concrete options.\n\nDon\'t announce the card. Lead with useful words.\n\nMy job field says: "Ask what your owner wants you to do." So ask what they want.\n\nOptions should be concrete: e.g. "Run my inbox and calendar", "Research and summarize things for me", "Draft and edit writing", "Keep an eye on a project or site", "Something else".\n\nKeep it to one question card.', 22, 42, (reasoning_content) => emit({ reasoning_content }))
  await chunks(setup.intro, 4, 65, (content) => emit({ content }))
  emit({ tool_calls: [{ index: 0, id: 'tool_ceo', type: 'function', function: { name: 'dot_setup', arguments: '' } }] })
  await chunks(JSON.stringify(setup.proposal), 10, 43, (part) => emit({ tool_calls: [{ index: 0, function: { arguments: part } }] }))
  emit({}, 'tool_calls')
}

// Stream-json from the fake Claude CLI, calling the real Helm MCP tool.
export async function streamClaude({ out, session, server, intro, proposal, tail }) {
  const line = (type, fields) => out({ type, session_id: session, parent_tool_use_id: null, ...fields })
  const stream = (type, fields) => line('stream_event', { event: { type, ...fields } })
  async function block(id, index, content_block, text, tool = false) {
    if (!index) stream('message_start', { message: { id } })
    stream('content_block_start', { index, content_block })
    await chunks(text, tool ? 10 : 4, tool ? 43 : 65, (part) => stream('content_block_delta', { index,
      delta: tool ? { type: 'input_json_delta', partial_json: part } : { type: 'text_delta', text: part } }))
    const content = [{ ...content_block, ...(tool ? { input: proposal } : { text }) }]
    line('assistant', { message: { id, role: 'assistant', content } })
    stream('content_block_stop', { index })
  }
  try {
    await server.ready
    await block('msg_intro', 0, { type: 'text', text: '' }, intro)
    await block('msg_intro', 1, { type: 'tool_use', name: 'mcp__helm-browser__dot_setup', id: 'tool_ceo', input: {} }, JSON.stringify(proposal), true)
    const { result } = await server.call('tools/call', { name: 'dot_setup', arguments: proposal })
    line('user', { message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool_ceo', content: result.content }] } })
    await delay(380)
    await block('msg_tail', 0, { type: 'text', text: '' }, tail)
    line('result', { subtype: 'success', is_error: false, result: tail, usage: {} })
  } finally {
    server.kill()
  }
}

// DOM measurements on every animation frame, including frames where the
// compositor has no new pixels to send. Track both timeline and DOM identity.
function startRecording() {
  const frames = window.dotFrames = []
  window.dotEvents = []
  window.helm.chat.onEvent((event) => window.dotEvents.push(event))
  const ids = new WeakMap()
  let serial = 0
  function measure() {
    const chat = document.querySelector('[data-dot-chat] [data-chat-content]')
    if (chat) {
      const area = chat.getBoundingClientRect()
      const rows = [...chat.querySelectorAll(chat.querySelector('[data-dot-work-row]')
        ? '[data-answer-text],[data-dot-setup],[data-dot-work-row]'
        : '[data-answer-text],[data-dot-setup],[data-worked],[data-dot-working]')].map((node) => {
        if (!ids.has(node)) ids.set(node, ++serial)
        const rect = node.getBoundingClientRect()
        const kind = node.hasAttribute('data-answer-text') ? 'text' : node.hasAttribute('data-dot-setup') ? 'card' : 'work'
        const blocks = [...node.querySelectorAll('.md > *')].map((b) => b.querySelector('table') ? 'TABLE' : b.tagName)
        return { kind, id: node.dataset.itemId ?? node.dataset.dotSetup ?? 'work', dom: ids.get(node),
          opacity: kind === 'card' ? Number(getComputedStyle(node.parentElement).opacity) : undefined,
          x: rect.x, y: rect.y, width: rect.width, height: rect.height, blocks, text: node.innerText,
          cells: [...node.querySelectorAll('th,td,li')].map((cell) => [cell.innerText, cell.getBoundingClientRect().x, cell.getBoundingClientRect().y]) }
      })
      frames.push({ t: Date.now(), x: area.x, y: area.y, rows,
        working: !!chat.querySelector('[data-dot-working],[data-dot-writing]'),
        errors: chat.querySelectorAll('[data-error]').length })
    }
    window.dotRaf = requestAnimationFrame(measure)
  }
  measure()
}

function measureFrames(frames) {
  const layouts = new Set()
  const removed = new Set()
  const reordered = new Set()
  const changed = new Set()
  const seen = new Map()
  let maxJump = 0
  let raw = false
  let afterthoughtFrames = 0
  let workingAfterCard = 0
  let errorFrames = 0
  for (const { rows, working, errors } of frames) {
    if (errors) errorFrames++
    if (rows.some((r) => r.kind === 'card')) {
      if (working) workingAfterCard++
      const text = rows.filter((r) => r.kind === 'text')
      if (text.length > 1 || text.some((r) => !setup.intro.startsWith(r.text.trim()))) afterthoughtFrames++
    }
    layouts.add(JSON.stringify(rows.map((r) => [r.kind, r.x, r.y, r.width, r.height, r.blocks, r.cells.length])))
    const items = rows.filter((r) => r.kind !== 'work')
    for (const [id, prior] of seen) {
      const i = items.findIndex((r) => r.id === id)
      if (i < 0 || items[i].dom !== prior.dom) removed.add(id)
      if (i >= 0 && i !== prior.index) reordered.add(id)
    }
    items.forEach((row, index) => {
      const prior = seen.get(row.id)
      if (prior) {
        if (row.kind !== prior.kind || prior.blocks.some((tag, i) => row.blocks[i] !== tag)) changed.add(row.id)
        maxJump = Math.max(maxJump, Math.abs(row.x - prior.x), Math.abs(row.y - prior.y))
        prior.cells.forEach(([text, x, y], i) => {
          const cell = row.cells[i]
          if (cell?.[0] === text) maxJump = Math.max(maxJump, Math.abs(x - cell[1]), Math.abs(y - cell[2]))
        })
      }
      if (row.kind === 'text') {
        raw ||= /\||\*\*|^\d+\.\s/m.test(row.text)
      }
      seen.set(row.id, { ...row, index })
    })
  }
  return { frames: frames.length, fps: Math.round(1000 * (frames.length - 1) / (frames.at(-1).t - frames[0].t)),
    layouts: layouts.size, removed: removed.size, reordered: reordered.size, changed: changed.size, maxJump, raw, afterthoughtFrames, workingAfterCard, errorFrames }
}

// Pick the last painted frame of each stage, including the final resting frame.
async function strip(app, frames, paints, table) {
  const stages = new Map()
  for (const f of frames) {
    if (!f.rows.length) continue
    const stage = f.rows.map((r) => r.kind === 'work' ? (/Worked for/.test(r.text) ? 'done' : 'live')
      : r.kind === 'card' ? 'card' : r.blocks.join(',') + r.cells.length + ':' + r.text.length).join('/')
    stages.set(stage, f)
  }
  const all = [...stages.values()]
  const selected = all.length <= 6 ? all : Array.from({ length: 6 }, (_, i) => all[Math.round(i * (all.length - 1) / 5)])
  const shots = selected.map((f) => paints.findLast((p) => p.t <= f.t - 70)?.data ?? paints[0].data)
  const final = all.at(-1)
  const crop = { x: Math.round(final.x) - 6, y: table ? 174 : Math.round(final.rows[0].y) - 40,
    width: final.errors ? 920 : 590, height: table ? 290 : final.errors ? 220 : 465 }
  return app.evaluate(({ nativeImage }, { shots, crop }) => {
    const { width, height } = crop
    const pixels = Buffer.alloc((width + 2) * shots.length * height * 4, 255)
    shots.forEach((shot, i) => {
      const frame = nativeImage.createFromBuffer(Buffer.from(shot, 'base64')).crop(crop).toBitmap()
      for (let y = 0; y < height; y++) frame.copy(pixels, ((y * shots.length + i) * (width + 2)) * 4, y * width * 4, (y + 1) * width * 4)
    })
    return nativeImage.createFromBitmap(pixels, { width: (width + 2) * shots.length, height }).toPNG().toString('base64')
  }, { shots, crop })
}

export async function recordReply({ app, page, requests, out, table, claude, normal, failures, baseline, alias }) {
  mkdirSync(out, { recursive: true })
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isVisible()) throw new Error('Expected hidden Electron')
    win.setContentSize(1280, 900)
    win.webContents.setFrameRate(60)
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.locator('[data-mode-switch]').click()
  const sheet = page.locator('[data-dots-sheet]')
  const box = page.locator('[data-dot-composer] textarea')
  if (table || normal) {
    if (await sheet.isVisible()) await sheet.getByRole('button', { name: 'Cancel' }).click()
    const dot = await page.evaluate(async ({ brain, model }) => {
      const dot = await window.helm.dots.create({ name: 'CEO', brain, model, look: { color: 'red', shape: 'circle' } })
      await window.helm.dots.update({ id: dot.id, setupDone: true, pinned: true })
      return dot.id
    }, claude ? { brain: 'claude', model: 'haiku' } : { brain: 'deepseek', model: 'helm-custom/' + alias })
    await page.locator('[data-dots-pinned-dot="' + dot + '"]').click()
    await box.fill(table ? 'Show me the weekly plan as a table and list.' : 'Ask me which task to start with.')
  } else {
    if (!await sheet.isVisible()) await page.locator('[data-dots-new]').click()
    await page.locator('[data-dots-name]').fill('CEO')
  }
  const cdp = await page.context().newCDPSession(page)
  const paints = []
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    paints.push({ data, t: 1000 * metadata.timestamp })
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 85, everyNthFrame: 1 })
  await page.evaluate(startRecording)
  if (table || normal) await box.press('Enter')
  else await page.locator('[data-dots-create]').click()
  await page.locator('[data-dot-composer] [aria-label="Stop"]').waitFor()
  // Stop disappears when the card appears. Keep recording until the fake
  // model has actually sent its unwanted last block and the engine settles.
  await page.waitForFunction(() => window.dotEvents.some((e) => e.type === 'turn-done'), null, { timeout: 30000 })
  await page.waitForTimeout(500)
  const frames = await page.evaluate(() => {
    cancelAnimationFrame(window.dotRaf)
    return window.dotFrames
  })
  await cdp.send('Page.stopScreencast')
  const metrics = measureFrames(frames)
  const waits = requests.slice(1, failures + 1).map((r, i) => r.started - requests[i].started)
  console.log(metrics, 'backoff ms', waits, 'paints', paints.length, 'requests', requests.length)
  writeFileSync(join(out, 'frames.json'), JSON.stringify(frames))
  writeFileSync(join(out, 'metrics.json'), JSON.stringify({ ...metrics, requests: requests.length, backoffMs: waits }, null, 2))
  const image = await strip(app, frames, paints, table)
  writeFileSync(join(out, 'strip.png'), Buffer.from(image, 'base64'))
  assert.deepEqual(errors, [])
  if (failures) assert.ok(waits[0] >= 2900)
  if (failures >= 2) assert.ok(waits[1] >= 5900)
  if (failures === 3) {
    assert.equal(requests.length, 3)
    const error = page.locator('[data-dot-chat] [data-error]')
    assert.equal(await error.count(), 1)
    assert.match(await error.innerText(), /503/)
    assert.ok(metrics.errorFrames > 0)
    assert.ok(frames.every((f) => !f.errors || (!f.working && f.errors === 1)))
    await error.getByRole('button', { name: 'Retry', exact: true }).click()
    await page.waitForFunction(() => window.dotEvents.filter((e) => e.type === 'turn-done').length === 2)
    assert.equal(requests.length, table ? 4 : 5)
    await page.locator(table ? '[data-answer-text]' : '[data-dot-setup]').waitFor()
    return
  }
  assert.equal(requests.length, claude ? 0 : failures + (table ? 1 : 2))
  if (!table && !claude) {
    assert.ok(requests[failures].body.tools.some((tool) => tool.function.name === 'dot_setup'))
    assert.equal(requests.at(-1).body.messages.at(-1).role, 'tool')
  }
  if (baseline) return
  if (!table) {
    assert.equal(metrics.layouts, 5, 'original setup layouts')
    assert.ok(await page.evaluate((tail) => window.dotEvents.some((e) => e.type === 'message-done' && e.text.includes(tail)), setup.tail))
    const saved = await page.evaluate(() => window.helm.state.loadSync())
    assert.ok(saved.includes('What should I run for you?') && !saved.includes('put a question on your screen'))
  }
  const work = frames.flatMap(({ rows }) => rows.filter((row) => row.kind === 'work'))
  assert.equal(new Set(work.map((row) => [row.dom, row.x, row.y, row.height].join(','))).size, 1, 'work folded in place')
  assert.match(work.at(-1).text, /Worked for/)
  let prefix = ''
  for (const { rows } of frames) {
    const bubble = rows.find((r) => r.kind === 'text')
    if (!bubble) continue
    assert.ok(bubble.text.startsWith(prefix), 'the visible answer only grows')
    prefix = bubble.text
  }
  const messages = frames.at(-1).rows.filter((r) => r.kind !== 'work')
  assert.deepEqual(messages.map((r) => r.kind), table ? ['text'] : ['text', 'card'])
  if (table) assert.deepEqual(messages[0].blocks, ['P', 'TABLE', 'OL'])
  else {
    assert.equal(messages[0].text.trim(), setup.intro.trim())
    let opacity = 0
    for (const card of frames.flatMap(({ rows }) => rows.filter((r) => r.kind === 'card'))) {
      assert.ok(card.opacity >= opacity, 'the question must not fade out or start over')
      opacity = card.opacity
      for (const option of setup.proposal.cards[0].options) assert.ok(card.text.includes(option))
    }
    assert.equal(opacity, 1)
  }
  for (const key of ['removed', 'reordered', 'changed', 'maxJump', 'raw', 'afterthoughtFrames', 'workingAfterCard', 'errorFrames']) assert.ok(!metrics[key], key)
}
