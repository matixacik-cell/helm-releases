/** Hidden, caged, FakeComputer only. Run through scripts/safe-run.mjs.
 * Default is entirely local. Paid file replay is only through bench-computer.mjs --live-voice. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { FakeComputer } from './lib/fake-computer.mjs'
import { forwardGate, launchVoice, until, voiceEnv, voicePage } from './lib/hidden-live.mjs'
import { assertSafeRun } from './lib/safe-run.mjs'

const root = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(tmpdir(), 'helm-voice-'))
const real = process.argv.includes('--live-voice')
const timing = process.argv.includes('--notes-timing')
if (timing) assert(!real && process.env.DEEPSEEK_GATE_URL && process.env.DEEPSEEK_GATE_TOKEN)
const arg = name => process.argv.find(s => s.startsWith('--' + name + '='))?.slice(name.length + 3)
const task = arg('task')
const report = arg('report')
const shots = arg('shots')
const profile = join(scratch, 'profile')
const log = join(scratch, 'actions')
const trace = join(scratch, 'trace')
const screen = join(scratch, 'screen.json')
const rows = path => existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
const calls = []
const voiceRequests = []
let pending = 0
const token = randomUUID()
const replies = []
const partials = []
let authorized = false
if (real) {
  assert(process.argv[1].endsWith('/bench-computer.mjs') && report && !existsSync(report))
  assert(process.env.HELM_VOICE_FIXTURE && ['notes', 'textedit'].includes(task))
  assert(process.env.ELEVENLABS_API_KEY)
  assert(process.env.DEEPSEEK_GATE_URL && process.env.DEEPSEEK_GATE_TOKEN && process.env.HELM_VOICE_APPROVED === 'one')
}
const reportRequests = []
const reportLine = 'The harbour list is finished: three boats leave before nine.'
const server = createServer(async (req, res) => {
  if (!authorized || req.headers.authorization !== 'Bearer ' + token || req.url !== '/v1/chat/completions' ||
      req.method !== 'POST' || calls.length >= (real ? 8 : 80) || pending >= 2) return res.writeHead(403).end()
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  const { messages, response_format, max_tokens, tools, tool_choice } = JSON.parse(body)
  const prompt = messages.at(-1).content
  // Validate the Live protocol independently of the prompt wording.
  const recovery = tool_choice === 'required' && tools?.length
  if ((!recovery && response_format?.type !== 'json_object') || messages[0].role !== 'system' ||
      messages.at(-1).role !== 'user') return res.writeHead(403).end()
  if (max_tokens === 1) return res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: [DONE]\n\n')
  const input = JSON.parse(prompt)
  if (!real && input.outcome) {
    // Work handed over by voice ended. This request has no tools.
    reportRequests.push(input)
    const line = JSON.stringify({ choices: [{ delta: { content: JSON.stringify({ say: reportLine }) }, finish_reason: 'stop' }] })
    return res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: ' + line + '\n\ndata: [DONE]\n\n')
  }
  if (typeof input.words !== 'string' || typeof input.final !== 'boolean') return res.writeHead(400).end()
  voiceRequests.push(input)
  calls.push(Date.now())
  if (!real && !timing) {
    // A fast launch can trigger another partial before the commit.
    // Unscripted partials wait without consuming the next final decision.
    const script = (input.final || shots ? replies : partials).shift()
    const content = typeof script === 'function' ? await script(input) : script ?? 'wait'
    const rows = content.split('\n')
    const tool = rows.find(row => !row.startsWith('say ') && row !== 'more') ||
      (input.allowed.includes('report') ? 'report' : 'answer')
    const [operation, ...args] = tool.split(' ')
    const name = ({ t: 'enterText', c: 'click', k: 'key' })[operation] ?? operation
    const inputArgs = { target: args.join(' '), say: rows.find(row => row.startsWith('say '))?.slice(4) || '', more: rows.includes('more') }
    if (!input.final) {
      inputArgs.risk = false
      inputArgs.clause = input.words
    }
    if (name === 'enterText') {
      inputArgs.text = inputArgs.target
      inputArgs.field = ''
      delete inputArgs.target
    }
    if (name === 'watch') {
      [inputArgs.app, inputArgs.window, inputArgs.running] = inputArgs.target.split('|')
      delete inputArgs.target
    }
    const { say, ...fields } = inputArgs
    const reply = JSON.stringify({ [name]: fields, say })
    const delta = recovery
      ? { tool_calls: [{ index: 0, function: { name, arguments: JSON.stringify(inputArgs) } }] }
      : { content: reply }
    const line = JSON.stringify({ choices: [{ delta, finish_reason: recovery ? 'tool_calls' : 'stop' }] })
    return res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: ' + line + '\n\ndata: [DONE]\n\n')
  }
  if (timing) console.log('Gate request', calls.length)
  pending++
  try {
    await forwardGate(req, res, body)
  } catch { res.destroy() } finally { pending-- }
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
for (const path of ['home', 'profile', 'tmp']) mkdirSync(join(scratch, path))
writeFileSync(join(scratch, 'empty.env'), '')
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  ...(shots ? { models: { cli: { model: 'chatgpt/gpt-6.2-sol' } } } : {}),
  general: { defaultAccess: 'full', defaultBrain: shots ? 'cli' : 'claude' }, appearance: { theme: arg('theme') || 'light', ...(process.argv.includes('--sections') ? { layout: 'codex', look: 'codex', desktopMode: 'code' } : {}) },
  island: { enabled: !!shots }, computer: { enabled: true, live: true, edgeGlow: true }
}))
const env = voiceEnv(scratch, process.env)
Object.assign(env, {
  HELM_COMPUTER_HELPER: join(root, 'scripts/lib/fake-computer.mjs'),
  HELM_COMPUTER_FAKE_LOG: log, HELM_COMPUTER_TRACE: trace, HELM_COMPUTER_FAKE_SAVE_DIR: join(scratch, 'saved'),
  HELM_COMPUTER_FAKE_LIVE: '1', HELM_COMPUTER_FAKE_STATE: screen,
  HELM_COMPUTER_FAKE_APPS: new FakeComputer({ live: true }).apps.map(a => a.name).join(','),
  HELM_COMPUTER_FAKE_CLOSED: 'Notes', HELM_COMPUTER_FAKE_BIG: '1',
  DEEPSEEK_GATE_TOKEN: token, DEEPSEEK_GATE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
  ELEVENLABS_API_KEY: real ? process.env.ELEVENLABS_API_KEY : randomUUID(),
  ...(real ? { HELM_VOICE_FIXTURE: process.env.HELM_VOICE_FIXTURE } : { HELM_FAKE_VOICE: '1', HELM_TEST_GPU: '1' })
})
if (arg('denied') === 'mic') env.HELM_FAKE_VOICE_DENIED = '1'
if (['key', 'speech'].includes(arg('without'))) delete env.ELEVENLABS_API_KEY
if (arg('without') === 'gate') delete env.DEEPSEEK_GATE_TOKEN
if (arg('without') === 'mac') env.HELM_TEST_WINDOWS_COMPUTER = '1'
assertSafeRun({ env, cwd: root, realModel: real || timing })
let app
let page
const inject = event => app.evaluate((_, e) => globalThis.__helmTest.liveVoice.inject(e), event)
const words = (text, final = true) => inject({ type: 'words', text, role: 'user', final })
const state = () => app.evaluate(() => globalThis.__helmTest.liveVoice?.status)
const events = () => app.evaluate(() => globalThis.__helmTest.liveVoice?.events)
const engine = () => page.evaluate(() => window.__voiceEvents)
async function run() {
  app = await launchVoice(env)
  page = await voicePage(app, shots)
  const button = page.locator('[data-live-switch]').first()
  if (arg('without')) {
    await button.click()
    await page.getByText(/Live is unavailable|Turn on Computer use|Live is available on Mac/).first().waitFor()
    assert.equal(await button.getAttribute('aria-checked'), 'false')
    console.log('PASS unavailable Live explains why', arg('without'))
    return
  }
  await button.waitFor()
  assert.equal(await button.getAttribute('aria-checked'), 'false')
  await page.evaluate(() => {
    window.__voiceEvents = []
    window.helm.chat.onEvent(e => window.__voiceEvents.push({ ...e, at: Date.now() }))
  })
  if (!real) page.on('console', m => { if (/WebGL|shader/.test(m.text())) console.log(m.text().slice(0, 180)) })
  if (!real) console.log('Offscreen WebGL', await page.evaluate(() => !!document.createElement('canvas').getContext('webgl')))
  authorized = true
  if (shots) {
    const { capture } = await import('./lib/live-voice-shots.mjs')
    await capture({ app, page, button, inject, words, until, state, shots, replies, theme: arg('theme') })
    return
  }
  await button.click()
  if (!real && arg('denied') === 'mic') {
    await page.getByRole('button', { name: 'Open Privacy' }).waitFor()
    assert.equal((await state()).chatId, undefined)
    assert.equal((await events()).length, 0)
    console.log('PASS denied microphone offers Privacy without connecting')
    return
  }
  await until(async () => (await state())?.ready, 'connection', 17000)
  if (real) {
    await until(async () => (await events()).some(e => e.event.type === 'playing') || !(await state())?.ready, 'spoken audio', 25000)
    await sleep(450)
    return
  }
  const done = (n, timeout) => until(async () => (await engine()).filter(e => e.type === 'turn-done').length >= n, 'chat turn ' + n, timeout)
  if (timing) {
    for (let n = 1; n <= Number(arg('runs') ?? 1); n++) {
      if (n > 1) {
        await page.locator('[data-live-end]').first().click()
        await until(async () => !(await state()).chatId, 'end')
        await page.locator('[data-live-switch=off]').first().click()
        await until(async () => (await state()).ready, 'ready')
      }
      const before = rows(log).length
      const start = Date.now()
      await words('Open Notes and type', false)
      await sleep(600)
      const final = Date.now()
      await words('Open Notes and type hello in a new note.')
      await until(async () => (await events()).filter(e => e.event.type === 'say').length >= n, 'spoken result', 25000)
      const action = rows(trace).filter(t => t.timing).at(-1).timing.actions[0]
      const spoken = (await events()).filter(e => e.event.type === 'say').at(-1)
      console.log('Notes', n, 'first ms', action?.dispatch - start, 'reply ms', spoken.at - final,
        'typed exactly once', rows(log).slice(before).filter(e => e.text === 'hello').length === 1, 'steps', rows(log).slice(before).map(e => e.do).filter(Boolean), 'spoken', spoken.event.text)
      await sleep(350)
    }
    return
  }
  partials.push('open Notes')
  replies.push('read Notes\nsay Starting your new note.\nmore',
    input => 'c ' + input.window.match(/(e\d+) button "New Note"/i)?.[1] + '\nmore', 't hello\nmore', 'say Wrote the note.')
  await words('Open Notes and type', false)
  await page.getByText('Open Notes and type', { exact: true }).first().waitFor({ timeout: 300 })
  await until(() => rows(log).some(e => e.do === 'open_app'), 'launch on partial', 700)
  assert(!rows(log).some(e => e.do === 'type'))
  const timingLog = join(profile, 'live-timing.log')
  // The name can be in the log a moment before its number.
  let latency
  await until(() => latency = existsSync(timingLog) && readFileSync(timingLog, 'utf8').match(/heard_to_bubble_ms \d+ (\d+)/), 'first DOM commit')
  assert(latency && Number(latency[1]) <= 300)
  assert.equal(await page.locator('[data-live-bar] [role=status]').first().textContent(), 'Listening')
  assert.equal(await app.evaluate(() => globalThis.__helmTest.computer.cursor.state.edges), 0)
  await words('Open Notes and type hello in a new note.')
  await done(1)
  assert(rows(log).some(e => e.text === 'hello'))
  await page.getByText('Wrote the note.', { exact: false }).first().waitFor()
  assert(voiceRequests.some(r => r.dispatched.includes('Opened Notes')))
  assert.equal(rows(log).filter(e => e.do === 'open_app' && e.app === 'Notes').length, 1)
  for (const phase of ['partial_heard','model_request','first_token','tool_call','action_sent','first_speech'])
    assert(readFileSync(timingLog, 'utf8').includes(phase))
  // The user sees the steps happen: only the result is said.
  const spoken = (await events()).filter(e => e.event.type === 'say').map(e => e.event.text)
  assert(spoken.some(text => /wrote the note/i.test(text)) && !spoken.some(text => /new note/i.test(text)))
  await until(() => readFileSync(timingLog, 'utf8').includes('ack_ms'), 'first audible acknowledgement')
  console.log('PASS bubble within 300 ms, early launch within 700 ms, typing after commit')
  replies.push('read TextEdit\nmore','t corrected\nsay Corrected.', 'done')
  await words('In Mail type wrong', false)
  await page.getByText('In Mail type wrong', { exact: true }).first().waitFor()
  await words('Open TextEdit and type corrected')
  await done(2)
  assert.equal(await page.getByText('In Mail type wrong', { exact: true }).count(), 0)
  assert.equal((await engine()).filter(e => e.type === 'live-speech' && e.text === 'In Mail type wrong')[0].id,
    (await engine()).find(e => e.type === 'live-speech' && e.text === 'Open TextEdit and type corrected').id)
  assert(rows(log).some(e => e.text === 'corrected' && e.app === 'TextEdit'))
  assert(!rows(log).some(e => e.text === 'wrong' || e.text === 'discarded'))
  console.log('PASS corrected partial and stable bubble identity')
  replies.push('read Mail\nmore', input => 'c ' + input.window.match(/(e\d+) button "Send"/i)?.[1] + '\nmore', 'say Sent it.')
  await words('Send in Mail')
  await until(async () => (await events()).some(e => e.event.type === 'say' && /Send.*Mail/i.test(e.event.text)), 'spoken approval')
  assert(!rows(log).some(e => e.sent))
  await words('yes', false)
  assert(!rows(log).some(e => e.sent))
  await words('yes')
  await done(3)
  assert(rows(log).some(e => e.sent))
  let waiting = false
  replies.push('open TextEdit\nmore', async () => { waiting = true; await sleep(500); return 't stale\nsay Typed it.' })
  await words('In TextEdit type stale')
  await until(() => waiting, 'model request in flight')
  await app.evaluate(() => globalThis.__helmTest.computer.service.o.helper.call('test_input', { app: 'TextEdit', kind: 'key' }))
  await done(4)
  await sleep(550)
  assert(!rows(log).some(e => e.text === 'stale'))
  assert(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
    .filter(w => globalThis.__helmTest.computer.cursor.owns(w)).every(w => !w.webContents.isPainting())))
  console.log('PASS Send waits for final spoken approval, keyboard takeover')
  const owner = (await state()).chatId
  await app.evaluate(() => {
    const { chats } = globalThis.__helmTest
    const send = chats.send.bind(chats)
    globalThis.__requests = []
    const steer = chats.steer.bind(chats)
    globalThis.__steers = []
    chats.steer = (id, steerId, message) => {
      globalThis.__steers.push({ id, steerId, message })
      return steer(id, steerId, message)
    }
    chats.send = (id, message) => {
      globalThis.__requests.push({ id, message, brain: chats.requestOf(id)?.brain, model: chats.requestOf(id)?.model })
      return send(id, message)
    }
  })
  const requests = () => app.evaluate(() => globalThis.__requests)
  const said = async () => (await events()).filter(e => e.event.type === 'say').length
  const before = await said()
  replies.push('say Hi there!', 'say Hello again!')
  await words('Hi')
  await done(5)
  await words('Hi')
  await done(6)
  assert.equal(await said(), before + 2)
  assert.equal((await requests()).length, 0)
  assert.equal((await state()).chatId, owner)
  console.log('PASS repeated greetings, no chat fallback')
  replies.push('handoff\nsay Starting your report.', 'open Notes\nsay Bringing up Notes.', 'done', 'stop\nsay Stopping the report.')
  await words('Write a long report and take your time.')
  await until(async () => (await requests()).length === 1, 'explicit handoff')
  const [request] = await requests()
  assert.equal(request.id, owner)
  // The model picked in the chat, never the fast voice model.
  assert.equal(request.brain, 'claude')
  assert.equal(request.liveMode, undefined)
  const prior = rows(log).filter(e => e.do === 'open_app').length
  const observations = voiceRequests.length
  await words('Open Notes')
  await until(() => rows(log).filter(e => e.do === 'open_app').length > prior, 'launch beside writing job')
  assert.equal(rows(log).filter(e => e.do === 'open_app').at(-1).app, 'Notes')
  await until(() => voiceRequests.slice(observations).some(r => r.window && r.dispatched.includes('Opened Notes')), 'verified launch beside report')
  assert.equal((await engine()).filter(e => e.type === 'turn-done').length, 6)
  await words('cancel that')
  await done(7)
  assert.equal((await engine()).filter(e => e.type === 'turn-done').at(-1).reason, 'cancelled')
  console.log('PASS the picked model works in the background and stops on request')
  await page.locator('[data-live-mute]').first().click()
  await until(async () => (await state()).state === 'muted', 'mute')
  await words('Send in Mail')
  await page.locator('[data-live-mute]').first().click()
  await until(async () => (await state()).state !== 'muted', 'unmute')
  const mic = await page.evaluate(() => window.helm.dictation.start({ id: 'fake-voice', language: 'auto' }))
  assert(mic.ok)
  await until(async () => !(await state()).chatId, 'dictation takes the microphone')
  await button.click()
  await until(async () => (await state()).ready, 'Live retakes the microphone')
  assert.equal(await app.evaluate(() => globalThis.__helmTest.dictation.current), null)
  await page.locator('[data-live-end]').first().click()
  await until(async () => !(await state()).chatId, 'end')
  console.log('PASS mute, dictation exclusion in both directions and End')
  // An ordinary typed turn first. Switching Live back on must keep the
  // same chat and let its short history reach the fast model.
  const composer = page.locator('[data-composer] textarea').first()
  await composer.fill('Please remember the word marmalade.')
  await composer.press('Enter')
  await done(8, 16000)
  assert.equal((await requests()).at(-1).brain, 'claude')
  const rowsBefore = await page.locator('[data-chat-row]').count()
  await button.click()
  await until(async () => (await state()).ready, 'resume in typed chat')
  assert.equal((await state()).chatId, owner)
  assert.equal(await page.locator('[data-chat-row]').count(), rowsBefore)
  let context
  replies.push(input => {
    context = input.history
    return 'read TextEdit\nmore'
  }, 't readydone\nsay Typed it.', 'done')
  await words('In TextEdit type readydone')
  await done(9)
  assert.equal(context.at(-1).words, 'Please remember the word marmalade.')
  assert.equal((await requests()).at(-1).id, owner)
  assert.equal(await page.locator('[data-chat-row]').count(), rowsBefore)
  console.log('PASS typed history in the same chat after reconnecting')
  {
    // A typed password: no model, never aloud, and nowhere on the screen or the disk.
    const heard = calls.length
    const asked = (await requests()).length
    const spoken = async () => (await events()).filter(e => e.event.type === 'say').map(e => e.event.text)
    const before = (await spoken()).length
    await composer.fill('I just sent you my password, sign in with it.')
    await composer.press('Enter')
    await until(async () => (await spoken()).length > before, 'the one line about passwords')
    await composer.pressSequentially('zephyrine', { delay: 60 })
    await composer.press('Enter')
    await page.getByText('[Private input]', { exact: true }).first().waitFor()
    await composer.pressSequentially('Zephyr1ne!', { delay: 60 })
    await composer.press('Enter')
    await until(async () => await page.getByText('[Private input]', { exact: true }).count() === 2, 'second hidden line')
    await sleep(1500)
    const lines = (await spoken()).slice(before)
    assert.equal(lines.length, 1)
    assert.match(lines[0], /^I keep passwords out of the chat\./)
    assert.equal(calls.length, heard)
    assert.equal((await requests()).length, asked)
    assert(!/zephyr/i.test(await page.evaluate(() => document.body.innerText + JSON.stringify({ ...localStorage }))))
    const kept = path => readdirSync(path, { withFileTypes: true }).flatMap(f => f.isDirectory() ? kept(join(path, f.name))
      : f.isFile() && /zephyr/i.test(readFileSync(join(path, f.name), 'latin1')) ? [f.name] : [])
    assert.deepEqual(kept(profile), [])
    console.log('PASS a typed password reaches no model, no voice, no screen and no file')
  }
  await composer.fill('Draft a report and take your time.')
  await composer.press('Enter')
  await until(async () => app.evaluate(() => globalThis.__helmTest.liveVoice.conversation.modelTurn), 'running typed job')
  replies.push('open Google Chrome\nsay Opening Chrome.', 'done')
  await words('Could you bring my browser up?')
  await until(() => rows(log).filter(e => e.do === 'open_app').at(-1)?.app === 'Google Chrome', 'independent launch')
  assert.equal(await app.evaluate(() => globalThis.__steers.length), 0)
  assert.equal(await page.getByText(/Queued|Send now/).count(), 0)
  console.log('PASS Live acts alongside a running chat')
  await page.locator('[data-live-end]').first().click()
  await until(async () => !(await state()).chatId, 'end typed conversation')
  // Ending Live leaves an independent typed job running.
  await app.evaluate((_, id) => globalThis.__helmTest.chats.cancel(id), owner)
  // Its turn-done event is real activity on a reconnected call.
  await done(10)
  await button.click()
  await until(async () => (await state()).ready, 'reconnect for background work')
  const lines = async () => (await events()).filter(e => e.event.type === 'say').map(e => e.event.text)
  const finished = async () => (await engine()).filter(e => e.type === 'turn-done' && e.reason === 'complete').length
  let ended = await finished()
  replies.push('handoff\nsay Getting the list.')
  await words('Write out the harbour departures')
  await until(async () => (await lines()).includes(reportLine), 'spoken report', 30000)
  // The voice can speak before the window has noted the same event.
  await until(async () => await finished() === ended + 1, 'finished turn in the window')
  assert.equal(reportRequests.length, 1)
  assert.equal(reportRequests[0].request, 'Write out the harbour departures')
  assert.equal(reportRequests[0].outcome, 'finished')
  assert(reportRequests[0].result)
  console.log('PASS finished background work is reported once, by voice')
  const build = ['me@mac site % npm run build', 'building']
  const show = lines => writeFileSync(screen, JSON.stringify({ lines: { TextEdit: lines } }))
  show(build)
  const acted = rows(log).length
  // Talking over the report above would bring it back at the next pause.
  await until(async () => (await state()).state !== 'speaking', 'report heard to the end')
  replies.push('watch', 'watch TextEdit|current|the build\nsay I’ll tell you.')
  await words('Tell me when that is done')
  await until(async () => (await lines()).includes('I’ll tell you.'), 'watch confirmed')
  // The call has been quiet for longer than its limit, but someone is waiting.
  await app.evaluate(() => { globalThis.__helmTest.liveVoice.last = Date.now() - 200000 })
  await new Promise(r => setTimeout(r, 1500))
  assert((await state()).chatId)
  show([...build, 'built in 8.41s', 'me@mac site %'])
  await until(() => reportRequests.length === 2, 'watched window ends', 15000)
  assert.equal(reportRequests[1].running, 'the build in TextEdit')
  assert.equal(reportRequests[1].outcome, 'finished')
  assert.equal(reportRequests[1].shows, 'built in 8.41s')
  await until(async () => (await lines()).filter(line => line === reportLine).length === 2, 'spoken ending')
  await until(async () => (await state()).state !== 'speaking', 'ending heard to the end')
  assert.equal(rows(log).length, acted)
  console.log('PASS a watched window is reported once it is done, without touching it')
  ended = await finished()
  replies.push('handoff\nsay On it.')
  const sent = (await requests()).length
  await words('Write out the harbour arrivals')
  await until(async () => (await requests()).length > sent, 'second handoff')
  await page.locator('[data-live-end]').first().click()
  await until(async () => !(await state()).chatId, 'hang up during work')
  await until(async () => await finished() > ended, 'work finishes after hanging up', 30000)
  await button.click()
  await until(async () => (await state()).ready, 'reconnect for idle test')
  await new Promise(r => setTimeout(r, 1500))
  assert.equal(reportRequests.length, 2)
  assert.equal((await lines()).filter(line => line === reportLine).length, 2)
  console.log('PASS hanging up keeps the work running and silent')
  await app.evaluate(() => {
    const call = globalThis.__helmTest.liveVoice
    call.mute(true)
    call.last = Date.now() - 179000
  })
  await until(async () => !(await state()).chatId, 'three minute idle cutoff', 3000)
  assert.match((await state()).notice, /quiet/)
  console.log('PASS 180 seconds without speech or work ends even a muted call')
  assert.equal(replies.length + partials.length, 0)
}
try {
  await run()
} catch (error) {
  console.error(real ? 'Replay did not complete.' : String(error.stack).slice(0, 650))
  if (!real && page) console.log('Debug', await state().catch(() => null), calls.length, rows(log).slice(-5), (await engine().catch(() => []))?.slice(-4))
  process.exitCode = 1
} finally {
  authorized = false
  if (app) {
    await app.evaluate(async () => { await globalThis.__helmTest.liveVoice?.off() }).catch(() => {})
    if (real) {
      const saved = rows(log).find(e => e.saved)?.saved
      const file = saved && join(scratch, 'saved', saved)
      const document = file && existsSync(file) ? readFileSync(file, 'utf8') : null
      writeFileSync(report, JSON.stringify({ task, events: await events().catch(() => []), calls,
        timings: existsSync(join(profile, 'live-timing.log')) ? readFileSync(join(profile, 'live-timing.log'), 'utf8') : '',
        actions: rows(log), trace: rows(trace), document, engine: await engine().catch(() => []) }), { mode: 0o600 })
    }
    await app.close().catch(() => {})
  }
  server.closeAllConnections()
  server.close()
  rmSync(scratch, { recursive: true, force: true })
}
