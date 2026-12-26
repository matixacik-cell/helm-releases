/**
 * What computer use can do on the Mac, checked on a real Windows desktop: stops for the person's own hand, never types
 * over text, drags and draws, finds a setting, reads long lines whole, sees a display. Run by windows-computer-check.mjs.
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const WORDS = Array.from({ length: 900 }, (_, i) => `leaf${i}`).join(' ')
const PAGES = {
  '/beds': `<title>Flower beds</title><h1>Flower beds</h1>
<textarea id="t" aria-label="Plan" rows="6" cols="50" style="font:20px/30px monospace">Water the beans
Plant the tulips

Cut the hedge</textarea>
<p><input type="range" aria-label="Sunlight" min="0" max="100" value="0" style="width:400px;height:30px" oninput="o.textContent='Sunlight is '+this.value"></p><p id="o">Sunlight is 0</p>`,
  '/sheet': `<title>Drawing sheet</title><canvas id="c" width="500" height="360" style="border:1px solid #999;touch-action:none"></canvas><p id="o">Nothing drawn</p>
<script>const x=c.getContext('2d');x.lineWidth=3;let d=0,n=0,m=0;x.fillStyle='#fff';x.fillRect(0,0,500,360)
c.onpointerdown=e=>{d=1;n++;x.beginPath();x.moveTo(e.offsetX,e.offsetY)}
c.onpointermove=e=>{if(!d||!e.buttons)return;m++;x.lineTo(e.offsetX,e.offsetY);x.stroke()}
onpointerup=()=>{if(!d)return;d=0;o.textContent='Drawn: '+n+' strokes, '+(m>9?'many':m)+' points'}</script>`,
  '/long': `<title>Long read</title><h1>Long read</h1><p>${WORDS}</p>${'<p>A line of filling.</p>'.repeat(120)}<button>Compost corner</button><p>The end</p>`
}

export async function abilities({ check, must, until, helper, tree, act, well, idOf, picture, service, out, sleep, here, startThief, browser }) {
  const [, program, exe] = browser
  const server = createServer((q, a) => {
    a.setHeader('content-type', 'text/html; charset=utf-8')
    a.end(`<!doctype html><html lang="en">${PAGES[q.url.split('?')[0]] ?? ''}</html>`)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const site = `http://127.0.0.1:${server.address().port}`

  const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'windows-person.ps1')], { stdio: ['pipe', 'pipe', 'inherit'] })
  p.stdin.on('error', () => undefined)
  const waiting = []
  createInterface({ input: p.stdout }).on('line', (l) => l.startsWith('{') && waiting.shift()?.(JSON.parse(l)))
  const person = (what) => new Promise((done, fail) => {
    const late = setTimeout(() => fail(new Error(`the person's hand did not answer "${what}"`)), 20_000)
    waiting.push((v) => { clearTimeout(late); done(v) })
    p.stdin.write(`${what}\n`)
  })

  const kill = (name) => { try { execFileSync('taskkill.exe', ['/F', '/T', '/IM', `${name}.exe`], { stdio: 'ignore' }) } catch { /* it was not open */ } }
  const outline = (app, more = {}) => helper.call('outline', { app, ms: 3000, ...more }, 8000)
  /** Where a line or a thing is on screen, brought into view by its name. */
  const place = async (app, words) => {
    const o = await outline(app)
    const n = o.rows.findIndex((r) => r[1].includes(words) && r[0] !== 'textarea')
    must(n >= 0, `"${words}" is not in: ${JSON.stringify(o.rows.slice(0, 40))}`)
    const r = await helper.call('reveal', { app, stamp: o.stamp, n }, 8000)
    must(r.shown && r.frame, JSON.stringify(r))
    return r.frame
  }
  const said = (r) => r.failed?.error ?? 'no error'
  const run = (action) => service.run('chat-abilities', 'claude', action)
  const goTo = async (path, words) => {
    await helper.call('act', { app: program, actions: [{ do: 'key', keys: 'ctrl+l' }, { do: 'type', text: site + path }, { do: 'key', keys: 'enter' }] }, 60_000).then(well)
    const text = await until(async () => { const t = await tree(program); return t.includes(words) && t }, 10_000)
    must(text, `the page ${path} did not open:\n${(await tree(program)).slice(0, 1200)}`)
    return text
  }

  await check('Abilities: the person\'s hand, Notepad and a browser are ready', async () => {
    await person('where')
    kill('notepad'); kill(program)
    const file = join(mkdtempSync(join(tmpdir(), 'helm-note-')), 'garden.txt')
    writeFileSync(file, 'Water the beans\r\nPlant the tulips\r\n\r\nCut the hedge')
    spawn('notepad.exe', [file], { detached: true, stdio: 'ignore' }).unref()
    spawn(exe, [`--user-data-dir=${mkdtempSync(join(tmpdir(), 'helm-browser-'))}`, '--no-first-run', '--no-default-browser-check', '--do-not-de-elevate', '--window-position=20,20', '--window-size=960,700', `${site}/beds`], { detached: true, stdio: 'ignore' }).unref()
    must(await until(async () => /tulips/.test(await tree('notepad').catch(() => '')), 20_000), 'Notepad did not open the file')
    must(await until(async () => /Plan/.test(await tree(program).catch(() => '')), 60_000, 400), 'the browser did not open the page')
    const { capabilities } = await helper.call('ping')
    return `the helper names: ${Object.keys(capabilities).join(', ')}`
  })

  // What the browser itself says about its letters, for whoever has to look into a failure. No check.
  const letters = (name) => {
    try {
      writeFileSync(join(out, name), execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'windows-letters.ps1'), 'Plan'], { encoding: 'utf8', timeout: 30_000 }))
    } catch (e) { console.log(`      letters: ${String(e).slice(0, 300)}`) }
  }

  // ---------------------------------------------------------------- never over text that is there
  const contents = {
    notepad: async () => (await helper.call('tree', { app: 'notepad', whole: true })).text.match(/^\s*(e\d+) textarea.*$/m)[1],
    [program]: async () => idOf(await tree(program), /textarea "Plan"/)
  }
  const textOf = async (app) => ((await helper.call('resolve', { targets: [{ id: await contents[app]() }] })).targets[0].value ?? '').replace(/\r\n?/g, '\n').replace(/ +\n/g, '\n')
  for (const app of ['notepad', program]) {
    const name = app === 'notepad' ? 'Notepad' : browser[0]
    await check(`${name}: a click on a line with words, then typing: refused, the text stays`, async () => {
      well(await act(undefined, [{ do: 'focus_app', app }]))
      const before = await textOf(app)
      const o = await outline(app)
      const lines = []
      for (const [n, row] of o.rows.entries()) if (row[0] === 'line') lines.push([row[1], (await helper.call('reveal', { app, stamp: o.stamp, n }, 8000)).frame])
      writeFileSync(join(out, `lines-${app}.json`), JSON.stringify(lines))
      const [x, y, , h] = await place(app, 'Plant the tulips')
      const at = { x: x + 40, y: y + h / 2 }
      const { batch } = await helper.call('spots', { points: [[at.x, at.y]] })
      const line = await act(app, [{ do: 'click', ...at }, { do: 'type', text: 'XYZ' }], { batch })
      const after = await textOf(app)
      must(after === before, `the text changed from ${JSON.stringify(before)} to ${JSON.stringify(after)}`)
      must(/TEXT_ON_LINE/.test(said(line)), said(line))
      return said(line)
    })
    await check(`${name}: on the empty line it types, and with the old words named it replaces them`, async () => {
      const [x, y, , h] = await place(app, 'Plant the tulips')
      const next = (await place(app, 'Cut the hedge'))[1]
      well(await act(app, [{ do: 'click', x: x + 30, y: (y + next) / 2 + h / 2 }, { do: 'type', text: 'Feed the birds' }]))
      const [a, b, , c] = await place(app, 'Plant the tulips')
      well(await act(app, [{ do: 'click', x: a + 30, y: b + c / 2 }, { do: 'type', text: 'poppies', replaces: 'tulips' }]))
      await sleep(200)
      const now = await textOf(app)
      must(now === 'Water the beans\nPlant the poppies\nFeed the birds\nCut the hedge', JSON.stringify(now))
      await picture(`typing-${app}`, app)
    }) || app === 'notepad' || letters('letters.json')
    // Edge takes no quiet double click as one: there the helper uses the real pointer.
    await check(`${name}: a double click chooses a word, then typing and Backspace: refused, the text stays`, async () => {
      const before = await textOf(app)
      const [x, y, , h] = await place(app, 'Plant the')
      const at = { x: x + 40, y: y + h / 2 }
      const word = await act(app, [{ do: 'double_click', ...at }, { do: 'type', text: 'XYZ' }])
      // Clicks on one spot in a row count as a triple click and more.
      await sleep(700)
      const erase = await act(app, [{ do: 'double_click', ...at }, { do: 'key', keys: 'backspace' }])
      const after = await textOf(app)
      must(after === before, `the text changed from ${JSON.stringify(before)} to ${JSON.stringify(after)}; ${said(word)}; ${said(erase)}`)
      must(/TEXT_SELECTED/.test(said(word)) && /TEXT_SELECTED/.test(said(erase)), JSON.stringify([said(word), said(erase)]))
      return `${said(word)} | ${said(erase)}`
    })
  }

  // ---------------------------------------------------------------- the person's own hand
  const box = async (app) => { const w = (await helper.call('windows', { app })).windows[0]; return [w.x, w.y, w.w, w.h] }
  await check('Tinihero\'s own clicks and keys are not taken for the person\'s', async () => {
    const r = await run({ action: 'act', app: 'notepad', actions: [{ do: 'key', keys: 'ctrl+end' }, { do: 'type', text: `\n${'Sweep the path. '.repeat(20)}` }, { do: 'click', id: await contents.notepad(), real_mouse: true }, { do: 'key', keys: 'ctrl+end' }] })
    must(!r.isError && !/The user is using/.test(r.text), r.text)
  })
  for (const [what, command] of [['clicks', 'click'], ['scrolls', 'wheel']]) {
    await check(`The person ${what} in the app while Tinihero types: Tinihero stops at once`, async () => {
      const [x, y, w, h] = await box('notepad')
      const had = (await textOf('notepad')).length
      const letters = 'the quick brown fox jumps over the lazy dog '.repeat(200)
      const typing = run({ action: 'act', app: 'notepad', actions: [{ do: 'key', keys: 'ctrl+end' }, { do: 'type', text: letters }] })
      await sleep(900)
      await person(`${command} ${Math.round(x + w / 2)} ${Math.round(y + h / 2)}`)
      const r = await typing
      const text = await helper.call('tree', { app: 'notepad', whole: true })
      writeFileSync(join(out, `person-${command}.txt`), `${r.text}\n\n${text.text}`)
      await sleep(400)
      const one = await textOf('notepad')
      await sleep(400)
      must(r.isError && /The user is using/.test(r.text), r.text.slice(0, 600))
      must((await textOf('notepad')) === one, 'it went on typing')
      return `${had} letters before; "${r.text.split('\n').find((l) => /The user is using/.test(l))?.trim().slice(0, 120)}"`
    })
  }
  await check('The person holds a mouse button down: Tinihero waits and then does nothing', async () => {
    const [x, y] = await box('notepad')
    await person(`down ${Math.round(x + 200)} ${Math.round(y + 12)}`)
    const r = await act('notepad', [{ do: 'key', keys: 'ctrl+home' }])
    await person('up')
    must(/still typing or dragging/.test(said(r)), said(r))
    return said(r)
  })

  // ---------------------------------------------------------------- drag and draw
  await check('Drags a slider on a page', async () => {
    await goTo('/beds', 'Sunlight is 0')
    const [x, y, w, h] = await place(program, 'Sunlight')
    const r = well(await act(program, [{ do: 'drag', strokes: [[[x + 9, y + h / 2], [x + w * 0.75, y + h / 2]]], look: true }]))
    // A machine without a graphics card shows it a moment later.
    const at = async () => Number(/Sunlight is (\d+)/.exec(await tree(program))?.[1])
    await until(async () => (await at()) > 50, 5000)
    const now = await at()
    must(now > 50, `Sunlight is ${now}; ${JSON.stringify(r)}`)
    return `now ${now}; ${JSON.stringify(r.drag)}`
  })
  await check('Drags over a line in Notepad to select it', async () => {
    const [x, y, , h] = await place('notepad', 'Water the beans')
    well(await act('notepad', [{ do: 'drag', strokes: [[[x + 1, y + h / 2], [x + 400, y + h / 2]]] }, { do: 'key', keys: 'delete' }]))
    await sleep(200)
    const now = await textOf('notepad')
    must(now.startsWith('\nPlant the poppies'), JSON.stringify(now.slice(0, 80)))
  })
  await check('Opens a page and draws on its sheet in one step', async () => {
    const r = await run({ action: 'act', app: program, actions: [{ do: 'key', keys: 'ctrl+l' }, { do: 'type', text: `${site}/sheet` }, { do: 'key', keys: 'enter' }, { do: 'draw', strokes: ['M100 800 L500 200 L900 800 Z', { type: 'ellipse', cx: 500, cy: 600, rx: 120, ry: 120 }] }] })
    writeFileSync(join(out, 'draw.txt'), r.text)
    const shown = await until(async () => /Drawn: \d+ strokes, \w+ points/.exec(await tree(program))?.[0], 4000)
    await picture('drawing', program)
    must(!r.isError && /^Drawn: 2 strokes, many/.test(shown), `${shown}\n${r.text.slice(0, 900)}`)
    return shown
  })
  const canvas = async () => (await helper.call('resolve', { targets: [{ id: idOf(await tree(program), /^\s*e\d+ canvas \d+x\d+/) }] })).targets[0].frame
  await check('The person moves the mouse while Tinihero draws: the drag ends there', async () => {
    const [x, y] = await canvas()
    const path = [[[x + 30, y + 30], [x + 450, y + 300]], [[x + 30, y + 300], [x + 450, y + 30]]]
    const drawing = act(program, [{ do: 'drag', strokes: path, ms: 2500 }])
    await sleep(900)
    const hand = await person('move 700 600')
    const r = await drawing
    must(r.interrupted && /Paused because you used the mouse/.test(said(r)), JSON.stringify(r).slice(0, 600))
    await sleep(300)
    const now = await person('where')
    must(now.x === hand.x && now.y === hand.y, `the pointer was taken from the person: ${JSON.stringify([hand, now])}`)
    return `${JSON.stringify(r.drag)}`
  })
  await check('Another window lies over the end of a drag: nothing is dragged', async () => {
    const thief = await startThief()
    const [x, y] = await canvas()
    well(await act(undefined, [{ do: 'focus_app', app: program }]))
    const before = /Drawn: .*/.exec(await tree(program))?.[0]
    const had = await thief.ask(`cover ${[x + 300, y + 180, 260, 220].map(Math.round).join(' ')}`)
    const ends = await act(program, [{ do: 'drag', strokes: [[[x + 30, y + 30], [x + 420, y + 300]]] }])
    const starts = await act(program, [{ do: 'drag', strokes: [[[x + 420, y + 300], [x + 30, y + 30]]] }])
    await picture('drag-covered')
    const after = await thief.ask('state')
    thief.quit()
    must(said(ends) === 'Another window covers the drag.' && said(starts) === said(ends), JSON.stringify([said(ends), said(starts)]))
    must(after.clicks === had.clicks && /Drawn: .*/.exec(await tree(program))?.[0] === before, 'something was dragged')
  })

  // ---------------------------------------------------------------- long lines and things out of view
  await check('Reads a long paragraph whole', async () => {
    await goTo('/long', 'Long read')
    const raw = await helper.call('tree', { app: program, whole: true })
    must(raw.whole?.some((w) => w.text.includes('leaf400')), JSON.stringify(raw.whole)?.slice(0, 400) ?? 'no whole texts')
    const r = await run({ action: 'tree', app: program })
    writeFileSync(join(out, 'long.txt'), r.text)
    // A chat gets up to 1,000 letters of one text (whole-text.ts), not the 80 of the list.
    must(/leaf110\b/.test(r.text), r.text.slice(0, 900))
  })
  await check('Finds a button far down a page and brings it into view', async () => {
    const r = await run({ action: 'find', app: program, words: 'Compost corner' })
    writeFileSync(join(out, 'find-page.txt'), r.text)
    await picture('find-page', program)
    const o = await outline(program)
    must(!r.isError && o.rows.some((row) => row[1] === 'Compost corner' && row[3] === 1), r.text.slice(0, 900))
    return r.text.split('\n')[0]
  })
  await check('Finds a setting in another section of Windows Settings', async () => {
    well(await act(undefined, [{ do: 'open_app', app: 'Settings' }]))
    await sleep(1500)
    const r = await run({ action: 'find', app: 'systemsettings', words: 'Mouse pointer speed' })
    writeFileSync(join(out, 'find-settings.txt'), r.text)
    writeFileSync(join(out, 'settings-outline.json'), JSON.stringify(await outline('systemsettings'), null, 1))
    await picture('find-settings', 'systemsettings')
    must(!r.isError && /pointer speed/i.test((await outline('systemsettings')).rows.map((x) => x[1]).join('\n')), r.text.slice(0, 900))
    return r.text.split('\n').slice(0, 2).join(' ')
  })
  await check('Opens another section by its name in the side list, and only real sections are offered', async () => {
    const o = await outline('systemsettings')
    must(o.places?.length > 3, JSON.stringify(o.places))
    const to = o.places.findIndex((x) => /accessibility/i.test(x.label))
    must(to >= 0, JSON.stringify(o.places))
    const r = await helper.call('go', { app: 'systemsettings', stamp: o.stamp, place: to }, 8000)
    must(r.moved, JSON.stringify(r))
    const late = await helper.call('go', { app: 'systemsettings', stamp: o.stamp - 1, place: to }, 8000).then(() => 'no error', (e) => e.message)
    must(/read again/.test(late), late)
    return o.places.map((x) => x.label).join(', ')
  })

  // ---------------------------------------------------------------- displays and pictures
  await check('Sees a display by its number, and says when there is none', async () => {
    const { screens } = await helper.call('screens')
    const one = await helper.call('shot', { screen: true, display: 0, out: join(out, 'display-0.jpg') })
    must(one.width > 600, JSON.stringify(one))
    const none = await helper.call('shot', { screen: true, display: screens.length, out: join(out, 'none.jpg') }).then(() => 'no error', (e) => e.message)
    must(/There is no display/.test(none), none)
    return `${screens.length} display here; "${none}"`
  })
  await check('A picture of a window is exactly the window', async () => {
    const [x, y, w, h] = await box(program)
    const r = await picture('window-exact', program)
    must(JSON.stringify(r.frame) === JSON.stringify([x, y, w, h]) && Math.abs(r.width / r.height - w / h) < 0.01, JSON.stringify([r, [x, y, w, h]]))
  })
  kill(program); kill('notepad')
  p.stdin.end('quit\n')
  server.close()
}
