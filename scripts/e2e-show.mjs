/** Hidden, free, FakeComputer and a scripted fast model: words asked for on screen really paint, in a call and from the
 * message box. One request = one card in the real overlay window, it stays up, nothing is handed over after it.
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-show.mjs [--shots=<dir>] */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { launchVoice, until, voiceEnv, voicePage } from './lib/hidden-live.mjs'
import { assertSafeRun } from './lib/safe-run.mjs'

const root = resolve(import.meta.dirname, '..')
const scratch = mkdtempSync(join(tmpdir(), 'helm-show-'))
const shots = process.argv.find(a => a.startsWith('--shots='))?.slice(8)
const token = randomUUID()
const sum = { style: 'list', title: '18% of 350,000', lines: ['10% of 350,000 = 35,000', '8% of 350,000 = 28,000', 'Together = 63,000'] }
const trip = { style: 'table', title: 'Train or bus', lines: ['|Time|Price', 'Train|2 h 25|€29', 'Bus|4 h 10|€15'] }
let asked = 0
const server = createServer(async (req, res) => {
  if (req.headers.authorization !== 'Bearer ' + token) return res.writeHead(403).end()
  if (req.method !== 'POST') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[]}')
  let body = ''
  for await (const chunk of req) body += chunk
  const { messages, response_format, max_tokens } = JSON.parse(body)
  let content = 'wait'
  if (max_tokens > 4) {
    if (response_format) {
      const input = JSON.parse(messages.at(-1).content)
      if (input.final) asked++, content = JSON.stringify({ show: sum, say: 'It’s up.' })
      else content = JSON.stringify({ wait: {}, say: '' })
    } else {
      asked++
      const goal = JSON.stringify(messages.at(-1))
      content = /Goal: Take the big one away/.test(goal) ? 'clear @big-ball\n' : /Goal: Make the small one/.test(goal) ? 'place @small-ball bottom-left big\n' : /sailing boat/.test(JSON.stringify(messages.at(-1))) ? 'fail CHAT\n' : 'show\n' + JSON.stringify(trip) + '\n'
    }
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end('data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
for (const path of ['home', 'profile', 'tmp']) mkdirSync(join(scratch, path))
writeFileSync(join(scratch, 'empty.env'), '')
writeFileSync(join(scratch, 'profile', 'settings.json'), JSON.stringify({
  general: { defaultAccess: 'full', defaultBrain: 'claude' }, computer: { enabled: true, live: true }
}))
const env = Object.assign(voiceEnv(scratch, process.env), {
  HELM_COMPUTER_HELPER: join(root, 'scripts/lib/fake-computer.mjs'), HELM_COMPUTER_FAKE_LIVE: '1',
  DEEPSEEK_GATE_TOKEN: token, DEEPSEEK_GATE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
  ELEVENLABS_API_KEY: randomUUID(), HELM_FAKE_VOICE: '1'
})
// The message box reaches the fast model only with real engines. The Claude program here is the scripted stand-in.
delete env.HELM_FAKE_ENGINE
assertSafeRun({ env, cwd: root })
let app, page
try {
  app = await launchVoice(env)
  page = await voicePage(app, true)
  await page.evaluate(() => {
    window.__events = []
    window.helm.chat.onEvent(e => window.__events.push(e))
  })
  await app.evaluate(() => {
    const { chats, computer } = globalThis.__helmTest
    const send = chats.send.bind(chats)
    const annotate = computer.cursor.annotate.bind(computer.cursor)
    globalThis.__sent = []
    globalThis.__cards = new Set()
    chats.send = async (id, message) => {
      const result = await send(id, message)
      globalThis.__sent.push(message.text)
      return result
    }
    computer.cursor.annotate = (scene, immediate) => {
      for (const p of scene) globalThis.__cards.add(p.group + '/' + p.item.key)
      annotate(scene, immediate)
    }
  })
  // What the overlay window itself holds, on the first display.
  const cards = () => app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => globalThis.__helmTest.computer.cursor.owns(w))
    return win ? win.webContents.executeJavaScript('[...document.querySelectorAll(".helm-note")].map(n => n.innerText + (n.querySelector("table") ? "table" : ""))') : []
  })
  const ends = () => page.evaluate(() => window.__events.filter(e => e.type === 'turn-done').length)
  const check = async (name, title, parts, total) => {
    await until(async () => (await cards()).some(c => c.includes(title)), name + ' card', 8000)
    await until(async () => await ends() >= total, name + ' turn end', 8000)
    if (shots) {
      await sleep(400)
      mkdirSync(shots, { recursive: true })
      writeFileSync(join(shots, 'painted-' + name + '.png'), Buffer.from(await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows().find(w => globalThis.__helmTest.computer.cursor.owns(w)).webContents.capturePage()).toPNG().toString('base64')), 'base64'))
    }
    await sleep(5000)
    const up = (await cards()).filter(c => c.includes(title))
    assert.equal(up.length, 1, name + ': exactly one card, still up after five seconds')
    for (const part of parts) assert(up[0].includes(part), name + ' shows ' + part)
    assert.equal(asked, total, name + ': one request to the fast model')
    assert.equal(await app.evaluate(() => globalThis.__sent.length), 0, name + ': nothing handed over')
    assert.equal(await app.evaluate(() => globalThis.__cards.size), total, name + ': no second card')
    assert.equal(await ends(), total)
    console.log('PASS', name, 'paints one card, it stays up, one request, no hand-over')
  }
  const button = page.locator('[data-live-switch]').first()
  await button.click()
  await until(() => app.evaluate(() => globalThis.__helmTest.liveVoice?.status?.ready), 'call', 17000)
  await app.evaluate((_, text) => globalThis.__helmTest.liveVoice.inject({ type: 'words', role: 'user', final: true, text }),
    'Show me on screen what 18 percent of 350,000 is.')
  await check('call', sum.title, ['35,000', '28,000', '63,000'], 1)
  await page.locator('[data-live-end]').first().click()
  await until(async () => !(await app.evaluate(() => globalThis.__helmTest.liveVoice.status.chatId)), 'end')
  const composer = page.locator('[data-composer] textarea').first()
  await composer.fill('Put the train and the bus side by side on my screen.')
  await composer.press('Enter')
  await check('typed', trip.title, ['Train', '€29', 'Bus', '€15', 'table'], 2)
  // A drawing is the chat's model's. It gets the same message once, with the window to draw on.
  await composer.fill('Draw me a sailing boat on the screen.')
  await composer.press('Enter')
  await until(async () => await ends() >= 3, 'drawing handed over', 12000)
  const sent = await app.evaluate(() => globalThis.__sent)
  assert.equal(sent.length, 1)
  assert(sent[0].includes('sailing boat') && sent[0].includes('action "overlay"'), 'the chat\'s model can draw')
  assert.equal((await cards()).filter(c => c.includes(trip.title)).length, 1)
  console.log('PASS a drawing goes to the model picked in the chat, once, ready to draw')
  // One of two drawings is changed, then one is removed. The other stays exactly where it was.
  const rings = () => app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => globalThis.__helmTest.computer.cursor.owns(w))
    return win.webContents.executeJavaScript('[...document.querySelectorAll(".helm-stroke path")].map(n => { const b = n.getBBox(); return [b.x, b.y, b.width, b.height].map(Math.round) })')
  })
  const photo = async name => shots && (await sleep(400), writeFileSync(join(shots, 'marks-' + name + '.png'), Buffer.from(await app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows().find(w => globalThis.__helmTest.computer.cursor.owns(w)).webContents.capturePage()).toPNG().toString('base64')), 'base64')))
  await app.evaluate(async () => {
    const { service } = globalThis.__helmTest.computer
    const chat = service.overlays.sheets.keys().next().value ?? service.overlays.marks.keys().next().value
    globalThis.__chat = chat
    service.overlays.clear(chat)
    for (const [id, x, y, d] of [['small-ball', 74, 4, 18], ['big-ball', 34, 20, 60]]) {
      const r = await service.run(chat, 'claude', { action: 'overlay', overlay: { op: 'show', id, items: [0, 1, 2].map(n =>
        ({ key: 'k' + n, type: 'mark', shape: 'circle', target: { percent: [x + d * n / 8, y + d * n / 8, d * (1 - n / 4), d * (1 - n / 4)] } })) } })
      if (r.isError) throw Error(r.text)
    }
    service.overlays.end(chat)
  })
  await until(async () => (await rings()).length === 6, 'two drawings', 4000)
  const before = await rings()
  await photo('two')
  const answers = () => page.evaluate(() => window.__events.filter(e => e.type === 'message-done').map(e => e.text))
  await composer.fill('Make the small one big and put it bottom left.')
  await composer.press('Enter')
  await until(async () => (await answers()).some(t => t.includes('is now bottom left, big')), 'moved', 6000)
  await until(async () => (await rings()).length === 6, 'still two drawings', 2000)
  await photo('moved')
  const moved = await rings()
  assert.deepEqual(moved.filter(r => before.some(b => String(b) === String(r))).length, 3, 'the other drawing did not move')
  await composer.fill('Take the big one away and keep the other.')
  await composer.press('Enter')
  await until(async () => (await answers()).some(t => /^Removed the drawing "big ball".*small ball.*stays up/.test(t)), 'removed', 6000)
  await until(async () => (await rings()).length === 3, 'one drawing left', 2000)
  await photo('one')
  // A card of the fast model goes to the middle of the display and grows there.
  const card = () => app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(w => globalThis.__helmTest.computer.cursor.owns(w))
    return win.webContents.executeJavaScript('(() => { const n = document.querySelector(".helm-note.note"); if (!n) return; const b = n.getBoundingClientRect(); return [b.x + b.width / 2 - innerWidth / 2, b.y + b.height / 2 - innerHeight / 2, b.width] })()')
  })
  const mark = value => app.evaluate((_, value) => globalThis.__helmTest.computer.service.screenMark(globalThis.__chat, value, () => true), value)
  await mark({ title: '', name: 'milk', items: [{ type: 'caption', key: '0', text: 'Buy milk', style: 'note', target: { region: 'top-right' } }] })
  await until(card, 'note', 2000)
  const small = await card()
  await mark({ title: '', name: 'milk', items: [], place: { region: 'center', size: 'big' } })
  await until(async () => { const c = await card(); return c && Math.abs(c[0]) < 2 && Math.abs(c[1]) < 2 && c[2] > small[2] * 1.5 }, 'card in the middle, bigger', 2000)
  console.log('PASS one of two drawings is moved, then the other removed, and the answer says what is still up')
} catch (error) {
  console.error(String(error.stack).slice(0, 900))
  process.exitCode = 1
} finally {
  await app?.close().catch(() => {})
  server.closeAllConnections()
  server.close()
  rmSync(scratch, { recursive: true, force: true })
}
