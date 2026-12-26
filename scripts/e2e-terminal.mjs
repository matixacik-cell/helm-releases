#!/usr/bin/env node
/**
 * Hidden test of how the Terminal panel takes the mouse and the keyboard, with real input events (no `.focus()` from
 * the test: that would hide exactly the bugs this looks for). FakeEngine, a real shell, scratch everything, no AI usage.
 *
 *   npm run package && npm run e2e:terminal
 *   --dev (out/ instead of the packaged app)   --only=o,m,d,k,f,s,r,b,e,t,c,x,w   --exe=path/to/Helm   --keep
 *
 * Steps: o = opening gives it the keyboard; m = a click anywhere in the panel (grid, margins, empty tab bar) at two
 * window sizes; d = no window-drag strip lies over the panel; k = keyboard-only programs (Enter after a click reaches
 * the program; a click on a menu row does nothing, like every terminal) and a program that asks for the mouse gets
 * it; f = focus after a click in the chat, and typing goes where you clicked; s = drag selects, double-click selects
 * a word; r = right-click selects the word and keeps the keyboard; b = the scrollbar; e = the resize edge; t = tabs;
 * c = another chat; x = split view; w = click, wheel and drag inside programs, and the window loading again.
 * Selection only ever leaves through "Send selection to chat": every clipboard is stubbed first and ⌘C is never pressed.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'
import { mouseInPrograms } from './lib/terminal-programs.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const keep = argv.includes('--keep')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const only = arg('only')?.split(',') ?? null
const want = (s) => !only || only.includes(s)
const isWin = process.platform === 'win32'
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-terminal-'))

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_HOME: join(out, 'Helm'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_AUTOMATIONS_OS: 'off'
})
guardRun(env, { scratch: out, cwd: root })

const executablePath = dev ? undefined : (arg('exe') ?? (isWin ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const record = (step, name, pass, detail = '') => {
  results.push(pass)
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}

const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const pid = app.process().pid
const page = await app.firstWindow()
page.setDefaultTimeout(15_000)
page.on('pageerror', (e) => console.log('PAGE ERROR:', e.message))

/** With --shots=<dir>: a picture of the window as it is now. */
async function picture(name) {
  if (!arg('shots')) return
  mkdirSync(arg('shots'), { recursive: true })
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(arg('shots'), `${name}.png`), Buffer.from(b64, 'base64'))
}

// Before the first click: a selection must never reach the user's real clipboard, even from a hidden window.
await app.evaluate(({ clipboard }) => {
  clipboard.writeText = () => {}
  clipboard.write = () => {}
})
await page.evaluate(() => {
  navigator.clipboard.writeText = async () => {}
  navigator.clipboard.write = async () => {}
})

const composer = () => page.locator('textarea[aria-label="Message"]').first()
const panel = () => page.locator('[data-terminal-panel]')
const termFocused = () => page.evaluate(() => !!document.activeElement?.classList?.contains('xterm-helper-textarea'))
const rows = () => page.evaluate(() => [...document.querySelectorAll('[data-terminal-host] .xterm-rows > div')].map((d) => d.textContent ?? ''))
const shown = async (text) => (await rows()).some((l) => l.includes(text))
const until = async (fn, ms = 5000, what = 'it') => {
  const start = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}`)
    await sleep(40)
  }
}
/** A real click in the message box, so the terminal starts each probe without the keyboard. */
async function clickChat() {
  const b = await composer().boundingBox()
  await page.mouse.click(b.x + 40, b.y + 12)
  if ((await page.evaluate(() => document.activeElement?.tagName)) !== 'TEXTAREA') throw new Error('the message box did not take the click')
}
const line = async (s) => {
  await page.keyboard.type(s)
  await page.keyboard.press('Enter')
}
async function cells() {
  return page.evaluate(() => {
    const r = document.querySelector('[data-terminal-host] .xterm-rows').getBoundingClientRect()
    const row = document.querySelector('[data-terminal-host] .xterm-rows > div').getBoundingClientRect()
    const m = document.querySelector('[data-terminal-host] .xterm-char-measure-element')
    return { x: r.x, y: r.y, rowH: row.height, w: m.getBoundingClientRect().width / (m.textContent.length || 1) }
  })
}
const at = (c, col, row) => [c.x + c.w * col + c.w / 2, c.y + c.rowH * row + c.rowH / 2]
const selected = () => page.evaluate(() => document.querySelectorAll('[data-terminal-host] .xterm-selection > div').length > 0)
async function sendSelection() {
  await page.getByRole('button', { name: 'Send selection to chat' }).click({ timeout: 3000 })
  await sleep(150)
  const v = await composer().inputValue()
  await composer().fill('')
  return v
}
/** Where the panel's parts are right now. */
const layout = () =>
  page.evaluate(() => {
    const box = (e) => {
      const r = e.getBoundingClientRect()
      return { x: r.x, y: r.y, w: r.width, h: r.height }
    }
    const host = document.querySelector('[data-terminal-host]')
    return { panel: box(document.querySelector('[data-terminal-panel]')), host: box(host), xterm: box(host.querySelector('.xterm')), screen: box(host.querySelector('.xterm-screen')), header: box(document.querySelector('[data-terminal-panel] header')) }
  })

let failedHard = false
try {
  await composer().waitFor()
  await composer().fill('terminal test chat')
  await composer().press('Enter')
  await page.locator('[data-send-icon="send"]').first().waitFor({ timeout: 30_000 })
  await sleep(1500)
  const chatId = await page.locator('[data-chat-row]').first().getAttribute('data-chat-row')

  if (want('o')) {
    // A shell that takes a moment to start (a busy computer): the panel must stay open and wait for it.
    await app.evaluate(() => {
      const m = globalThis.__helmTest.terminal.manager
      const real = m.create.bind(m)
      m.create = (req) => {
        m.create = real
        return new Promise((done) => setTimeout(() => done(real(req)), 500))
      }
    })
    await page.keyboard.press(isWin ? 'Control+j' : 'Meta+j')
    await sleep(900)
    record('o', 'the panel stays open while a slow shell starts', (await page.locator('[data-terminal-panel="open"]').count()) === 1)
    await page.locator('[data-terminal-panel="open"]').waitFor()
    await page.locator('[data-terminal-host] .xterm').waitFor()
    await sleep(1400)
    record('o', 'opening the panel gives the terminal the keyboard', await termFocused())
    await line('echo opened-$((20+22))')
    await until(() => shown('opened-42'), 8000, 'the echo')
    record('o', 'and what you type reaches the shell', true)
  } else {
    await page.keyboard.press(isWin ? 'Control+j' : 'Meta+j')
    await page.locator('[data-terminal-host] .xterm').waitFor()
    await sleep(1400)
  }
  await line("PS1='$ '")
  await line('clear')
  await sleep(500)

  if (want('m')) {
    const failures = []
    const dead = []
    const sizes = [[1440, 900], [1100, 720]]
    for (const [w, h] of sizes) {
      await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s[0], s[1]), [w, h])
      await sleep(500)
      const { panel: p, host: hb, xterm: xb, header } = await layout()
      const points = []
      // The grid.
      for (let y = xb.y + 2; y < xb.y + xb.h; y += 15) for (let x = xb.x + 2; x < xb.x + xb.w - 16; x += 90) points.push([x, y, 'grid'])
      // The first and last rows, the left and right ends.
      for (let x = xb.x + 2; x < xb.x + xb.w - 16; x += 200) {
        points.push([x, xb.y + 1, 'top row'])
        points.push([x, xb.y + xb.h - 2, 'bottom row'])
      }
      // The margins around the grid.
      for (let y = hb.y + 8; y < hb.y + hb.h - 4; y += 40) {
        points.push([hb.x + 3, y, 'left margin'])
        points.push([hb.x + 10, y, 'left margin'])
        points.push([hb.x + hb.w - 3, y, 'right margin'])
      }
      for (let x = hb.x + 40; x < hb.x + hb.w - 20; x += 240) points.push([x, hb.y + hb.h - 2, 'bottom margin'])
      // The empty part of the tab bar (not a button).
      for (let x = header.x + 260; x < header.x + header.w - 160; x += 200) points.push([x, header.y + 17, 'empty tab bar'])
      for (const [x, y, where] of points) {
        const onButton = await page.evaluate(([px, py]) => !!document.elementFromPoint(px, py)?.closest('button, [role="tab"]'), [x, y])
        if (onButton) continue
        await clickChat()
        await page.mouse.click(x, y)
        if (!(await termFocused())) {
          dead.push(where)
          if (failures.length < 6) failures.push(`${where} at ${Math.round(x)},${Math.round(y)} (${w}x${h})`)
        }
      }
      const inPanel = points.filter(([x, y]) => x >= p.x && y >= p.y)
      record('m', `${w}x${h}: ${inPanel.length} real clicks across the panel, every one gives the terminal the keyboard`, dead.length === 0, failures.join('; '))
      await page.mouse.click(xb.x + 200, xb.y + 40)
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
    await sleep(400)
    const counts = dead.reduce((a, k) => ((a[k] = (a[k] ?? 0) + 1), a), {})
    if (Object.keys(counts).length) console.log('      dead clicks by area:', JSON.stringify(counts))
  }

  if (want('d')) {
    const drag = await page.evaluate(() => {
      const panel = document.querySelector('[data-terminal-panel]').getBoundingClientRect()
      const over = []
      let any = 0
      for (const e of document.querySelectorAll('*')) {
        if (getComputedStyle(e).getPropertyValue('-webkit-app-region') !== 'drag') continue
        any++
        const r = e.getBoundingClientRect()
        if (r.right > panel.left && r.left < panel.right && r.bottom > panel.top && r.top < panel.bottom) over.push(e.tagName)
      }
      return { any, over }
    })
    record('d', 'no window-drag strip lies over the terminal panel', drag.any > 0 && drag.over.length === 0, `${drag.any} drag strips in the page, ${drag.over.length} over the panel`)
    const { panel: p, screen: s } = await layout()
    const covered = await page.evaluate(
      ([x, y, w, h]) => {
        let bad = 0
        for (let px = x; px < x + w; px += 40) for (let py = y; py < y + h; py += 18) if (!document.elementFromPoint(px, py)?.closest('.xterm')) bad++
        return bad
      },
      [s.x, s.y, s.w, s.h]
    )
    record('d', 'nothing covers the grid (the top element at every sampled point is the terminal)', covered === 0 && p.h > 0, `${covered} covered points`)
  }

  // Windows' default shell is PowerShell: a quoted program needs its call sign.
  const call = isWin ? '& ' : ''
  if (want('k')) {
    const tui = join(root, 'scripts/lib/fake-tui.mjs')
    const logFile = join(out, 'trust.log')
    await clickChat()
    const hb = (await layout()).xterm
    await page.mouse.click(hb.x + 200, hb.y + 30)
    await line('clear')
    await sleep(250)
    await line(`${call}'${process.execPath}' '${tui}' trust '${logFile}'`)
    await until(() => shown('Enter to confirm'), 8000, 'the fake folder question')
    await sleep(150)
    const before = await rows()
    const yesRow = before.findIndex((l) => l.includes('Yes, I trust'))
    const c = await cells()
    await page.mouse.click(...at(c, 6, yesRow))
    await sleep(200)
    const after = await rows()
    record('k', 'a click on "Yes" does not pick it: the question is keyboard only (same in every terminal)', !existsSync(logFile) && after.some((l) => l.startsWith('> No, exit')))
    record('k', 'and that click left the keyboard on the terminal', await termFocused())
    await page.keyboard.press('ArrowDown')
    await sleep(120)
    await page.keyboard.press('Enter')
    await until(() => shown('CHOSE:Yes'), 4000, 'the program to take Enter')
    const bytes = readFileSync(logFile, 'utf8').trim().split('\n')
    record('k', 'Enter after the click reached the program and took the option arrow-keyed to', bytes.at(-1) === '0d', `bytes: ${bytes.join(' | ')}`)
    await sleep(200)

    const mouseLog = join(out, 'mouse.log')
    await line('clear')
    await sleep(250)
    await line(`${call}'${process.execPath}' '${tui}' mouse '${mouseLog}'`)
    await until(() => shown('MOUSE-READY'), 8000, 'the mouse program')
    const c2 = await cells()
    await page.mouse.click(...at(c2, 12, 4))
    await sleep(250)
    const seen = existsSync(mouseLog) ? readFileSync(mouseLog, 'utf8') : ''
    record('k', 'a program that asks for the mouse gets its clicks', /\\u001b\[<0;\d+;\d+M/.test(seen), seen.split('\n')[0].slice(0, 40) || `nothing arrived; the terminal ${(await page.locator('[data-terminal-host] .enable-mouse-events').count()) ? 'was' : 'was never'} asked for the mouse`)
    await page.keyboard.press('q')
    await sleep(200)
    await line('clear')
    await sleep(250)
  }

  if (want('f')) {
    const { xterm: xb } = await layout()
    await clickChat()
    await page.keyboard.type('stays-in-chat')
    const inBox = await composer().inputValue()
    record('f', 'after a click in the chat, typing goes to the message box', inBox.includes('stays-in-chat'))
    await composer().fill('')
    await page.mouse.click(xb.x + 300, xb.y + 40)
    await line('echo back-$((30+12))')
    await until(() => shown('back-42'), 6000, 'the echo after clicking back')
    record('f', 'a click back on the terminal and typing reaches the shell, not the chat', (await composer().inputValue()) === '')
    await line('clear')
    await sleep(250)
  }

  if (want('s')) {
    await line("echo 'alpha bravo charlie'")
    await until(async () => (await rows()).some((l) => l.trim() === 'alpha bravo charlie'), 6000, 'the text to select')
    await sleep(150)
    const all = await rows()
    const row = all.findIndex((l) => l.trim() === 'alpha bravo charlie')
    const c = await cells()
    await clickChat()
    const [x0, y0] = at(c, 0, row)
    await page.mouse.move(x0, y0)
    await page.mouse.down()
    for (let i = 1; i <= 5; i++) {
      const [x, y] = at(c, i, row)
      await page.mouse.move(x, y)
    }
    await page.mouse.up()
    await sleep(120)
    const hadSel = await selected()
    const dragged = await sendSelection()
    record('s', 'dragging selects text', hadSel && dragged.includes('alpha'), JSON.stringify(dragged.slice(4, 20)))
    // Fresh positions: filling the message box can move the panel at small window sizes.
    await page.mouse.click(...at(await cells(), 10, row), { clickCount: 2 })
    await sleep(150)
    const word = await sendSelection()
    record('s', 'double click selects one word', word.includes('bravo') && !word.includes('alpha'), JSON.stringify(word.slice(4, 16)))
  }

  if (want('r')) {
    const all = await rows()
    const row = all.findIndex((l) => l.trim() === 'alpha bravo charlie')
    const c = await cells()
    await clickChat()
    const [x, y] = at(c, 16, row < 0 ? 1 : row)
    await page.mouse.click(x, y)
    await page.mouse.click(x, y, { button: 'right' })
    await sleep(200)
    // Selecting the word is the Mac's habit (xterm's default there); a Windows terminal only keeps the keyboard.
    record('r', 'right click keeps the keyboard on the terminal and, on the Mac, selects the word', (await termFocused()) && (isWin || (await selected())))
  }

  if (want('b')) {
    await line(isWin ? 'clear; 1..300' : 'clear; seq 1 300')
    await sleep(800)
    const sb = await page.locator('[data-terminal-host] .scrollbar.vertical .slider').boundingBox()
    const before = (await rows())[0]
    await page.mouse.move(sb.x + 3, sb.y + sb.height / 2)
    await page.mouse.down()
    await page.mouse.move(sb.x + 3, sb.y + sb.height / 2 - 90, { steps: 8 })
    await page.mouse.up()
    await sleep(200)
    const after = (await rows())[0]
    record('b', 'dragging the scrollbar scrolls the terminal', after !== before, `${before} -> ${after}`)
    await page.mouse.click((await layout()).xterm.x + 300, (await layout()).xterm.y + 30)
    await line('clear')
    await sleep(250)
  }

  if (want('e')) {
    const before = (await layout()).panel.h
    const sep = await page.getByRole('separator', { name: 'Resize terminal' }).boundingBox()
    await page.mouse.move(sep.x + 300, sep.y + 3)
    await page.mouse.down()
    await page.mouse.move(sep.x + 300, sep.y - 100, { steps: 8 })
    await page.mouse.up()
    await sleep(300)
    const after = (await layout()).panel.h
    record('e', 'the top edge resizes the panel', after > before + 60, `${Math.round(before)} -> ${Math.round(after)}`)
    await line('echo resized-$((40+2))')
    await until(() => shown('resized-42'), 6000, 'the echo after the resize').catch(() => {})
    record('e', 'and the keyboard is still on the terminal after the drag', await shown('resized-42'))
  }

  if (want('t')) {
    await clickChat()
    const tab = await page.locator('[role="tab"]').first().boundingBox()
    await page.mouse.click(tab.x + tab.width / 2 - 6, tab.y + tab.height / 2)
    await sleep(120)
    record('t', 'a click on the tab already open gives its terminal the keyboard', await termFocused())
    await page.getByRole('button', { name: 'New terminal' }).click()
    await until(async () => (await page.locator('[role="tab"]').count()) === 2, 6000, 'a second tab')
    await sleep(900)
    record('t', 'a new tab gets the keyboard', await termFocused())
    await line('echo tab-two-$((1+1))')
    await until(() => shown('tab-two-2'), 6000, 'the echo in the new tab')
    await clickChat()
    await page.locator('[role="tab"]').first().click()
    await sleep(250)
    record('t', 'switching to another tab gives it the keyboard', await termFocused())
    record('t', 'the first tab shows its own text', !(await shown('tab-two-2')))
    await page.locator('[role="tab"]').last().click()
    await sleep(150)
    await page.getByRole('button', { name: 'Kill terminal' }).click()
    await until(async () => (await page.locator('[role="tab"]').count()) === 1, 6000, 'back to one tab')
    await sleep(300)
  }

  if (want('c')) {
    await composer().click()
    await composer().fill('second chat')
    await page.locator('[data-chat-row]').first().click()
    await sleep(350)
    await page.keyboard.press(isWin ? 'Control+n' : 'Meta+n')
    await sleep(500)
    await composer().fill('second chat')
    await composer().press('Enter')
    await page.locator('[data-send-icon="send"]').first().waitFor({ timeout: 30_000 })
    await sleep(800)
    const xb = (await layout()).xterm
    await page.mouse.click(xb.x + 300, xb.y + 40)
    record('c', 'in another chat, a click on the terminal still gives it the keyboard', await termFocused())
    await line('echo other-chat-$((2+2))')
    await until(() => shown('other-chat-4'), 6000, 'the echo after switching chats')
    record('c', 'and typing reaches the shell', (await composer().inputValue()) === '')
  }

  if (want('x')) {
    await clickChat()
    await page.keyboard.press(isWin ? 'Control+d' : 'Meta+d')
    await page.locator('[data-chat-area][data-pane-count="2"]').waitFor({ timeout: 8000 })
    await sleep(500)
    const { xterm: xb, host: hb } = await layout()
    await page.mouse.click(hb.x + 8, hb.y + 40)
    record('x', 'split view: a click in the panel margin gives the terminal the keyboard', await termFocused())
    await page.mouse.click(xb.x + 300, xb.y + 50)
    record('x', 'split view: a click on the grid gives it the keyboard', await termFocused())
    await line('echo split-$((6*7))')
    await until(() => shown('split-42'), 6000, 'the echo in split view')
    const area = await page.locator('[data-chat-area]').boundingBox()
    await page.mouse.click(area.x + area.width * 0.25, area.y + 120)
    await sleep(150)
    const onChat = await termFocused()
    await page.mouse.click(xb.x + 300, xb.y + 50)
    record('x', 'split view: clicking a pane and back to the terminal still works', !onChat && (await termFocused()))
  }
  if (want('w')) await mouseInPrograms({ page, root, out, line, rows, shown, until, cells, at, record, picture })
  void chatId
} catch (e) {
  failedHard = true
  const screen = await rows().catch(() => [`Tinihero is gone, exit code ${app.process().exitCode}`])
  record('!', 'the run did not finish', false, `${String(e.message ?? e).split('\n')[0]}; on screen: ${screen.filter((l) => l.trim()).join(' | ').slice(0, 600)}`)
  await picture('FAILED').catch(() => {})
} finally {
  await app.close().catch(() => {})
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    /* already gone */
  }
  if (!keep) rmSync(out, { recursive: true, force: true })
}

const passed = results.filter(Boolean).length
console.log(`\n${passed}/${results.length} passed`)
process.exit(failedHard || passed < results.length ? 1 : 0)
