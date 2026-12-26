/**
 * What programs running INSIDE Helm's Terminal get from the mouse, and what is left of them when their shell ends.
 * Used by `scripts/e2e-terminal.mjs` (step w) and `scripts/e2e-pty.mjs`; real mouse events, real programs, no AI.
 *
 * On Windows the mouse depends on the terminal layer between Helm and the program: the one built into Windows keeps a
 * program's request for the mouse to itself, the one Helm ships (node-pty's conpty.dll + OpenConsole.exe) passes it on.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const isWin = process.platform === 'win32'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '')
const q = (s) => `'${s}'`

/** Step w of e2e-terminal: click, wheel and drag in three kinds of programs, then the mouse is the terminal's again. */
export async function mouseInPrograms({ page, root, out, line, rows, shown, until, cells, at, record, picture }) {
  // Windows' default shell is PowerShell: a quoted program needs its call sign.
  const call = isWin ? '& ' : ''
  const asked = () => page.locator('[data-terminal-host] .enable-mouse-events').count()
  const tryStep = async (name, fn) => {
    try {
      const [ok, detail] = await fn()
      record('w', name, ok, detail)
    } catch (e) {
      record('w', name, false, `${String(e.message ?? e).split('\n')[0]}; on screen: ${(await rows()).filter((l) => l.trim()).join(' | ').slice(0, 300)}`)
    }
  }
  /** Click at 13,5; wheel up and down there; press at 13,5, drag to 19,7 and let go. Counted from 1, as programs do. */
  const useMouse = async () => {
    const c = await cells()
    await page.mouse.click(...at(c, 12, 4))
    await sleep(200)
    await page.mouse.wheel(0, -120)
    await sleep(200)
    await page.mouse.wheel(0, 120)
    await sleep(200)
    await page.mouse.down()
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(...at(c, 12 + i, 4 + Math.round(i / 3)))
      await sleep(30)
    }
    await page.mouse.up()
    await sleep(400)
  }

  await tryStep('a program that asks for the mouse gets clicks, the wheel and a drag, each at the right place', async () => {
    const log = join(out, 'mouse-drag.log')
    await line('clear')
    await sleep(250)
    await line(`${call}${q(process.execPath)} ${q(join(root, 'scripts/lib/fake-tui.mjs'))} mouse ${q(log)} drag`)
    await until(() => shown('MOUSE-READY'), 8000, 'the mouse program')
    await sleep(200)
    await useMouse()
    const got = read(log)
    await page.keyboard.press('q')
    await sleep(400)
    const has = (s) => got.includes(`\\u001b[<${s}`)
    const missing = Object.entries({ press: '0;13;5M', release: '0;13;5m', 'wheel up': '64;13;5M', 'wheel down': '65;13;5M', drag: '32;19;7M', drop: '0;19;7m' }).filter(([, s]) => !has(s)).map(([k]) => k)
    return [missing.length === 0, missing.length ? `missing: ${missing.join(', ')}; arrived: ${got.replace(/\s+/g, ' ').slice(0, 200) || 'nothing'}` : `${got.trim().split('\n').length} messages`]
  })
  await tryStep('when it ends, the mouse selects text again', async () => {
    const still = await asked()
    return [still === 0, still ? 'the terminal still gives the mouse away' : '']
  })

  if (isWin) {
    // Older Windows programs (Far Manager and its kind) read mouse events from the console instead of asking in the text.
    await tryStep('a program made the old Windows way gets clicks, the wheel and a drag', async () => {
      const log = join(out, 'mouse-native.log')
      await line('clear')
      await sleep(250)
      await line(`powershell -NoProfile -ExecutionPolicy Bypass -File ${q(join(root, 'scripts/lib/win-console-mouse.ps1'))} ${q(log)}`)
      await until(() => shown('NATIVE-READY'), 30_000, 'the Windows mouse program')
      await sleep(300)
      await useMouse()
      const got = read(log)
      await page.keyboard.press('q')
      await sleep(800)
      // x y buttons flags, counted from 0: flags 1 = moved, 4 = wheel (its direction is the sign of buttons).
      const seen = got.split(/\r?\n/).map((l) => l.trim().split(' ').map(Number))
      const some = (f) => seen.some((e) => e.length === 4 && f(...e))
      const missing = Object.entries({
        click: some((x, y, b, f) => x === 12 && y === 4 && b === 1 && f === 0),
        'wheel up': some((x, y, b, f) => f === 4 && b > 0),
        'wheel down': some((x, y, b, f) => f === 4 && b < 0),
        drag: some((x, y, b, f) => x === 18 && y === 6 && b === 1 && f === 1)
      }).filter(([, ok]) => !ok).map(([k]) => k)
      return [missing.length === 0 && (await asked()) === 0, missing.length ? `missing: ${missing.join(', ')}; arrived: ${got.replace(/\s+/g, ' ').slice(0, 200) || 'nothing'}` : `${seen.length} events`]
    })
  }

  // A real editor: vim (with Git on Windows). The click decides which letter "x" deletes.
  const vim = isWin ? 'C:\\Program Files\\Git\\usr\\bin\\vim.exe' : '/usr/bin/vim'
  if (existsSync(vim)) {
    await tryStep('in the vim editor a click moves the cursor there', async () => {
      const file = join(out, 'click.txt')
      writeFileSync(file, 'first line\nsecond line\nabcdefghij\nlast line\n')
      await line('clear')
      await sleep(250)
      await line(`${call}${q(vim)} -u NONE -i NONE -N -n --cmd ${q('set mouse=a ttymouse=sgr')} ${q(file)}`)
      await until(() => shown('abcdefghij'), 10_000, 'vim')
      await sleep(500)
      const row = (await rows()).findIndex((l) => l.includes('abcdefghij'))
      await page.mouse.click(...at(await cells(), 4, row))
      await sleep(400)
      await picture('vim-after-a-click')
      await page.keyboard.press('x')
      await sleep(200)
      await line(':wq')
      await until(() => read(file).split(/\r?\n/)[2] !== 'abcdefghij' || read(file).split(/\r?\n/)[0] !== 'first line', 5000, 'vim to save').catch(() => {})
      await sleep(300)
      const now = read(file).split(/\r?\n/)
      return [now[2] === 'abcdfghij', `the clicked line is now "${now[2]}", the first "${now[0]}"`]
    })
  }

  // The window loads again (a new theme does that): what the terminal printed is drawn again, its old questions are not answered again.
  if (isWin) await tryStep('after the window loads again the shell is there, with nothing typed into it', async () => {
    await line('clear')
    await sleep(400)
    await page.reload()
    await page.locator('textarea[aria-label="Message"]').first().waitFor()
    await sleep(800)
    if (!(await page.locator('[data-terminal-panel="open"]').count())) await page.keyboard.press(isWin ? 'Control+j' : 'Meta+j')
    await page.locator('[data-terminal-host] .xterm').waitFor()
    await sleep(1200)
    const text = (await rows()).join('\n')
    await page.locator('[data-terminal-host] .xterm').click()
    await line('echo again-$((40+2))')
    await until(() => shown('again-42'), 8000, 'the echo after the window loaded again')
    return [!/\d+;\d+c|\[\?|\[I|\[O/.test(text), text.trim().slice(-120)]
  })
}

/** Every process as { pid, exe, command }. */
export function processes() {
  if (!isWin) return []
  const r = spawnSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)`t$($_.ExecutablePath)`t$($_.CommandLine)" }'], { encoding: 'utf8', timeout: 60_000, windowsHide: true })
  return r.stdout.split(/\r?\n/).filter(Boolean).map((l) => {
    const [pid, exe, command] = l.split('\t')
    return { pid: Number(pid), exe: exe ?? '', command: command ?? '' }
  })
}

/** A program that never ends by itself; `stubborn` also ignores being told that its terminal closed. Writes its pid. */
export function writeSleeper(dir) {
  const file = join(dir, 'sleeper.cjs')
  writeFileSync(file, "if (process.argv[3]) process.on('SIGHUP', () => {})\nsetInterval(() => {}, 1000)\nrequire('fs').writeFileSync(process.argv[2], String(process.pid))\n")
  return file
}

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const goneAfter = async (pids, ms) => {
  const t0 = Date.now()
  while (pids.some(alive) && Date.now() - t0 < ms) await sleep(100)
  return pids.some(alive) ? null : Date.now() - t0
}
const waitFor = async (fn, ms, what) => {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`)
    await sleep(100)
  }
}

/** e2e-pty: how shells and the programs in them end. Returns the check to make after Helm has quit. */
export async function shellEnds({ app, page, step, work, exe }) {
  const sleeper = writeSleeper(work)
  const call = isWin ? '& ' : ''
  const create = () => page.evaluate((cwd) => window.helm.terminal.create({ cwd, cols: 80, rows: 24 }), work)
  const write = (id, s) => page.evaluate(([i, d]) => window.helm.terminal.write(i, d), [id, s])
  const output = (id) => page.evaluate((i) => window.__td[i] ?? '', id)
  const sleeping = async (id, name, stubborn) => {
    const file = join(work, `${name}.pid`)
    await write(id, `${call}${q(process.execPath)} ${q(sleeper)} ${q(file)}${stubborn ? ' stubborn' : ''}\r`)
    return Number(await waitFor(() => read(file), 25_000, `the program ${name} to start`))
  }
  /** The app's own files, wherever this copy of Helm lies. */
  const ownLayer = () => processes().filter((p) => /OpenConsole\.exe$/i.test(p.exe) && p.exe.toLowerCase().startsWith(exe.replace(/[^\\/]+$/, '').toLowerCase()))
  /** node-pty reads each shell on a thread of its own: how many of those made from here on still run. */
  if (isWin) {
    await app.evaluate(() => {
      const m = globalThis.__helmTest.terminal.manager
      const real = m.load()
      globalThis.__readers = []
      m.pty = {
        spawn: (...a) => {
          const p = real.spawn(...a)
          globalThis.__readers.push(p._agent._conoutSocketWorker._worker)
          return p
        }
      }
    })
  }
  const threads = () => app.evaluate(() => globalThis.__readers.filter((w) => w.threadId !== -1).length)

  await step('A shell that ends by itself (exit) closes its tab', async () => {
    const t = await create()
    await waitFor(() => output(t.id), 15_000, 'the first output')
    await sleep(1500)
    const t0 = Date.now()
    await write(t.id, 'exit\r')
    await waitFor(() => page.evaluate((i) => i in window.__tx, t.id), 20_000, 'Tinihero to hear that the shell ended')
    return `${Date.now() - t0} ms`
  })
  await step(`Kill also ends the program running in the shell${isWin ? ', which runs on the terminal layer Tinihero brings' : ''}`, async () => {
    const t = await create()
    const pid = await sleeping(t.id, 'plain')
    const layer = isWin ? ownLayer().length : 0
    if (isWin && !layer) throw new Error("the shell does not run on the terminal layer in Tinihero's own folder")
    await page.evaluate((id) => window.helm.terminal.kill(id), t.id)
    const ms = await goneAfter([pid, t.pid], 8000)
    if (ms === null) throw new Error(`still running: ${[pid, t.pid].filter(alive).join(', ')}`)
    return `${ms} ms${isWin ? `; it ran on ${layer} OpenConsole.exe from this Tinihero's folder` : ''}`
  })
  if (isWin) {
    await step('Kill also ends a program that ignores its terminal closing', async () => {
      const t = await create()
      const pid = await sleeping(t.id, 'ignores', true)
      await page.evaluate((id) => window.helm.terminal.kill(id), t.id)
      const ms = await goneAfter([pid, t.pid], 15_000)
      if (ms === null) throw new Error(`still running: ${[pid, t.pid].filter(alive).join(', ')}`)
      return `${ms} ms`
    })
    await step('Closed terminals leave nothing behind in Tinihero', async () => {
      const shells = await page.evaluate(() => window.helm.terminal.list().then((l) => l.length))
      const t0 = Date.now()
      for (;;) {
        const [left, layers] = [await threads(), ownLayer().length]
        const detail = `${shells} open, ${left} reader threads of closed ones, ${layers} OpenConsole.exe after ${Date.now() - t0} ms`
        if (!left && layers <= shells) return detail
        if (Date.now() - t0 > 15_000) throw new Error(detail)
        await sleep(500)
      }
    })
  }
  const last = await create()
  const pids = [last.pid]
  await step('A program that ignores its terminal closing runs while Tinihero quits', async () => {
    pids.push(await sleeping(last.id, 'quit', isWin))
    return pids.join(', ')
  })
  return async () => {
    const t0 = Date.now()
    const ms = await goneAfter(pids, 15_000)
    // Its files must be free again: an update replaces them right after Helm has quit.
    let layers = ownLayer()
    while (layers.length && Date.now() - t0 < 20_000) {
      await sleep(300)
      layers = ownLayer()
    }
    const detail = `${ms === null ? 'still running' : `programs gone ${ms} ms after Tinihero`}${layers.length ? `; terminal layer left: ${layers.map((p) => p.pid).join(', ')}` : isWin ? `, the terminal layer within ${Date.now() - t0} ms` : ''}`
    return { pass: ms !== null && !layers.length, detail }
  }
}
