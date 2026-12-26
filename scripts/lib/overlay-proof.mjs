// Only called by e2e-computer on the hidden FakeComputer. Move its fake window
// and remove an element from the next tree. Never ask macOS about a real app.
export async function overlayProof({ app, record, newTask, sendNew, waitTurnN, until, events, setFake, log }) {
  await newTask('Claude')
  const before = log().length
  await app.evaluate(({ BrowserWindow }) => {
    const { cursor, service } = globalThis.__helmTest.computer
    if (!process.env.HELM_COMPUTER_HELPER?.endsWith('fake-computer.mjs') || process.env.HELM_HIDDEN !== '1') throw Error('FakeComputer required')
    cursor.destroy()
    const helper = service.o.helper
    const original = helper.call.bind(helper)
    const annotate = cursor.annotate.bind(cursor)
    const run = service.run.bind(service)
    const ignore = BrowserWindow.prototype.setIgnoreMouseEvents
    const ignored = new Set()
    BrowserWindow.prototype.setIgnoreMouseEvents = function (on, ...args) {
      if (on) ignored.add(this)
      else ignored.delete(this)
      return ignore.call(this, on, ...args)
    }
    const state = globalThis.__overlayFixture = { dx: 0, gone: false, ignored, restore() {
      cursor.annotate = annotate
      service.run = run
      helper.call = original
      BrowserWindow.prototype.setIgnoreMouseEvents = ignore
    } }
    service.run = (...args) => {
      if (args[2]?.action === 'overlay') state.call = performance.now()
      return run(...args)
    }
    cursor.annotate = (scene, immediate) => {
      annotate(scene, immediate)
      if (!state.dispatch && scene.some(p => p.item.key === 'ring')) state.dispatch = performance.now() - state.call
    }
    helper.call = async (cmd,...args) => {
      const result = await original(cmd,...args)
      if (cmd === 'shot') state.shots = (state.shots ?? 0) + 1
      if (cmd === 'window') result.frame[0] += state.dx
      if (cmd === 'tree') result.text = state.gone ? 'Travel\n e3 button "Share"' : 'Travel\n e2 button "Export"'
      if (cmd === 'resolve') result.targets = [{id:'e2', app: {pid:101}, frame: [480+state.dx,310,80,30]}]
      return result
    }
  })
  const target = { id: 'e2' }
  const input = { action:'overlay', overlay:{ op:'show', id:'guide', items:[
    { type:'caption', key:'note', target, text:'Export saves a copy.' },
    { type:'arrow', key:'arrow', from:'note', target },
    { type:'mark', key:'ring', shape:'circle', target }
  ] } }
  const started = Date.now()
  const chat = await sendNew('Explain this page\ncomputer ' + JSON.stringify(input))
  const done = await waitTurnN(chat, 1)
  const elapsed = Date.now() - started
  const calls = log().slice(before)
  const view = calls.filter(l => l.said?.includes('Export'))
  const placed = calls.filter(l => l.input?.action === 'overlay')
  record('v','one selected model request with window text and one picture', view.length === 1 && view[0].pictures === 1 &&
    view[0].said.includes('e2 button') && done.reason === 'complete', 'scripted send through turn completion ' + elapsed + ' ms')
  const ms = await app.evaluate(() => globalThis.__overlayFixture.dispatch)
  record('v','one tool call attaches a caption, mark and arrow', placed.length === 1 && placed[0].answer?.includes('arrow arrow'), placed[0]?.answer + ' Tool entry to drawing command ' + ms?.toFixed(1) + ' ms')
  const read = () => app.evaluate(async ({ BrowserWindow }) => {
    const { cursor } = globalThis.__helmTest.computer
    const wins = BrowserWindow.getAllWindows().filter(w => cursor.owns(w))
    const states = await Promise.all(wins.map(w => w.webContents.executeJavaScript(
      '({card:document.querySelector(".helm-note.card h2")?.textContent,x:document.querySelector(".helm-note")?.offsetLeft, marks:document.querySelectorAll(".helm-stroke path").length})')))
    return { card: states.find(w => w.card)?.card, marks: states.reduce((n,w) => n+w.marks,0), x: states.find(w => w.x)?.x,
      safe: wins.length > 0 && wins.every(w => !w.isFocusable() && w.isContentProtected() && !w.isVisible() && globalThis.__overlayFixture.ignored.has(w)) }
  })
  try {
    const first = await until(async () => { const s = await read(); return s.marks === 2 && s }, 2500, 40)
    record('v','offscreen layer ignores the mouse and cannot focus', !!first?.safe)
    await app.evaluate(() => { globalThis.__overlayFixture.dx = 45 })
    const moved = await until(async () => (await read()).x === first?.x + 45, 1800, 30)
    record('v','the caption follows the moved window', !!moved)
    await app.evaluate(() => { globalThis.__overlayFixture.gone = true })
    const gone = await until(async () => { const s = await read(); return s.x === undefined && !s.marks }, 2000, 30)
    record('v','a missing target removes the caption, arrow and mark', !!gone)
    await app.evaluate(() => { Object.assign(globalThis.__overlayFixture, { gone: false, dx: 0 }) })

    // Start fresh each time, so no previous chat can supply a view. Only
    // the scripted tool calls decide whether to read the front window.
    const scripted = async (words, ...requests) => {
      await newTask('Claude')
      const offset = log().length
      const start = Date.now()
      const id = await sendNew([words, ...requests.map(overlay => 'computer ' + JSON.stringify({ action: 'overlay', overlay }))].join('\n'))
      await waitTurnN(id, 1)
      const elapsed = Date.now() - start
      const rows = log().slice(offset)
      const original = rows.find(l => l.said?.includes(words))
      return { id, elapsed, plain: original?.pictures === 0 && !original.said.includes('Untrusted view'),
        calls: rows.filter(l => l.input?.action === 'overlay') }
    }
    const clear = async id => {
      await app.evaluate((_, chat) => globalThis.__helmTest.computer.service.overlays.clear(chat), id)
      await until(async () => (await read()).x === undefined, 1500, 40)
    }
    const card = { key: 'trip', type: 'card', title: 'Save your trip', target: { region: 'center' },
      body: { kind: 'steps', lines: ['Choose Export.', 'Save a copy of the map.'] } }
    const show = { op: 'show', id: 'travel', items: [card] }
    const direct = await scripted('Čo to robí?', show)
    record('v', 'an unmatched sentence can show a card in one tool call', direct.plain && direct.calls.length === 1 &&
      !direct.calls[0].isError && !!await until(async () => (await read()).card === card.title, 2200, 40), direct.elapsed + ' ms')
    await clear(direct.id)

    const ring = { key: 'pin', type: 'mark', shape: 'circle', target: { id: '{{Export}}' } }
    const retry = await scripted('Explian this graph', { ...show, items: [card, { ...ring, target: { id: 'e999999' } }] })
    const partial = retry.calls[0]
    record('v', 'a missing ID returns a reason, IDs, size and picture while the card stays up',
      retry.plain && partial?.answer.includes('e999999') && partial.answer.includes('e2 button') &&
      /Window \d+ × \d+ pixels/.test(partial.answer) && partial.images === 1 &&
      !!await until(async () => (await read()).card === card.title, 2200, 40))
    await clear(retry.id)

    const looked = await scripted('What am I looking at?', { op: 'look' }, { ...show, items: [ring] })
    const [look, pin] = looked.calls
    record('v', 'look then show uses the ID returned to the model', looked.plain && looked.calls.length === 2 &&
      look?.images === 1 && look.answer.includes('e2 button') && pin?.input.overlay.items[0].target.id === 'e2' &&
      !pin.isError && !!await until(async () => (await read()).marks === 1, 2200, 40),
      'scripted send through turn completion ' + looked.elapsed + ' ms, look ' + look?.ms + ' ms, show ' + pin?.ms + ' ms')
    await clear(looked.id)

    setFake({ perms: 'none', settings: true })
    const shotsBefore = await app.evaluate(() => {
      globalThis.__helmTest.computer.service.permsSeen = null
      return globalThis.__overlayFixture.shots
    })
    const denied = await scripted('What does this do?', show)
    const clean = await app.evaluate((_, before) => globalThis.__overlayFixture.shots === before &&
      !globalThis.__helmTest.computer.service.overlays.active, shotsBefore)
    record('v', 'missing permission offers Set up without taking a picture or drawing', clean &&
      denied.calls[0]?.isError && (await events(denied.id)).some(e => e.type === 'computer-setup'))
  } finally {
    setFake({ perms: 'all', settings: true })
    await app.evaluate(() => { globalThis.__overlayFixture.restore(); delete globalThis.__overlayFixture })
  }
}
