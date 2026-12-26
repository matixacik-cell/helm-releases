/**
 * A dot's own computer with a real Chromium (headless, a scratch profile) and a fake sign-in page:
 * the AI's browser commands, the refusal to type a password, the hand-off card, the user's taps and typing
 * through the screen socket (only while the user is in control), Done, and logins that survive a restart.
 *
 * Needs a Chromium: HELM_TEST_CHROMIUM, or Playwright's (`npx playwright-core install chromium`).
 * Without one these tests are skipped.
 */
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { parseCommand } from '../../main/browser/commands'
import { GuardAsks } from '../../main/dots/asks'
import { DotComputers } from './computers'
import { openScreen } from './screen'
import type { WsConn } from '../../main/phone/ws'

function findChromium(): string | null {
  if (process.env.HELM_TEST_CHROMIUM) return existsSync(process.env.HELM_TEST_CHROMIUM) ? process.env.HELM_TEST_CHROMIUM : null
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), 'Library', 'Caches', 'ms-playwright')
  try {
    for (const d of readdirSync(base).filter((n) => /^chromium-\d+$/.test(n)).sort().reverse()) {
      for (const p of [
        join(base, d, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        join(base, d, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        join(base, d, 'chrome-linux64', 'chrome'),
        join(base, d, 'chrome-linux', 'chrome')
      ])
        if (existsSync(p)) return p
    }
  } catch {
    // none
  }
  return null
}

const CHROMIUM = findChromium()

/** A fake mail site: /login (email + password at fixed places), /inbox once signed in (a 1-day cookie). */
const PAGE = (body: string): string => `<!doctype html><html><head><title>Fake Mail</title><style>body{margin:0;font:16px sans-serif}input,button{position:absolute;left:100px;width:300px;height:40px;font-size:16px}</style></head><body>${body}</body></html>`
function fakeMail(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const signedIn = /session=ok/.test(req.headers.cookie ?? '')
    if (req.method === 'POST' && req.url === '/login') {
      let body = ''
      req.on('data', (c: Buffer) => (body += c.toString()))
      req.on('end', () => {
        const form = new URLSearchParams(body)
        if (form.get('email') && form.get('password') === 'hunter2') {
          res.writeHead(303, { location: '/inbox', 'set-cookie': `session=ok; Max-Age=86400; Path=/; HttpOnly; SameSite=Lax` })
        } else res.writeHead(303, { location: '/login?wrong=1' })
        res.end()
      })
      return
    }
    if (req.url === '/inbox') {
      if (!signedIn) {
        res.writeHead(303, { location: '/login' })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(PAGE('<h1>Welcome to Fake Mail</h1><p>3 new messages</p>'))
      return
    }
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(
      PAGE(
        `<form method="post" action="/login"><input name="email" aria-label="Email" style="top:100px"><input name="password" type="password" aria-label="Password" style="top:160px"><button style="top:220px">Sign in</button></form>`
      )
    )
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` })))
}

class FakeConn extends EventEmitter {
  open = true
  backlog = 0
  texts: Record<string, unknown>[] = []
  pictures = 0
  send(t: string): boolean {
    this.texts.push(JSON.parse(t) as Record<string, unknown>)
    return true
  }
  sendBinary(b: Buffer): boolean {
    if (b[0] === 0xff && b[1] === 0xd8) this.pictures++
    return true
  }
}

const until = async (ok: () => boolean | Promise<boolean>, ms = 15_000): Promise<void> => {
  const t0 = Date.now()
  while (!(await ok())) {
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 50))
  }
}

describe.skipIf(!CHROMIUM)('a dot’s own computer (real Chromium, headless)', () => {
  let dir: string
  let site: { server: Server; url: string }
  let computers: DotComputers
  const events: EngineEvent[] = []
  let asks: GuardAsks
  const chat = 'dot_penny1'

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'helm-computer-'))
    site = await fakeMail()
    asks = new GuardAsks((e) => events.push(e))
    computers = new DotComputers({
      dataDir: dir,
      chromium: () => CHROMIUM,
      screens: false,
      users: false,
      dot: (id) => (id === 'penny1' ? { name: 'Penny', look: { color: 'amber', body: 'hexagon' } } : undefined),
      asks,
      log: () => undefined
    })
    computers.sync(['penny1'])
  }, 30_000)

  afterAll(async () => {
    computers?.stopAll()
    site?.server.close()
    await new Promise((r) => setTimeout(r, 500))
    rmSync(dir, { recursive: true, force: true })
  })

  it('shows Tinihero’s start page instead of a white box, and its box opens what the user types', async () => {
    const c = computers.get('penny1')
    await c.ensure()
    const text = async (): Promise<string> => String(await c.evaluateForTest('document.body ? document.body.innerText : ""'))
    await until(async () => /Nothing open yet/.test(await text()))
    expect(await text()).toMatch(/Penny/)
    // The AI still hears that nothing is open.
    await expect(computers.run(chat, parseCommand('snapshot', {}))).rejects.toThrow(/No page is open yet/)
    expect(c.info).toMatchObject({ url: 'about:blank', title: 'Penny' })
    // The start page's own box (the helmGo binding) opens an address.
    await c.evaluateForTest(`document.getElementById('q').value = ${JSON.stringify(`${site.url}/login`)}; document.getElementById('go').requestSubmit(); true`)
    await until(() => c.info.url === `${site.url}/login`)
  }, 60_000)

  it('opens pages for its AI and never types a password itself', async () => {
    const open = (await computers.run(chat, parseCommand('navigate', { url: `${site.url}/login` }))) as { url: string; title: string }
    expect(open.title).toBe('Fake Mail')
    const snap = (await computers.run(chat, parseCommand('snapshot', {}))) as { formatted: string }
    expect(snap.formatted).toMatch(/Password/)
    await computers.run(chat, parseCommand('type', { element: 'Email', text: 'me@example.com' }))
    await expect(computers.run(chat, parseCommand('type', { element: 'Password', text: 'hunter2' }))).rejects.toThrow(/never type those.*browser_needs_you/)
    // Another chat (not a dot) has no computer here.
    await expect(computers.run('chat_x', parseCommand('status', {}))).rejects.toThrow(/Only a dot/)
  }, 60_000)

  it('hands the computer over: a card, the user\'s typing only while in control, Done, and the dot carries on', async () => {
    const watcher = new FakeConn()
    const watch = openScreen(watcher as unknown as WsConn, computers, () => undefined)
    watch.message({ k: 'watch', dot: 'penny1' })
    await until(() => watcher.pictures > 0 && watcher.texts.some((t) => t.k === 'screen'))
    const shown = watcher.texts.find((t) => t.k === 'screen')!
    expect(shown).toMatchObject({ dot: 'penny1', control: false, url: `${site.url}/login` })

    // The AI hands over: the card goes up in its chat.
    const card = (await computers.extra(chat, 'needs_you', { what: 'Log in to Fake Mail' })) as { id: string }
    const ask = events.find((e) => e.type === 'approval-request')
    expect(ask).toMatchObject({ chatId: chat, requestId: card.id, takeover: true, heading: 'Penny needs you', title: 'Log in to Fake Mail', allowLabel: 'Done' })
    expect(await computers.extra(chat, 'needs_you_wait', { id: card.id, wait_ms: 50 })).toMatchObject({ state: 'waiting' })
    // While the user has it, the AI cannot use it.
    await expect(computers.run(chat, parseCommand('snapshot', {}))).rejects.toThrow(/using your computer/)

    // Watch never types: a viewer that did not come to take control is ignored.
    watch.message({ k: 'tap', x: 250, y: 180 })
    watch.message({ k: 'text', text: 'not-me' })

    // The user takes control: tap the password field, type, tap Sign in.
    const hands = new FakeConn()
    const control = openScreen(hands as unknown as WsConn, computers, () => undefined)
    control.message({ k: 'watch', dot: 'penny1', control: true })
    await until(() => hands.texts.some((t) => t.k === 'screen' && t.control === true && t.asks === 'Log in to Fake Mail'))
    control.message({ k: 'tap', x: 250, y: 180 })
    await new Promise((r) => setTimeout(r, 200))
    control.message({ k: 'text', text: 'hunter2' })
    await new Promise((r) => setTimeout(r, 200))
    control.message({ k: 'tap', x: 250, y: 240 })
    await until(() => computers.get('penny1').info.url.endsWith('/inbox'))

    // Done (the card answered allowed, from any screen): control ends, the AI hears it and carries on.
    const waited = computers.extra(chat, 'needs_you_wait', { id: card.id, wait_ms: 10_000 }) as Promise<{ state: string; say: string }>
    asks.respond(card.id, true)
    expect(await waited).toMatchObject({ state: 'done', say: expect.stringMatching(/Carry on from where you paused/) })
    expect(events.find((e) => e.type === 'approval-done')).toMatchObject({ requestId: card.id, allowed: true })
    await until(() => hands.texts.some((t) => t.k === 'control' && t.why === 'done'))
    const after = (await computers.run(chat, parseCommand('snapshot', {}))) as { text: string }
    expect(after.text).toMatch(/Welcome to Fake Mail/)
    // The watcher's taps and text went nowhere (the field it tapped was never typed into by it).
    expect(watcher.texts.some((t) => t.k === 'control')).toBe(false)
  }, 60_000)

  it('the address bar and tabs: only in control; a new tab shows the start page with Recent', async () => {
    const c = computers.get('penny1')
    // Watch only: the address bar does nothing.
    const watcher = new FakeConn()
    const watch = openScreen(watcher as unknown as WsConn, computers, () => undefined)
    watch.message({ k: 'watch', dot: 'penny1' })
    await until(() => watcher.texts.some((t) => t.k === 'screen'))
    const before = c.info.url
    watch.message({ k: 'go', to: `${site.url}/login?typed=1` })
    await new Promise((r) => setTimeout(r, 600))
    expect(c.info.url).toBe(before)
    // The user takes over: Enter in the address bar goes there.
    watch.message({ k: 'take' })
    try {
    watch.message({ k: 'go', to: `${site.url}/login?typed=1` })
    await until(() => c.info.url === `${site.url}/login?typed=1`)
    // A second tab: the strip comes with the screen info, the new tab shows the start page with Recent.
    await c.evaluateForTest(`void window.open('about:blank', '_blank'); true`)
    await until(() => c.info.tabs.length === 2)
    await until(() => watcher.texts.some((t) => t.k === 'screen' && Array.isArray(t.tabs) && (t.tabs as unknown[]).length === 2))
    await until(async () => /Recent/.test(String(await c.evaluateForTest('document.body ? document.body.innerText : ""'))))
    expect(String(await c.evaluateForTest('document.body.innerText'))).toMatch(/Fake Mail/)
    // Back to the first tab from the strip.
    const first = c.info.tabs[0]!
    watch.message({ k: 'tab', id: first.id })
    await until(() => c.info.tabs.find((t) => t.active)?.id === first.id)
    } finally {
      watch.message({ k: 'give' })
    }
  }, 60_000)

  it('keeps its logins when its computer restarts', async () => {
    const c = computers.get('penny1')
    c.stop()
    await until(() => !c.running)
    await new Promise((r) => setTimeout(r, 1500))
    const r = (await computers.run(chat, parseCommand('navigate', { url: `${site.url}/inbox` }))) as { url: string }
    expect(r.url).toBe(`${site.url}/inbox`)
    const snap = (await computers.run(chat, parseCommand('snapshot', {}))) as { text: string }
    expect(snap.text).toMatch(/Welcome to Fake Mail/)
  }, 60_000)

  it('Cancel: the AI is told to stop that step and ask', async () => {
    const card = (await computers.extra(chat, 'needs_you', { what: 'Confirm the payment' })) as { id: string }
    const waited = computers.extra(chat, 'needs_you_wait', { id: card.id, wait_ms: 10_000 }) as Promise<{ state: string; say: string }>
    asks.respond(card.id, false)
    expect(await waited).toMatchObject({ state: 'cancelled', say: expect.stringMatching(/Cancel.*ask them/) })
  }, 30_000)

  it('sleeps after five idle minutes with a thumbnail, while a full Watch holds it awake', async () => {
    const isolated = new DotComputers({
      dataDir: join(dir, 'idle'), chromium: () => CHROMIUM,
      screens: false, users: false,
      dot: () => ({ name: 'Idle test' }), asks, log: () => undefined
    })
    const thumbnail = new FakeConn()
    const viewer = new FakeConn()
    try {
      const computer = isolated.get('idle')
      await computer.ensure()
      openScreen(thumbnail as unknown as WsConn, isolated, () => undefined)
        .message({ k: 'watch', dot: 'idle', wake: false, maxWidth: 480, fps: 2 })
      await until(() => thumbnail.pictures > 0)
      computer.lastUsed = Date.now() - 299_000
      isolated['stopIdle']()
      expect(computer.running).toBe(true)
      openScreen(viewer as unknown as WsConn, isolated, () => undefined)
        .message({ k: 'watch', dot: 'idle' })
      await until(() => viewer.pictures > 0)
      computer.lastUsed = Date.now() - 301_000
      isolated['stopIdle']()
      expect(computer.running).toBe(true)
      viewer.emit('close')
      computer.lastUsed = Date.now() - 301_000
      isolated['stopIdle']()
      expect(computer.running).toBe(false)
    } finally {
      thumbnail.emit('close')
      viewer.emit('close')
      isolated.stopAll()
    }
  }, 30_000)
})
