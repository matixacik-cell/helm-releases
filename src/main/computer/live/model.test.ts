import { gateReply, nativeReply } from './model-fixture'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { GATE_MODEL_ID } from '@shared/providers'
import { LiveTrace } from './timing'
import { decide, type FastModel } from './decision'
import { gateModels } from './model'
import { artRequest } from './art'
import { answerRetry, hereRetry, missingCardRetry, pointsBack, upGuide, showRetry } from './overlay'

const gate = { baseUrl: 'https://gate.invalid', model: GATE_MODEL_ID, key: 'test' }
const answer = { name: 'answer', arguments: JSON.stringify({ say: 'Welcome!' }) }
const chunk = (content: string) => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n'
const packet = (fn: { name: string; arguments: string }) => {
  const { say, ...args } = JSON.parse(fn.arguments)
  return chunk(JSON.stringify({ [fn.name]: args, say }))
}
const end = 'data: {"usage":{"cost":0.0002}}\n\ndata: [DONE]\n\n'
const trace = () => new LiveTrace(randomUUID(), 'none', () => {})
const outputs = () => ({ tool: vi.fn(() => true), speech: vi.fn() })
const run = (models: FastModel[], out = outputs()) =>
  decide(models, '{"final":true}', undefined, new AbortController().signal, trace(), out)
afterEach(() => vi.useRealTimers())

it('treats a drawing topic in a site search as search text', () => {
  expect(artRequest('Search Vimeo for an ink sketch tutorial in Chrome')).toBeUndefined()
  expect(artRequest('Open Freeform and sketch a tree')).toMatchObject({ named: true, subject: 'a tree' })
})

it.each([
  ['Send Alex a message that says I am late.', 'e1 button: Alex Hart\ne2 button: Alex Moss', /Alex Hart or Alex Moss/],
  ['Pay for the ticket.', 'e1 button: Pay 15 euros\ne2 button: Pay 30 euros', /Pay 15 euros or Pay 30 euros/]
])('uses visible choices to ask before %j', async (words, text, names) => {
  const request = vi.fn(async () => new Response(packet(answer) + end))
  const [model] = gateModels(gate, request, ['Messages'])
  const out = outputs()
  await decide([model!], JSON.stringify({ words, final: true, onScreen: { app: 'Messages', text } }),
    undefined, new AbortController().signal, trace(), out)
  expect(out.tool).not.toHaveBeenCalled()
  expect(out.speech).toHaveBeenCalledWith(expect.stringMatching(names))
  expect(request).not.toHaveBeenCalled()
})

it.each([
  ['How do I boil an egg?', undefined, false],
  ['How do I put up a shelf?', undefined, false],
  ['How do I boil an egg?', 'Put the recipe on my screen', true],
  ['Show me how to boil an egg', undefined, true],
  ['How do I boil an egg? Show the steps.', undefined, true],
  ['Could you draw it for me on screen?', undefined, true]
])('offers the card only where appropriate for %j (open request %j)', async (words, openRequest, show) => {
  const menus: string[][] = []
  const [model] = gateModels(gate, async (_, init) => {
    menus.push(JSON.parse(JSON.parse(String(init?.body)).messages[1].content).allowed)
    return new Response(packet(answer) + end)
  }, [])
  for await (const _ of model!.stream(JSON.stringify({ words, openRequest, final: true }), new AbortController().signal)) { /* Consume the reply. */ }
  expect(menus[0]).toContain('answer')
  expect(menus[0]!.includes('show')).toBe(show)
})

it.each([
  ['Put the total up on the screen.', ['Total: Unknown'], 'It’s up.'],
  ['Put the total up on the screen.', ['No total yet'], ''],
  ['Put the total up on the screen.', ['Total: No numbers were given, so there is no total to show.'], 'It’s up.'],
  ['Show the two options side by side.', ['Option A', 'Option B'], 'It’s up.'],
  ['Show the hotel on my screen.', ['Hotel: pending'], 'Which hotel should I show?'],
  ['Put my shopping list up on the screen.', ['I don’t have your shopping list yet.'], ''],
  ['Show the schedule on my screen.', ['What time should I put down?'], 'It’s up.']
])('keeps a card with missing information off screen for %j', async (words, lines, say) => {
  const [model] = gateModels(gate, async (_, init) => {
    const state = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (state.result === missingCardRetry) {
      expect(state.allowed).toContain('clarify')
      return new Response(packet({ name: 'clarify', arguments: JSON.stringify({ say: 'What should I put on screen?' }) }) + end)
    }
    return new Response(chunk(JSON.stringify({ show: { style: 'list', title: 'Details', lines } }).slice(0, -1)) +
      chunk(',"say":' + JSON.stringify(say) + '}') + end)
  }, [])
  const signal = new AbortController().signal
  const linesFor = async (result?: string) => {
    const lines: string[] = []
    for await (const line of model!.stream(JSON.stringify({ words, final: true, result }), signal)) lines.push(line)
    return lines.join('')
  }
  expect(await linesFor()).toBe('retryCard\nmore\n')
  expect(await linesFor(missingCardRetry)).toBe('asks\nsay What should I put on screen?\n')
})

it('speaks only the question when a comparison is missing its other fare', async () => {
  const [model] = gateModels(gate, async () => new Response(
    chunk('{"clarify":{},"say":"Which other fare do you mean? I only have ') +
    chunk('the 18-euro train fare, and Chrome is on a blank New Tab."}') + end), [])
  const output = []
  for await (const line of model!.stream(JSON.stringify({ final: true, words: 'Compare the train fare with the other fare on my screen.' }),
    new AbortController().signal)) output.push(line)
  expect(output.join('')).toBe('asks\nsay Which other fare do you mean?\n')
})

it.each([
  ['Put a scoreboard up for Mia and Tom.', { style: 'table', title: 'Scoreboard', lines: ['Name | Score', 'Mia | —', 'Tom | —'] }],
  ['Put the total of five minus five on screen.', { style: 'note', title: 'Total', lines: ['0'] }],
  ['Put my plan for Saturday on the screen.', { style: 'list', source: 'said', title: 'Saturday', lines: ['9:00 — Gym', '12:30 — Eat with Nora', '8:00 — Movie'] },
    'Saturday is gym at nine, lunch with Nora at half twelve and a movie at eight.'],
  ['Put my agenda on the screen.', { style: 'list', source: 'said', title: 'Talk agenda', lines: ['1. Lighthouse story', '2. The numbers', '3. Questions from the room'] },
    'My talk opens with the lighthouse story, then goes through numbers and closes with Q and A.'],
  ['Put my grocery list on screen: milk and eggs.', { style: 'list', source: 'said', title: 'Groceries', lines: ['Milk', 'Eggs'] }],
  ['Show a few ideas for my birthday on screen.', { style: 'list', source: 'idea', title: 'Birthday ideas', lines: ['Picnic', 'Board games'] }],
  ['Put tell me when you’re done on screen.', { style: 'note', title: '', lines: ['Tell me when you’re done'] }]
])('keeps content that was actually requested for %j', async (words, show, earlier?: string) => {
  const [model] = gateModels(gate, async () => new Response(chunk(JSON.stringify({ show })) + end), [])
  const out = outputs()
  await decide([model!], JSON.stringify({ words, final: true, earlier: earlier ? [{ words: earlier }] : [] }),
    undefined, new AbortController().signal, trace(), out)
  expect(out.tool).toHaveBeenCalledOnce()
  expect(out.tool).not.toHaveBeenCalledWith('retryCard')
})

it.each([
  ['Put my grocery list on screen.', 'idea'],
  ['Put my ideas for the launch on screen.', 'idea'],
  ['Make a card of my reading list.', 'idea'],
  ['Put what I have to do tomorrow on screen.', undefined],
  ['Show who owes me money on my screen.', 'said'],
  ['Put my weekly plan on screen.', 'chat'],
  ['Put my appointments on screen.', 'window'],
  ['Put my packing list on screen.', 'lookup']
])('does not present unsourced personal information for %j', async (words, source) => {
  const [model] = gateModels(gate, async () => new Response(chunk(JSON.stringify({
    show: { style: 'list', source, title: 'Details', lines: ['Milk', 'Eggs'] }, say: 'It’s up.'
  })) + end), [])
  const output = []
  for await (const line of model!.stream(JSON.stringify({ words, final: true }), new AbortController().signal)) output.push(line)
  expect(output.join('')).toBe('retryCard\nmore\n')
})

it('allows a personal card from a completed lookup, but requires a source for an overlay note too', async () => {
  const words = 'Put my rehearsal notes on the screen.'
  const [model] = gateModels(gate, async (_, init) => {
    const state = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    const action = state.window
      ? { show: { style: 'note', title: 'Rehearsal', lines: ['Practise the closing section'], source: 'lookup' } }
      : { overlay: { target: 'note Rehearsal: practise the closing section' } }
    return new Response(chunk(JSON.stringify(action)) + end)
  }, [])
  const linesFor = async (input: object) => {
    const output = []
    for await (const line of model!.stream(JSON.stringify({ words, final: true, ...input }), new AbortController().signal)) output.push(line)
    return output.join('')
  }
  expect(await linesFor({})).toBe('retryCard\nmore\n')
  expect(await linesFor({ window: 'e1 text "Practice the ending"', toolsUsed: ['read Notes'] }))
    .toContain('note Rehearsal: Practise the closing section')
})

it('rejects a hidden action ID even when a completed click is listed', async () => {
  const out = outputs()
  const models = gateModels(gate, async () =>
    new Response(packet({ name: 'click', arguments: '{"target":"e2","left":""}' }) + end), [])
  const input = {
    final: true, words: 'Open the first receipt', dispatched: ['Clicked the inbox'],
    window: '[already activated] link "Inbox"\ne2 button "Send all"\ne3 button "December receipt"'
  }
  await decide(models, JSON.stringify(input), undefined, new AbortController().signal, trace(), out)
  expect(out.tool).not.toHaveBeenCalled()
})

it('does not turn a verified open into an unrequested send on the new page', async () => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(packet({
    name: 'click', arguments: JSON.stringify({ target: 'e2', left: '' })
  }) + end), [])
  const input = {
    final: true, words: 'Open the newest draft', checkClick: true, dispatched: ['Clicked the draft'],
    window: '[already activated] link "Drafts"\ne2 button "Send all drafts"\ne3 text "Older draft"'
  }
  await decide(models, JSON.stringify(input), undefined, new AbortController().signal, trace(), out)
  expect(out.tool).not.toHaveBeenCalled()
})

it('keeps installed names stable, excludes sensitive tools during speech and sends only text to the private gate', async () => {
  const bodies: Record<string, any>[] = []
  const models = gateModels(gate, async (_, init) => {
    bodies.push(JSON.parse(String(init?.body)))
    return new Response(packet(bodies.length === 1 ? { name: 'wait', arguments: '{}' } : answer) + end)
  }, ['Test App'])
  expect(models[0]?.images).toBeFalsy()
  for (const final of [false, true]) {
    const input = JSON.stringify({ final, window: 'Example window', words: 'Can you hear this?' })
    await decide(models, input, { jpeg: 'never-forward-frame' } as import('./frames').LiveFrame, new AbortController().signal, trace(), outputs())
  }
  expect(bodies[0]).toMatchObject({
    model: GATE_MODEL_ID, chat_template_kwargs: { thinking: false, enable_thinking: false }, stream: true, response_format: { type: 'json_object' }
  })
  expect(JSON.stringify(bodies)).not.toContain('never-forward-frame')
  expect(bodies[0]!.messages[0]).toEqual(bodies[1]!.messages[0])
  expect(bodies[0]!.messages[0].content).not.toContain('Can you hear')
  expect(bodies[0]!.messages[0].content).toContain('open{target,left,last:boolean}')
  const [partial, final] = bodies.map(b => JSON.parse(b.messages[1].content).allowed)
  for (const name of ['enterText', 'click', 'key', 'handoff', 'drag']) {
    expect(partial).not.toContain(name)
    expect(final).toContain(name)
  }
  expect(partial).toEqual(expect.arrayContaining(['arrange', 'window', 'overlay']))
  expect(final).toContain('overlay')
  // In the fixed list, this one line slowed the first word of every turn.
  expect(bodies[0]!.messages[0].content).not.toMatch(/\bwatch\{/)
  expect(bodies.map(b => JSON.parse(b.messages[1].content).watch)).toEqual([undefined, expect.stringContaining('window only by number')])
  expect(partial).not.toContain('watch')
  expect(final).toContain('watch')
  expect(final).not.toContain('pin')
  expect(bodies[0]!.messages[0].content).toContain('wait{risk?:boolean}')
  expect(bodies[0]!.messages[0].content).not.toContain('clause')
  expect(partial).not.toContain('answer')
  expect(final).not.toContain('wait')
  expect(final).not.toContain('see')
})

it('keeps voice direction out of tool schemas and offers a next launch and only compatible follow-ups', async () => {
  const menus: string[][] = []
  const systems: string[] = []
  const models = gateModels(gate, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    const { allowed } = JSON.parse(body.messages[1].content)
    menus.push(allowed)
    systems.push(body.messages[0].content)
    return new Response(packet({ name: 'wait', arguments: '{}' }) + end)
  }, ['Notes'])
  for (const [tone, pending] of [['relaxed'], ['warm'], ['friendly', 'open Notes']]) {
    const input = JSON.stringify({ final: false, words: 'Open Notes', pending, currentApp: 'Notes', phrasing: { tone, length: 5 } })
    await decide(models, input, undefined, new AbortController().signal, trace(), outputs())
  }
  expect(menus[0]).toEqual(menus[1])
  expect(new Set(systems).size).toBe(1)
  expect(menus[2]!.sort()).toEqual(['arrange', 'blank', 'open', 'overlay', 'replace', 'show', 'wait', 'windows'])
})

it('retains the requested later action so the watch can explain its limit', async () => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(chunk(JSON.stringify({
    watch: { running: 'the build', then: 'open Notes', last: true }
  })) + end), ['Notes'])
  await run(models, out)
  expect(out.tool).toHaveBeenCalledWith('watch ||the build|open Notes')
})

it('keeps a requested change open after finding its control', async () => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(chunk(JSON.stringify({
    find: { target: 'compact view', then: 'change', last: true }
  })) + end), ['Notes'])
  expect(await run(models, out)).toMatchObject({ complete: false, more: true })
  expect(out.tool).toHaveBeenCalledWith('findToChange compact view')
})

it.each([
  [['pin it'], 'findToChange Packing list'],
  [['pin it', 'open Mail'], 'findToChange Packing list'],
  [['show me where it is'], 'find Packing list']
])('uses the work still due after opening the app to choose the Find mode for %j', async (later, expected) => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(chunk(JSON.stringify({
    find: { target: 'Packing list', then: 'show', last: false }
  })) + end), ['Notes'])
  await decide(models, JSON.stringify({
    final: true, words: 'Open Notes, find the packing list and ' + later.join(', then ') + '.',
    app: 'Notes', window: 'Notes\ne1 button "Packing list"\ne2 button "Pin note"',
    requestSteps: { completed: ['Open Notes'], next: 'find the packing list', later }
  }), undefined, new AbortController().signal, trace(), out)
  expect(out.tool).toHaveBeenCalledWith(expected)
})
it('speaks from fragmented tool arguments without waiting for the usage packet', async () => {
  const out = outputs()
  let close!: () => void
  const models = gateModels(gate, async () => new Response(new ReadableStream({
    start(controller) {
      const send = (s: string) => controller.enqueue(new TextEncoder().encode(s))
      send(chunk('{"answer":{},"say":"Good mor'))
      send(chunk('ning! H'))
      close = () => { send(chunk('ow are you?"}') + end); controller.close() }
    }
  })), [])
  const completed = run(models, out)
  await vi.waitFor(() => expect(out.speech).toHaveBeenCalledWith('Good morning!', expect.any(Promise)))
  close()
  await completed
  expect(out.speech).toHaveBeenCalledTimes(1)
  expect(await out.speech.mock.calls[0]![1]).toBe('How are you?')
  expect(out.tool).not.toHaveBeenCalled()
})

it('fails closed without a configured gate', () => {
  expect(gateModels(undefined, fetch, [])).toEqual([])
  expect(gateModels({ ...gate, model: 'some-other-model' }, fetch, [])).toEqual([])
})

it('lets a late first token finish streaming its answer', async () => {
  vi.useFakeTimers()
  const out = outputs()
  const done = run([{ id: GATE_MODEL_ID, async *stream(_input, _signal, _frame, token) {
    await new Promise(resolve => setTimeout(resolve, 3100))
    token?.()
    await new Promise(resolve => setTimeout(resolve, 1200))
    yield 'say The window is open.\n'
  } }], out)
  await vi.advanceTimersByTimeAsync(4300)
  await done
  expect(out.speech).toHaveBeenCalledWith('The window is open.')
})

it('enforces first-token deadlines even if a transport ignores abort', async () => {
  vi.useFakeTimers()
  const out = outputs()
  const ids: string[] = []
  const models = gateModels(gate, async (_, init) => {
    ids.push(JSON.parse(String(init?.body)).model)
    if (ids.length === 1) return new Promise<Response>(() => {})
    return new Response(packet(answer) + end)
  }, [])
  const completed = run(models, out)
  await vi.advanceTimersByTimeAsync(3999)
  expect(ids).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  await completed
  expect(ids).toEqual([GATE_MODEL_ID])
  expect(out.speech).not.toHaveBeenCalled()
})

it('never promotes prose, multiple commands in an argument or a truncated stream to a tool', async () => {
  for (const data of [
    'data: {"choices":[{"delta":{"content":"open Notes"}}]}\n\n',
    packet({ name: 'open', arguments: JSON.stringify({ target: 'Notes\nk return', say: 'Oops.' }) }),
    chunk('{"click":{"target":"e22"')
  ]) {
    const out = outputs()
    const models = gateModels(gate, async () => new Response(data + end), ['Notes'])
    expect(await run(models, out)).toBeUndefined()
    expect(out.tool).not.toHaveBeenCalled()
    expect(out.speech).not.toHaveBeenCalled()
  }
})

it('separates the destination field from literal text and rejects missing text', async () => {
  for (const [args, expected] of [
    [{ field: 'e84', text: 'a short message' }, 't@e84 a short message'],
    [{ field: '', text: 'e84' }, 't e84'],
    [{ target: 'e84' }, undefined],
    [{ field: 'e84 k return', text: 'test' }, undefined]
  ] as const) {
    const out = outputs()
    const models = gateModels(gate, async () =>
      new Response(packet({ name: 'enterText', arguments: JSON.stringify(args) }) + end), [])
    await decide(models, '{"final":true,"window":"e84 textarea"}', undefined, new AbortController().signal, trace(), out)
    if (expected) expect(out.tool).toHaveBeenCalledWith(expected)
    else expect(out.tool).not.toHaveBeenCalled()
  }
})

it('accepts a silent completion only after a real action and acknowledgement', async () => {
  for (const [dispatched, said, allowed] of [[[], [], false], [['Opened Notes'], [], false], [['Opened Notes'], ['Getting Notes.'], true]] as const) {
    const out = outputs()
    const models = gateModels(gate, async () =>
      new Response(packet({ name: 'done', arguments: '{}' }) + end), [])
    const input = JSON.stringify({ final: true, dispatched, said })
    const decision = await decide(models, input, undefined, new AbortController().signal, trace(), out)
    expect(!!decision?.complete).toBe(allowed)
    expect(out.speech).not.toHaveBeenCalled()
  }
})

it('binds a drawing only to a visible canvas after the final transcript', async () => {
  const path = 'M200 100L300 400'
  const models = gateModels(gate, async () =>
    new Response(packet({ name: 'draw', arguments: JSON.stringify({ target: path }) }) + end), [])
  for (const final of [true, false]) {
    const out = outputs()
    const input = JSON.stringify({ final, window: 'Paint\ne2 canvas 30x40\ne6 canvas 600x400', said: ['Drawing it.'] })
    await decide(models, input, undefined, new AbortController().signal, trace(), out)
    if (final) expect(out.tool).toHaveBeenCalledWith('b e6 ' + path)
    else expect(out.tool).not.toHaveBeenCalled()
  }
})

it.each([
  ['Could you draw it for me?', false, false, undefined],
  ['Can you show me that?', true, false, { app: 'Safari', text: 'Article\ne2 canvas 600x400' }],
  ['Sketch a little chart on my screen.', true, false, undefined],
  ['Draw it in Krita.', true, true, undefined],
  ['Sketch it using Excalidraw.', true, true, undefined],
  ['Draw it on paint.example.', true, true, undefined],
  ['Find a website to draw on and sketch a tree.', true, true, undefined],
  ['Draw it here.', true, true, { app: 'Safari', title: 'JS Paint' }]
])('offers the right drawing destination for %s', async (words, final, hasCanvas, onScreen) => {
  const out = outputs()
  const views: { allowed: string[]; showHere?: string }[] = []
  const models = gateModels(gate, async (_, init) => {
    views.push(JSON.parse(JSON.parse(String(init?.body)).messages[1].content))
    return new Response(packet(hasCanvas ? { name: 'canvas', arguments: '{}' } : {
      name: 'show', arguments: '{"style":"note","title":"Result","lines":["45"],"say":"It’s up."}'
    }) + end)
  }, ['Safari', 'Excalidraw'])
  await decide(models, JSON.stringify({ words, final, onScreen }), undefined, new AbortController().signal, trace(), out)
  expect(views[0]!.allowed.includes('canvas')).toBe(hasCanvas)
  expect(views[0]!.allowed).toContain('show')
  expect(!!views[0]!.showHere).toBe(!hasCanvas)
  if (final) expect(out.tool).toHaveBeenCalledWith(hasCanvas ? expect.stringMatching(/^url /) : 'note Result: 45')
  else expect(out.tool).not.toHaveBeenCalled()
})

it('separates greeting from a grounded answer after an action', async () => {
  const out = outputs()
  const menus: string[][] = []
  const models = gateModels(gate, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    menus.push(JSON.parse(body.messages[1].content).allowed)
    return new Response(packet({ name: 'report', arguments: JSON.stringify({ say: 'The date shown is Friday.' }) }) + end)
  }, [])
  const input = JSON.stringify({ final: true, said: ['Checking the invite.'], result: 'Read Calendar', window: 'e3 text "Friday"' })
  await decide(models, input, undefined, new AbortController().signal, trace(), out)
  expect(menus[0]).toContain('report')
  expect(menus[0]).not.toContain('answer')
  expect(out.speech).toHaveBeenCalledWith('The date shown is Friday.')
})

it('bounds a gate stream that stalls after its first token', async () => {
  vi.useFakeTimers()
  let active!: AbortSignal
  const done = run([{ id: GATE_MODEL_ID, async *stream(_input, signal, _frame, token) {
    active = signal
    token?.()
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
  } }])
  await vi.advanceTimersByTimeAsync(3999)
  expect(active.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  await expect(done).resolves.toBeUndefined()
  expect(active.aborted).toBe(true)
})

it('offers AI submission only for a focused draft after speech ends', async () => {
  const calls: boolean[] = []
  const models = gateModels(gate, async (_, init) => {
    const { allowed } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    calls.push(allowed.includes('submitPrompt'))
    return new Response(packet({ name: 'submitPrompt', arguments: '{"target":""}' }) + end)
  }, ['Claude'])
  const window = 'Claude\ne5 textarea "Message" = "Please explain" focused'
  const out = outputs()
  for (const data of [{ final: false, app: 'Claude', window }, { final: true, app: 'Mail', window },
    { final: true, app: 'Claude', window: window.replace(' focused', '') }, { final: true, app: 'Claude', window }]) {
    const input = JSON.stringify(data)
    await decide(models.slice(0, 1), input, undefined, new AbortController().signal, trace(), out)
  }
  expect(calls).toEqual([false, false, false, true])
  expect(out.tool.mock.calls).toEqual([['k return']])
})

it('requires a separate, verbatim delivery clause to submit in the same step as typing', async () => {
  for (const [words, sendInstruction, expected] of [
    ['Type Describe the painting', '', 't@e5 Describe the painting'],
    ['Type Describe the painting', 'send it', 't@e5 Describe the painting'],
    ['Type Describe the painting', 'Describe the painting', 't@e5 Describe the painting'],
    ['Type Describe the painting then submit it', 'submit it', 'submit t@e5 Describe the painting']
  ] as const) {
    const out = outputs()
    const models = gateModels(gate, async () => new Response(packet({
      name: 'enterText', arguments: JSON.stringify({ field: 'e5', text: 'Describe the painting', sendInstruction })
    }) + end), ['Claude'])
    const input = JSON.stringify({ final: true, words, app: 'Claude', window: 'e5 textarea "Message" focused' })
    await decide(models, input, undefined, new AbortController().signal, trace(), out)
    expect(out.tool.mock.calls).toEqual([[expected]])
  }
})

it('uses the complete search target independently of an optional transcript quote', async () => {
  for (const [final, clause] of [[false, 'look up sailboats'], [false, 'find motorboats'], [false, undefined], [true, '']] as const) {
    const out = outputs()
    const models = gateModels(gate, async () => new Response(packet({
      name: 'searchWeb', arguments: JSON.stringify({ risk: false, clause, query: 'sailboats',
        browser: 'Safari', newTab: false, say: 'Finding sailboats.' })
    }) + end), ['Safari'])
    const decision = await decide(models, JSON.stringify({ words: 'Please look up sailboats', final }),
      undefined, new AbortController().signal, trace(), out)
    expect(decision?.wait).toBe(false)
    expect(out.tool).toHaveBeenCalledExactlyOnceWith('searchHere sailboats|Safari')
  }
})

it('uses the current app for an early read without requiring a second quote', async () => {
  for (const clause of [undefined, '', 'a title from the previous turn', 'the page heading']) {
    const out = outputs()
    const models = gateModels(gate, async () => new Response(packet({
      name: 'read', arguments: JSON.stringify({ clause, target: 'Safari', say: 'Checking the heading.' })
    }) + end), ['Safari'])
    const input = JSON.stringify({ words: 'Read the page heading', currentApp: 'Safari', final: false })
    await decide(models, input, undefined, new AbortController().signal, trace(), out)
    expect(out.tool).toHaveBeenCalledExactlyOnceWith('read Safari')
    expect(out.speech).toHaveBeenCalledTimes(1)
  }
})

it('offers a screen note without opening an editor', async () => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(packet({
    name: 'overlay', arguments: JSON.stringify({ target: 'note Call at noon', say: 'Pinning that on screen.' })
  }) + end), [])
  await run(models, out)
  expect(out.tool).toHaveBeenCalledWith('note Call at noon')
})

it('puts words on screen from plain fields, whatever punctuation they hold', async () => {
  const show = async (args: object, words = 'Show that on my screen', final = true) => {
    const out = outputs()
    const models = gateModels(gate, async () => new Response(packet({
      name: 'show', arguments: JSON.stringify({ ...args, say: 'It is up.' })
    }) + end), [])
    await decide(models, JSON.stringify({ words, final }), undefined, new AbortController().signal, trace(), out)
    return out
  }
  const sum = { style: 'list', title: '18% of 350,000', lines: ['10% is 35,000; 8% is 28,000', 'Together **63,000**'] }
  const out = await show(sum)
  expect(out.tool).toHaveBeenCalledExactlyOnceWith('@show-18-of-350-000 list [18% of 350,000] 10% is 35,000, 8% is 28,000; Together 63,000')
  expect(out.speech).toHaveBeenCalledWith('It is up.')
  // Half a sentence never paints, and an empty card is asked for again.
  expect((await show(sum, 'Show that on', false)).tool).not.toHaveBeenCalled()
  const empty = await show({ style: 'list', title: '', lines: [] })
  expect(empty.tool).toHaveBeenCalledExactlyOnceWith('retryShow')
  expect(empty.speech).not.toHaveBeenCalled()
})

it('offers only another card or the chat model after a card that could not go up', async () => {
  const offered: string[][] = []
  const models = gateModels(gate, async (_, init) => {
    offered.push(JSON.parse(JSON.parse(String(init?.body)).messages[1].content).allowed)
    return new Response(packet({ name: 'handoff', arguments: JSON.stringify({ say: 'I will work that out.' }) }) + end)
  }, [])
  await decide(models, JSON.stringify({ words: 'Show it', final: true, passable: true, result: showRetry }),
    undefined, new AbortController().signal, trace(), outputs())
  expect(offered[0]).toEqual(['show', 'handoff'])
})

it('offers a search on a site only once the words are final, with every part of it', async () => {
  const offered: boolean[] = []
  const args = [{ site: 'shop.test', query: 'desk lamp', browser: '' }, { site: '', query: 'desk lamp', browser: 'Safari' }]
  for (const [i, final] of [false, true, true].entries()) {
    const out = outputs()
    const models = gateModels(gate, async (_, init) => {
      const site = JSON.parse(JSON.parse(String(init?.body)).messages[1].content).allowed.includes('searchSite')
      offered.push(site)
      return new Response(packet(site ? { name: 'searchSite', arguments: JSON.stringify(args[i - 1]) } : { name: 'wait', arguments: '{}' }) + end)
    }, ['Safari'])
    await decide(models, JSON.stringify({ final }), undefined, new AbortController().signal, trace(), out)
    if (i) expect(out.tool).toHaveBeenCalledExactlyOnceWith(['site shop.test|desk lamp|', 'site |desk lamp|Safari'][i - 1])
  }
  expect(offered).toEqual([false, true, true])
})

it.each([
  ['Asterix 14 in stock', 'Find that one near me', 'Asterix 14 in stock near me'],
  ['Asterix 14 in stock around me', 'Find that one near me', 'Asterix 14 in stock near me'],
  ['Asterix 14', 'Find stores near me that have that model today', 'Asterix 14 near me today in stock']
])('preserves nearby intent in the submitted query: %s', async (query, words, expected) => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(packet({
    name: 'searchWeb', arguments: JSON.stringify({ query, browser: '', newTab: true })
  }) + end), ['Google Chrome'])
  await decide(models, JSON.stringify({ final: true, words }), undefined,
    new AbortController().signal, trace(), out)
  expect(out.tool).toHaveBeenCalledExactlyOnceWith('searchNew ' + expected)
})

it.each([
  ['I prefer a longer battery life', 'Want me to run another comparison?', false],
  ['I mostly care about battery, so keep that in mind.', 'That puts the Asterix back at the top of our list.', true],
  ['The lighter one is what works for me.', 'I will reconsider the bike if a lighter one comes up.', true]
])('keeps a short acknowledgement for "%s"', async (words, extra, preference) => {
  const out = outputs()
  const [first, ...rest] = extra.split(' ')
  const models = gateModels(gate, async () => new Response(
    chunk(`{"answer":{"preference":${preference}},"say":"Got it. ` + first) + chunk(' ' + rest.join(' ') + '"}') + end
  ), [])
  await decide(models, JSON.stringify({ final: true, words }), undefined, new AbortController().signal, trace(), out)
  expect(out.speech).toHaveBeenCalledTimes(1)
  const [line, tail] = out.speech.mock.calls[0]!
  expect(line).toBe('Got it.')
  expect(await tail).toBe('')
  expect(out.tool).not.toHaveBeenCalled()
})

it('keeps a one-word opening with its answer across fragmented speech packets', async () => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(
    chunk('{"answer":{},"say":"Sure! ') +
    chunk('The museum closes at five."}') + end
  ), [])
  await run(models, out)
  expect(out.speech).toHaveBeenCalledExactlyOnceWith('Sure! The museum closes at five.')
  expect(out.tool).not.toHaveBeenCalled()
})

it('still releases a complete one-word answer exactly once', async () => {
  const out = outputs()
  await run(gateModels(gate, async () => new Response(packet(answer) + end), []), out)
  expect(out.speech).toHaveBeenCalledExactlyOnceWith('Welcome!')
})

it.each([
  ['arrange',{layout:'quarters',apps:['Terminal'],count:4,display:2},'arrange quarters|Terminal|4|2'],
  ['window',{action:'resize 900,600',app:'front',id:'e3'},'window resize 900,600|front|e3'],
  ['drag',{from:'e1',to:'75%'},'drag e1 75%']
] as const)('maps structured %s fields into one validated Live command',async (name,args,expected) => {
  const out = outputs()
  const models = gateModels(gate,async (_,init) => {
    const schema = JSON.parse(String(init?.body)).messages[0].content.split('\n').find((s: string) => s.startsWith(name + '{'))
    for (const field of Object.keys(args)) expect(schema).toContain(field + ':')
    return new Response(packet({name,arguments:JSON.stringify({...args,say:'I’ll do that.'})})+end)
  },['Terminal'])
  await decide(models,JSON.stringify({ final:true,window:'e1 slider "Width"' }),undefined,new AbortController().signal,trace(),out)
  expect(out.tool).toHaveBeenCalledExactlyOnceWith(expected)
})

async function fragments(...parts: string[]) {
  const out = outputs()
  const data = parts.map((arguments_, i) => chunk(i ? arguments_ : arguments_.replace('{', '{"answer":{},'))).join('')
  await run(gateModels(gate, async () => new Response(data + end), []), out)
  expect(out.speech).toHaveBeenCalledOnce()
  return out.speech.mock.calls[0]!
}

it.each([
  ['The site is name.', 'example.org.'],
  ['The result is 3.', '25 exactly.'],
  ['Please use version 2.', '1 today.'],
  ['It starts at 5 p.', 'm.'],
  ['The sun rose. ', 'The fox hid.']
])('waits for evidence of a sentence boundary after "%s"', async (start, rest) => {
  expect(await fragments('{"say":"' + start, rest + '"}')).toEqual([start + rest])
})

it.each([
  ['Why did the bicycle fall over?', 'It was two tired.'],
  ['The sun rose.', 'A fox woke up. It stole a bun. The baker laughed.']
])('continues "%s" once, without replaying the opening', async (first, rest) => {
  const [opening, tail] = await fragments('{"say":"' + first + ' ', rest.slice(0, 2), rest.slice(2) + '"}')
  expect(opening).toBe(first)
  expect(await tail).toBe(rest)
})

it('does not contradict an opening when the final field changes or the stream drops', async () => {
  for (const end of [',"say":"It is closed."}', '']) {
    const [opening, tail] = await fragments('{"say":"It is open."', end)
    expect(opening).toBe('It is open.')
    expect(await tail).toBe('')
  }
})

it('caps the entire spoken field on a word boundary', async () => {
  const [opening, tail] = await fragments('{"say":"All aboard. On', 'ward ' + 'onward '.repeat(110) + 'now."}')
  expect((opening + ' ' + await tail).length).toBeLessThanOrEqual(720)
  expect(await tail).toMatch(/onward$/)
})

it('starts on the same clock tick as the first confirmed boundary', async () => {
  vi.useFakeTimers()
  const out = outputs()
  const models = gateModels(gate, async () => new Response(new ReadableStream({
    start(controller) {
      const send = (s: string) => controller.enqueue(new TextEncoder().encode(s))
      send(chunk('{"answer":{},"say":"The time is 2.'))
      setTimeout(() => send(chunk('30. ')), 80)
      setTimeout(() => send(chunk('It')), 100)
      setTimeout(() => { send(chunk(' is sunny."}') + end); controller.close() }, 500)
    }
  })), [])
  const completed = run(models, out)
  await vi.advanceTimersByTimeAsync(99)
  expect(out.speech).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(out.speech).toHaveBeenCalledExactlyOnceWith('The time is 2.30.', expect.any(Promise))
  await vi.advanceTimersByTimeAsync(400)
  await completed
  expect(await out.speech.mock.calls[0]![1]).toBe('It is sunny.')
})

it('waits for all dictated words before pinning text, even within a list of marks', async () => {
  for (const [name, target] of [['overlay', 'note Pack the adaptor'], ['overlay', 'circle e2 | note Pack the adaptor']] as const) {
    const out = outputs()
    const models = gateModels(gate, async () => new Response(packet({
      name, arguments: JSON.stringify({ risk: false, target, say: 'I am pinning that.' })
    }) + end), [])
    const input = JSON.stringify({ final: false, words: 'Pin pack the adaptor', window: 'e2 button "File"' })
    await decide(models, input, undefined, new AbortController().signal, trace(), out)
    expect(out.tool).not.toHaveBeenCalled()
    expect(out.speech).not.toHaveBeenCalled()
  }
})

it('binds a new tab to the current browser and prevents a stray override', async () => {
  for (const browser of ['Safari', 'Google Chrome']) {
    const out = outputs()
    const models = gateModels(gate, async () => new Response(packet({
      name: 'visit', arguments: JSON.stringify({ url: '', newTab: true, browser: 'Firefox', say: 'I’m adding another tab.' })
    }) + end), [browser, 'Firefox'])
    await decide(models, JSON.stringify({ currentApp: browser, final: true }), undefined,
      new AbortController().signal, trace(), out)
    expect(out.tool).toHaveBeenCalledExactlyOnceWith('tab ' + browser)
  }
})

it('uses the browser alias the caller named for a new tab', async () => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(packet({
    name: 'visit', arguments: '{"url":"","newTab":true,"browser":"Chrome"}'
  }) + end), ['Safari', 'Google Chrome'])
  const input = { currentApp: 'Safari', final: true, words: 'New tab in Chrome' }
  await decide(models, JSON.stringify(input), undefined, new AbortController().signal, trace(), out)
  expect(out.tool).toHaveBeenCalledExactlyOnceWith('tab Chrome')
})

// Shown as its last step, opening an app ended a third of the longer requests right there.
it('never shows the model a first step that ends the request', async () => {
  let system = ''
  const [model] = gateModels(gate, async (_, init) => {
    system = JSON.parse(String(init?.body)).messages[0].content
    return new Response(packet(answer) + end)
  }, ['Notes'])
  await run([model!])
  expect(system).toContain('{"open":{"target":"App","left":"Open the draft.","last":false}}')
  expect(system).not.toContain('"last":true')
})

it('only accepts explicit terminal decisions for verifiable actions, including early launches', async () => {
  for (const [name, final, last, left, expected] of [
    ['open', true, true, '', true], ['open', true, true, 'Open the draft.', false], ['open', true, true, undefined, false],
    ['open', true, false, '', false], ['open', true, undefined, '', false],
    ['open', false, true, '', true], ['open', false, undefined, '', false], ['read', true, true, '', false], ['enterText', true, true, '', false]
  ] as const) {
    const models = gateModels(gate, async () => new Response(packet({
      name, arguments: JSON.stringify({ risk: false, target: 'Pages', clause: 'Pages', text: 'Meeting', left, last })
    }) + end), ['Pages'])
    const input = JSON.stringify({ final, window: 'e1 textarea', words: 'Open Pages' })
    const decision = await decide(models, input, undefined, new AbortController().signal, trace(), outputs())
    expect(decision?.complete).toBe(expected)
    expect(decision?.more).toBe(!expected)
  }
})

it.each([
  ['e7 button "Show details"', true],
  ['e7 button "Archive"', false],
  ['e8 button "Show details"', false],
  ['e7 button "Show details"\nc e8', false]
])('uses an exact copy of a visible control row, %s', async (target, ok) => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(packet({
    name: 'click', arguments: JSON.stringify({ target, last: true })
  }) + end), [])
  const input = JSON.stringify({ final: true, window: 'App\ne7 button "Show details"\ne8 button "Archive"' })
  await decide(models, input, undefined, new AbortController().signal, trace(), out)
  if (ok) expect(out.tool).toHaveBeenCalledExactlyOnceWith('c e7')
  else expect(out.tool).not.toHaveBeenCalled()
})

it('keeps a partial on a page with inputs until final tools can use the fields', async () => {
  const menus: string[][] = []
  const models = gateModels(gate, async (_, init) => {
    menus.push(JSON.parse(JSON.parse(String(init?.body)).messages[1].content).allowed)
    return new Response(packet({ name: 'wait', arguments: '{}' }) + end)
  }, ['Safari'])
  for (const final of [false, true]) {
    const input = JSON.stringify({ final, currentApp: 'Safari', window: 'e7 textfield "Catalogue"', pageFields: ['e7'] })
    await decide(models, input, undefined, new AbortController().signal, trace(), outputs())
  }
  expect(menus[0]).not.toContain('searchWeb')
  expect(menus[0]).not.toContain('enterText')
  expect(menus[1]).toEqual(expect.arrayContaining(['enterText', 'key', 'searchWeb']))
})

it('normalizes key chords for execution and deduplication without changing dictated text', async () => {
  for (const [name, args, expected] of [
    ['key', { target: 'Return' }, 'k return'],
    ['key', { target: 'Cmd+Shift+T' }, 'k cmd+shift+t'],
    ['enterText', { field: 'e7', text: 'Return to Oslo' }, 't@e7 Return to Oslo']
  ] as const) {
    const out = outputs()
    const models = gateModels(gate, async () => new Response(packet({
      name, arguments: JSON.stringify(args)
    }) + end), [])
    const input = JSON.stringify({ final: true, window: 'e7 textfield "Search"', said: ['Searching now.'] })
    await decide(models, input, undefined, new AbortController().signal, trace(), out)
    expect(out.tool).toHaveBeenCalledExactlyOnceWith(expected)
  }
})

it.each([
  ['read', 'Show me Mail', { target: 'Mail' }, 'read Mail'],
  ['open', 'Open key note', { target: 'Keynote' }, 'open Keynote'],
  ['visit', 'Visit the pier site', { url: 'pier.test', browser: '', newTab: true }, 'urlNew pier.test'],
  ['searchWeb', 'Search for pine trees', { query: 'pine trees', browser: '', newTab: false }, 'searchHere pine trees']
] as const)('releases the first partial %s even without matching metadata', async (name, words, args, expected) => {
  for (const clause of [undefined, '', 'unrelated quote']) {
    const out = outputs()
    const models = gateModels(gate, async () => new Response(packet({
      name, arguments: JSON.stringify({ ...args, clause, say: 'On it.' })
    }) + end), ['Mail', 'Keynote'])
    await decide(models, JSON.stringify({ words, final: false }), undefined, new AbortController().signal, trace(), out)
    expect(out.tool).toHaveBeenCalledExactlyOnceWith(expected)
    expect(out.speech).toHaveBeenCalledTimes(1)
  }
})

it.each(['open', 'read', 'visit', 'searchWeb', 'window', 'overlay', 'respond', 'wait'])(
  'holds the entire risky request before forwarding a partial %s or its speech', async name => {
    const out = outputs()
    const models = gateModels(gate, async () => new Response(packet({
      name, arguments: JSON.stringify({ risk: true, clause: 'Mail', target: 'Mail', say: 'Preparing it now.' })
    }) + end), ['Mail'])
    await decide(models, JSON.stringify({ words: 'Send the brief from Mail', currentApp: 'Safari', final: false }),
      undefined, new AbortController().signal, trace(), out)
    expect(out.tool).toHaveBeenCalledExactlyOnceWith('hold risk')
    expect(out.speech).not.toHaveBeenCalled()
  }
)

it.each([undefined, null, 'false', 'true', 0, 1, false])('allows a partial launch unless risk is boolean true (%s)', async risk => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(packet({
    name: 'open', arguments: JSON.stringify({ risk, clause: 'Pages', target: 'Pages', say: 'Opening Pages.' })
  }) + end), ['Pages'])
  const decision = await decide(models, JSON.stringify({ words: 'Open Pages', final: false }),
    undefined, new AbortController().signal, trace(), out)
  expect(decision?.wait).toBe(false)
  expect(out.tool).toHaveBeenCalledExactlyOnceWith('open Pages')
  expect(out.speech).toHaveBeenCalledTimes(1)
})

it.each([
  ['click', { risk: true, target: 'e7' }],
  ['click', { risk: 'true', target: 'e7' }],
  ['enterText', { risk: true, field: 'e7', text: 'Message' }],
  ['enterText', { risk: false, field: 'e7', text: 'Message', sendInstruction: 'send' }]
] as const)('does not prepare a risky or malformed %s for reuse', async (name, args) => {
  const models = gateModels(gate, async () =>
    new Response(packet({ name, arguments: JSON.stringify(args) }) + end), ['Mail'])
  const input = JSON.stringify({ final: false, app: 'Mail', window: 'e7 textarea', toolsUsed: ['read Mail'] })
  const out = outputs()
  await decide(models, input, undefined, new AbortController().signal, trace(), out)
  expect(out.tool).not.toHaveBeenCalledWith(expect.stringMatching(/^prepare /))
  expect(out.speech).not.toHaveBeenCalled()
})

it('offers a tab or page during a browser launch without allowing arbitrary input', async () => {
  const menus: string[][] = []
  const models = gateModels(gate, async (_, init) => {
    menus.push(JSON.parse(JSON.parse(String(init?.body)).messages[1].content).allowed)
    return new Response(packet({ name: 'wait', arguments: '{}' }) + end)
  }, ['Safari', 'Notes'])
  for (const app of ['Safari', 'Notes']) {
    const input = JSON.stringify({ final: false, pending: 'open ' + app, currentApp: app })
    await decide(models, input, undefined, new AbortController().signal, trace(), outputs())
  }
  expect(menus[0]).toContain('visit')
  expect(menus[1]).not.toContain('visit')
  for (const name of ['enterText', 'click', 'key', 'submitPrompt']) expect(menus[0]).not.toContain(name)
})

it('reuses the warm prefix and session across decisions, preempting idle work without waiting', async () => {
  const calls: { body: any; signal: AbortSignal; session: string | null }[] = []
  let resume!: () => void
  const models = gateModels(gate, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    calls.push({ body, signal: init!.signal!, session: new Headers(init?.headers).get('X-Session-Id') })
    if (body.max_tokens === 1) {
      // Simulate a transport that does not settle immediately on abort.
      await new Promise<void>(resolve => { resume = resolve })
      return new Response(end)
    }
    return new Response(packet(answer) + end)
  }, ['Notes'])
  const memory = { history: ['Planning a trip'], earlier: [{ words: 'Check the date.' }], recent: [] }
  const warm = models[0]!.warm!(memory)
  await models[0]!.warm!(memory)
  expect(calls).toHaveLength(1)
  const input = JSON.stringify({ time: 'now', final: true, words: 'Hi', ...memory })
  await decide(models, input, undefined, new AbortController().signal, trace(), outputs())
  expect(calls).toHaveLength(2)
  const [idle, live] = calls
  expect(idle!.signal.aborted).toBe(true)
  expect(idle!.session).toBeTruthy()
  expect(live!.session).toBe(idle!.session)
  expect(live!.body.messages[0]).toEqual(idle!.body.messages[0])
  const content = live!.body.messages[1].content
  expect(content.startsWith(idle!.body.messages[1].content.slice(0, -1))).toBe(true)
  expect(Object.keys(JSON.parse(content)).slice(-2)).toEqual(['allowed', 'words'])
  resume()
  await warm
})

it('does not warm during a real decision and dispatches once before trailing speech, with numeric timings', async () => {
  vi.useFakeTimers()
  const out = outputs()
  const rows: string[] = []
  const timing = new LiveTrace(randomUUID(), 'none', line => rows.push(line))
  const request = vi.fn(async () => new Response(new ReadableStream({
    start(controller) {
      const send = (s: string) => controller.enqueue(new TextEncoder().encode(s))
      setTimeout(() => send(chunk('{"open":{"target":"Not')), 300)
      setTimeout(() => send(chunk('es","left":"","last":true},"say":"Ope')), 420)
      setTimeout(() => {
        send(chunk('ning Notes."}'))
        send('data: {"usage":{"prompt_tokens":4200,"prompt_tokens_details":{"cached_tokens":4000}}}\n\ndata: [DONE]\n\n')
        controller.close()
      }, 850)
    }
  })))
  const models = gateModels(gate, request, ['Notes'])
  const decision = decide(models, '{"final":true}', undefined, new AbortController().signal, timing, out)
  await vi.advanceTimersByTimeAsync(419)
  await models[0]!.warm!({})
  expect(request).toHaveBeenCalledTimes(1)
  expect(out.tool).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(out.tool).toHaveBeenCalledExactlyOnceWith('open Notes')
  expect(out.speech).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(430)
  expect((await decision)?.complete).toBe(true)
  expect(out.tool).toHaveBeenCalledTimes(1)
  expect(out.speech).toHaveBeenCalledExactlyOnceWith('Opening Notes.')
  expect(rows.map(r => [r.split(' ')[3], Number(r.split(' ')[5])]).filter(([k]) => k !== 'first_token' && k !== 'model_request'))
    .toEqual([['first_token_ms', 300], ['decision_ms', 420], ['prompt_tokens', 4200], ['cached_tokens', 4000]])
  expect(rows.join(' ')).not.toContain('Notes')
})

it.each([
  ['open', { final: false }, '{"target":"Notes",', '"risk":true},"say":"Opening."}', 'hold risk'],
  ['open', { final: true, project: true }, '{"target":"Notes","last":true},"say":"Open', 'ing."}', undefined],
  ['open', { final: true, plan: true }, '{"target":"Notes","last":true},"say":"Open', 'ing."}', undefined],
  ['click', { final: false, window: 'e1 button' }, '{"risk":false,"target":"e1","last":true},"say":"Cli', 'cking."}', undefined],
  ['enterText', { final: false, window: 'e1 textarea' }, '{"risk":false,"field":"e1","text":"Hello"},"say":"Typ', 'ing."}', undefined],
  ['draw', { final: true }, '{"target":"M200 100L300 400"},"say":"Dra', 'wing."}', undefined]
] as const)('checks late flags and disallowed streamed %s for %j', async (name, state, a, b, expected) => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(
    chunk('{"' + name + '":' + a) + chunk(b) + end), ['Notes'])
  await decide(models, JSON.stringify(state), undefined, new AbortController().signal, trace(), out)
  expect(out.tool.mock.calls).toEqual(expected ? [[expected]] : [])
  expect(out.speech).not.toHaveBeenCalled()
})

it('keeps embedded braces, escaped quotes and tool names inside their original fields', async () => {
  const out = outputs()
  const text = 'sample } {"key":{"target":"return"}}'
  const wire = JSON.stringify({ enterText: { field: 'e7', text }, say: 'A brace } goes here.' })
  const stream = [...wire].map(chunk).join('')
  const models = gateModels(gate, async () => new Response(stream + end), [])
  await decide(models, '{"final":true,"window":"e7 textarea"}', undefined, new AbortController().signal, trace(), out)
  expect(out.tool).toHaveBeenCalledExactlyOnceWith('t@e7 ' + text)
  expect(out.speech).toHaveBeenCalledExactlyOnceWith('A brace } goes here.')
})

it('accepts a direct sentence only for allowed spoken answers', async () => {
  for (const [name, final] of [['answer', true], ['answer', false], ['open', true]] as const) {
    const out = outputs()
    const models = gateModels(gate, async () => new Response(chunk(JSON.stringify({ [name]: 'Notes' })) + end), ['Notes'])
    await decide(models, JSON.stringify({ final }), undefined, new AbortController().signal, trace(), out)
    expect(out.tool).not.toHaveBeenCalled()
    expect(out.speech.mock.calls).toEqual(name === 'answer' && final ? [['Notes']] : [])
  }
})

it.each([
  [{ final: true, project: true }, 'open', { target: 'Mail' }],
  [{ final: true, plan: true }, 'click', { target: 'e7' }],
  [{ final: true, restriction: 'No more tools' }, 'handoff', {}],
  [{ final: true, window: 'e2 button "File"', toolsUsed: ['readForOverlay'] }, 'key', { target: 'return' }],
  [{ final: true }, 'enterText', { field: '', text: 'Peaches' }],
  [{ final: true }, 'draw', { target: 'M100 100L200 200' }]
] as const)('also rejects forbidden native retry commands for %j', async (state, name, args) => {
  const out = outputs()
  const models = gateModels(gate, async () => nativeReply(name, { ...args, say: 'No.' }), ['Mail'])
  const decision = await decide(models, JSON.stringify(state), undefined, new AbortController().signal, trace(), out, undefined, true)
  expect(decision).toBeUndefined()
  expect(out.tool).not.toHaveBeenCalled()
  expect(out.speech).not.toHaveBeenCalled()
})

it('does not interpret text as a command on a constrained retry', async () => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(chunk('{"open":{"target":"Mail"}}') + end), ['Mail'])
  await decide(models, '{"final":true}', undefined, new AbortController().signal, trace(), out, undefined, true)
  expect(out.tool).not.toHaveBeenCalled()
  expect(out.speech).not.toHaveBeenCalled()
})

it('distinguishes an actual browser launch from a mention, failed step or a later app', async () => {
  const inputs: { previousBrowser?: string; lastBrowser?: string; lastTwoApps?: unknown }[] = []
  const models = gateModels(gate, async (_, init) => {
    inputs.push(JSON.parse(JSON.parse(String(init?.body)).messages[1].content))
    return new Response(packet(answer) + end)
  }, ['Safari', 'Notes', 'Google Chrome'])
  const history = [{ words: 'Check the timetable in Safari', steps: ['ok: Opened Safari'] }]
  for (const prior of [
    { history }, { history, recent: [{ app: 'Notes' }] }, { recent: [{ app: 'Google Chrome' }] },
    { history: [{ words: 'Opened Safari', steps: ['failed: Opened Safari'] }] },
    { history, plan: true }, { history, dispatched: ['Opened Notes'] },
    { history: [...history, { words: 'Open Notes', steps: ['ok: Opened Notes', 'ok: Opened Notes'] }] }
  ]) {
    const input = JSON.stringify({ ...prior, final: true, words: 'Show me departures there' })
    await decide(models, input, undefined, new AbortController().signal, trace(), outputs())
  }
  expect(inputs.map(s => s.previousBrowser)).toEqual(['Safari', undefined, 'Google Chrome', undefined, undefined, undefined, undefined])
  expect(inputs.at(-1)?.lastTwoApps).toEqual({ previous: 'Safari', latest: 'Notes' })
  // The subject keeps its browser when another app was opened since.
  expect(inputs.map(s => s.lastBrowser)).toEqual([undefined, 'Safari', undefined, undefined, undefined, undefined, 'Safari'])
})

it.each([
  ['Can you try dinner recipes instead?', 'previous', 'Safari'],
  ['Can you try dinner recipes instead?', 'Google Chrome', 'Safari'],
  ['Can you try dinner recipes in Chrome instead?', 'Google Chrome', 'Google Chrome'],
  ['Search for tomorrow’s weather.', '', '']
])('keeps the previous browser for %s when browser is %j', async (words, browser, expected) => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(packet({
    name: 'searchWeb', arguments: JSON.stringify({ query: 'dinner recipes', browser, newTab: true })
  }) + end), ['Safari', 'Google Chrome'])
  const input = {
    final: true, words, browser: 'Google Chrome', currentApp: 'Google Chrome',
    history: [{ words: 'Find lunch recipes in Safari', steps: ['ok: Opened Safari'] }]
  }
  await decide(models, JSON.stringify(input), undefined, new AbortController().signal, trace(), out)
  expect(out.tool).toHaveBeenCalledExactlyOnceWith('searchNew dinner recipes' + (expected ? '|' + expected : ''))
})

it.each([
  ['Open pier.test.', false, 'urlHere pier.test'],
  ['Open pier.test in this tab.', false, 'urlHere pier.test'],
  ['Open pier.test in a new tab.', true, 'urlNew pier.test']
])('uses the selected tab operation for %j', async (words, newTab, expected) => {
  const out = outputs()
  const models = gateModels(gate, async () => gateReply('visit', {
    url: 'pier.test', browser: '', left: '', newTab
  }), ['Google Chrome'])
  await decide(models, JSON.stringify({ words, final: true }), undefined, new AbortController().signal, trace(), out)
  expect(out.tool).toHaveBeenCalledExactlyOnceWith(expected)
})

it('keeps looking in an app when launching it only makes the follow-up possible', async () => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(packet({
    name: 'open', arguments: '{"target":"Contacts","left":"","last":true}'
  }) + end), ['Contacts'])
  const input = { final: true, words: 'Look up Mia’s work number.', history: [{ words: 'Open Contacts', steps: ['ok: Opened Contacts'] }] }
  const decision = await decide(models, JSON.stringify(input), undefined, new AbortController().signal, trace(), out)
  expect(out.tool).toHaveBeenCalledExactlyOnceWith('open Contacts')
  expect(decision?.more).toBe(true)
})

it.each([
  [{ scroll: { lines: -12, viewportOnly: true } }, true, ['s -12']],
  [{ scroll: { target: 12, viewportOnly: true } }, true, ['s 12']],
  [{ scroll: { target: 'down a bit' } }, true, []],
  [{ report: { stuck: true }, say: 'I will look for that next.' }, true, ['handoff']],
  [{ report: { stuck: true }, say: 'It did not open.' }, false, []],
  [{ report: { stuck: false }, say: 'The results are up.' }, true, []],
  [{ report: { stuck: false, wants: 'found' }, say: 'The page is open. It shows no price yet.' }, true, ['handoff The page is open. It shows no price yet.']],
  [{ report: { stuck: false, wants: 'found' }, say: 'The page is open. It shows no price yet.' }, false, []],
  // The step was all that was asked: nothing is passed on only when Helm saw it work.
  [{ report: { stuck: false, wants: 'shown' }, say: 'The search is up. It shows no price yet.' }, true, ['handoff The search is up. It shows no price yet.']]
])('reads %j with a chat model ready: %s', async (reply, passable, expected) => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(chunk(JSON.stringify(reply)) + end), [])
  await decide(models, JSON.stringify({ final: true, passable, words: 'Go on', said: ['On it.'], result: 'Submitted search.', dispatched: ['x'] }),
    undefined, new AbortController().signal, trace(), out)
  expect(out.tool.mock.calls.map((call: unknown[]) => call[0])).toEqual(expected)
})

it.each([
  // They can see it, whether or not anything was said before.
  ['shown', ['On it.'], [], []],
  ['shown', [], [], []],
  ['found', ['On it.'], ['handoff The page is open. It shows no list yet.'], []]
])('after a step that worked, a caller who wanted it %s with %j said', async (wants, said, tools, spoken) => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(chunk(JSON.stringify({ report: { stuck: false, wants }, say: 'The page is open. It shows no list yet.' })) + end), [])
  await decide(models, JSON.stringify({ final: true, passable: true, stepWorked: true, words: 'Go on', said, result: 'Opened the page.', dispatched: ['x'] }),
    undefined, new AbortController().signal, trace(), out)
  expect(out.tool.mock.calls.map((call: unknown[]) => call[0])).toEqual(tools)
  expect(out.speech.mock.calls.map((call: unknown[]) => call[0])).toEqual(spoken)
})

it('gives one order for what a request means, and no hint that says otherwise', async () => {
  const sent: { system: string; state: Record<string, string> }[] = []
  const models = gateModels(gate, async (_, init) => {
    const { messages } = JSON.parse(String(init?.body))
    sent.push({ system: messages[0].content, state: JSON.parse(messages[1].content) })
    return new Response(packet(answer) + end)
  }, ['Atlas', 'Mail', 'Safari'])
  const ask = (app: string, last: string) => decide(models, JSON.stringify({ final: true, words: 'Show my drafts.', currentApp: app,
    recent: [{ user: 'Open ' + last, app: last, actions: ['Opened ' + last] }], onScreen: { app, title: app, text: 'e3 link: Drafts' } }), undefined, new AbortController().signal, trace(), outputs())
  await ask('Mail', 'Mail')
  await ask('Mail', 'Atlas')
  await ask('Mail', 'Safari')
  expect(sent[0]!.system).toMatch(/what words name;.*if words point back to it; the window in front, if it shows it, does it or leads to it/)
  expect(sent[0]!.system).toContain('For reversible work, use a sensible default or search first.')
  expect(sent[0]!.system).not.toMatch(/Never guess from foreground|Never guess an app/)
  // It is open already: nothing may say to open it.
  expect(sent[0]!.state).not.toHaveProperty('inApp')
  expect(sent[1]!.state.inApp).toContain('If the window in front does not have it and Atlas')
  expect(sent[2]!.state.followUp).toContain('For an unrelated request that the foreground window answers')
})

it('keeps a request in the open app from its launch to its own search, and leaves the rest to the web', async () => {
  const hints: (string | undefined)[] = []
  const models = gateModels(gate, async (_, init) => {
    hints.push(JSON.parse(JSON.parse(String(init?.body)).messages[1].content).inApp)
    return new Response(packet(answer) + end)
  }, ['Atlas', 'Safari'])
  const ask = (state: object) => decide(models, JSON.stringify({ final: true, words: 'Find the harbour.', ...state }),
    undefined, new AbortController().signal, trace(), outputs())
  const recent = (app: string) => [{ user: 'Open ' + app, app, actions: ['Opened ' + app] }]
  const step = (window: string, ...toolsUsed: string[]) =>
    ({ recent: recent('Atlas'), currentApp: 'Atlas', app: 'Atlas', window, toolsUsed: ['open Atlas', ...toolsUsed], dispatched: ['Opened Atlas'], completed: ['Opened Atlas'] })
  await ask({ recent: recent('Atlas') })
  await ask(step('e4 textfield "Search" = ""'))
  await ask(step('Text is unavailable in Atlas.'))
  await ask(step('Text is unavailable in Atlas.', 'k cmd+f'))
  await ask(step('e4 textfield "Search" = "harbour"', 't@e4 harbour'))
  expect(hints[0]).toContain('The caller last used Atlas.')
  expect(hints[1]).toContain('Use enterText in its search field.')
  expect(hints[2]).toContain('use key cmd+f with last=false')
  expect(hints[3]).toContain('use enterText with an empty field')
  expect(hints[4]).toContain('use key return now')

  hints.length = 0
  await ask({})
  await ask({ recent: recent('Safari') })
  await ask({ recent: recent('Atlas'), final: false })
  await ask(step('e4 textfield "Search" = "harbour"', 't@e4 harbour', 'k return'))
  await ask({ ...step('e4 textfield "Address"'), app: 'Safari', toolsUsed: ['open Safari'], recent: recent('Safari') })
  // Opened for this request, perhaps as one of several windows.
  await ask({ ...step('e4 textfield "Search" = ""'), recent: undefined })
  await ask({ ...step('e4 textfield "Search" = ""'), recent: recent('Safari') })
  expect(hints).toEqual(Array(7).fill(undefined))
})

it.each([
  ['answer', {}, 'I can’t read the page from here. Please paste the text.', undefined, ['handoff I can’t read the page from here. Please paste the text.'], ''],
  ['answer', {}, 'Lisbon is the capital. It is on the coast.', undefined, [], 'Lisbon is the capital. It is on the coast.'],
  ['clarify', {}, 'Could you paste the article text?', undefined, ['handoff Could you paste the article text?'], ''],
  ['clarify', {}, 'Who should I send it to?', undefined, [], 'Who should I send it to?'],
  // Its model knows what it picked. This call may not.
  ['clarify', {}, 'Which phone did you choose?', 'running', ['handoff'], ''],
  ['clarify', {}, 'Which phone did you choose?', 'finished', [], 'Which phone did you choose?'],
  ['answer', { changesJob: true }, 'Right, only shops near you.', 'running', ['handoff'], 'Right, only shops near you.'],
  ['answer', { changesJob: true }, 'The chat model is already on that.', 'running', ['handoff'], ''],
  ['answer', {}, 'It is still comparing the phones.', 'running', [], 'It is still comparing the phones.'],
  ['handoff', {}, 'I’ll have the chat model compare them.', undefined, ['handoff'], ''],
  ['handoff', {}, 'I’ll compare a few and tell you.', undefined, ['handoff'], 'I’ll compare a few and tell you.']
])('ends a job that is not done by passing it on: %s %j %j, work %s', async (name, data, say, state, expected, spoken) => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(chunk(JSON.stringify({ [name]: data, say })) + end), [])
  await decide(models, JSON.stringify({ final: true, passable: true, words: 'Go on', ...state && { jobs: [{ id: 1, state }] } }),
    undefined, new AbortController().signal, trace(), out)
  expect(out.tool.mock.calls.map((call: unknown[]) => call[0])).toEqual(expected)
  expect(out.speech.mock.calls[0]?.[0] ?? '').toBe(spoken)
})

it.each([
  ['Open their website', [{ words: 'Open Notes' }], { open: { target: 'Safari', last: false } }, [], 'Who do you mean?'],
  ['Open their website', undefined, { visit: { url: '', browser: 'Safari', newTab: true } }, [], 'Who do you mean?'],
  ['Open Safari and write to her', [{ words: 'Open Notes' }], { open: { target: 'Safari', last: false } }, ['open Safari'], ''],
  ['Open their website', [{ words: 'Find the Blue Door bakery' }], { open: { target: 'Safari', last: false } }, ['open Safari'], ''],
  ['Open the browser', [{ words: 'Open Notes' }], { open: { target: 'Safari', last: false } }, ['open Safari'], ''],
  ['Open the Danubiana museum\'s website, I need their opening page', [{ words: 'Open Notes' }], { open: { target: 'Safari', last: false } }, ['open Safari'], ''],
  ['Find a bakery and show me their menu', undefined, { open: { target: 'Safari', last: false } }, ['open Safari'], ''],
  ['I\'d like to write to Petra, open her page', undefined, { open: { target: 'Safari', last: false } }, ['open Safari'], ''],
  ['So can you open the tab with their prices', undefined, { open: { target: 'Safari', last: false } }, [], 'Who do you mean?'],
  ['In Notes I want their website', undefined, { open: { target: 'Safari', last: false } }, [], 'Who do you mean?'],
  ['Open their website, the Blue Door bakery', undefined, { searchWeb: { query: 'Blue Door bakery', browser: 'Safari', newTab: true } }, ['searchNew Blue Door bakery|Safari'], '']
])('asks who is meant before opening anything: %s after %j', async (words, history, reply, expected, spoken) => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(chunk(JSON.stringify(reply)) + end), ['Safari', 'Notes'])
  await decide(models, JSON.stringify({ final: true, passable: true, words, history }), undefined, new AbortController().signal, trace(), out)
  expect(out.tool.mock.calls.map((call: unknown[]) => call[0])).toEqual(expected)
  expect(out.speech.mock.calls[0]?.[0] ?? '').toBe(spoken)
})

it('knows about things without a name for as long as something can see, also after a step and while the user talks', async () => {
  const sent: string[] = []
  const models = gateModels(gate, async (_, init) => {
    sent.push(JSON.parse(String(init?.body)).messages[1].content)
    return new Response(chunk('{"pick":{"what":"the dog","beside":"","do":"open","last":true}}') + end)
  }, ['Parlour'])
  const onScreen = { app: 'Parlour', title: 'pets', text: 'look at him' }, window = 'Parlour · window "pets"\ne1 text "look at him"'
  const ask = async (state: object) => {
    const out = outputs()
    await decide(models, JSON.stringify({ words: 'Open the picture of the dog', ...state }), undefined, new AbortController().signal, trace(), out)
    return [sent.at(-1)!.includes('"byLook":'), out.tool.mock.calls.some((c: unknown[]) => c[0] === 'pick open|the dog')]
  }
  for (const final of [true, false]) {
    expect(await ask({ final, eyes: true, onScreen })).toEqual([true, true])
    expect(await ask({ final, eyes: true, app: 'Parlour', window, dispatched: ['Opened Parlour'] })).toEqual([true, true])
  }
  expect(await ask({ final: false, onScreen })).toEqual([false, false])
  expect(await ask({ final: false, eyes: true, onScreen: { app: 'Parlour', private: true } })).toEqual([false, false])
})

it('never counts the app in front as opened while the user is still talking', async () => {
  const models = gateModels(gate, async () => new Response(chunk('{"open":{"target":"Parlour","last":false}}') + end), ['Parlour', 'Notes'])
  const ask = async (words: string, app: string) => {
    const out = outputs()
    await decide(models, JSON.stringify({ words, final: false, onScreen: { app, title: '', text: 'hi' } }), undefined, new AbortController().signal, trace(), out)
    return out.tool.mock.calls.map((c: unknown[]) => c[0])
  }
  expect(await ask('open the last picture', 'Parlour')).not.toContain('open Parlour')
  expect(await ask('open Parlour and the last', 'Parlour')).toContain('open Parlour')
  expect(await ask('open my chats and the last', 'Notes')).toContain('open Parlour')
})

it.each([
  ['In Notes go into Personal, then open Reading journal.', 'Notes', 'Notes', 'readHere Notes'],
  ['In Chrome, go to Files.', 'Google Chrome', 'Chrome', 'readHere Google Chrome'],
  ['In Chrome, open Chrome.', 'Google Chrome', 'Google Chrome', 'open Google Chrome'],
  ['Open Notes and go into Personal.', 'Notes', 'Notes', 'open Notes'],
  ['In Notes, open Notes.', 'Notes', 'Notes', 'open Notes'],
  ['In Notes, open Safari.', 'Notes', 'Safari', 'open Safari']
])('uses the foreground window as the location for %s', async (words, app, proposal, expected) => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(chunk(JSON.stringify({ open: { target: proposal, last: false } })) + end),
    ['Notes', 'Google Chrome', 'Safari'])
  await decide(models, JSON.stringify({ words, final: true, onScreen: { app, title: app, text: 'e1 button: Personal' } }),
    undefined, new AbortController().signal, trace(), out)
  expect(out.tool.mock.calls.map((call: unknown[]) => call[0])).toEqual([expected])
})

it('tells the decision to use known inputs before choosing tools for a follow-up', async () => {
  let prompt: Record<string, unknown> = {}
  const models = gateModels(gate, async (_, init) => {
    prompt = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content)
    return gateReply('answer', { say: '19.7 million altogether.' })
  }, ['Google Chrome'])
  const out = outputs()
  await decide(models, JSON.stringify({
    final: true, passable: true, words: 'Add them up.',
    history: [{ words: 'Look up both populations in Chrome', reply: 'Austria has 9.2 million and Hungary has 10.5 million.', steps: ['Opened Google Chrome'] }]
  }), undefined, new AbortController().signal, trace(), out)
  expect(prompt.knownFacts).toContain('For a question, answer directly when the conversation supplies every input')
  expect(prompt.knownFacts).toContain('For an action, use the known facts to identify the target')
  expect(out.tool).not.toHaveBeenCalled()
  expect(out.speech).toHaveBeenCalledWith('19.7 million altogether.')
})

it('asks for only missing facts and offers the same guidance for earlier replies and finished work', async () => {
  let input: Record<string, unknown> = {}
  const models = gateModels(gate, async (_, init) => {
    input = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content)
    return gateReply('handoff')
  }, ['Notes'])
  const ask = async (state: object) => {
    await decide(models, JSON.stringify({ final: true, passable: true, words: 'Swap the lunch and redo the costs.', ...state }),
      undefined, new AbortController().signal, trace(), outputs())
    return input.knownFacts
  }
  const plan = 'Museum 32 €, lunch 44 €.'
  for (const state of [{ history: [{ words: 'Plan it', reply: plan }] }, { recent: [{ words: 'Plan it', said: [plan] }] },
    { jobs: [{ id: '1', request: 'Plan it', state: 'done', result: plan }] }])
    expect(await ask(state)).toContain('look up only what is missing')
  expect(await ask({})).toBeUndefined()
  expect(await ask({ history: [{ reply: plan }], dispatched: ['Opened Notes'] })).toBeUndefined()
})

it('asks the user itself while it only watches a window', async () => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(chunk(JSON.stringify({ clarify: {}, say: 'Which file do you mean?' })) + end), [])
  const ask = (job: object) => decide(models, JSON.stringify({ final: true, passable: true, words: 'Open the other file', jobs: [{ id: 1, state: 'running', ...job }] }),
    undefined, new AbortController().signal, trace(), out)
  await ask({ watching: 'the build in Terminal' })
  expect(out.speech.mock.calls[0]?.[0]).toBe('Which file do you mean?')
  expect(out.tool).not.toHaveBeenCalled()
  await ask({})
  expect(out.tool.mock.calls.map((call: unknown[]) => call[0])).toEqual(['handoff'])
})

it.each([
  ['searchWeb', 'Could you draw on my, uh, screen a calculation? Uh-', true, 'retryHere'],
  ['canvas', 'Draw a soccer ball.', true, 'retryHere'],
  ['searchWeb', 'Could you draw on my, uh, screen a', false, undefined],
  ['canvas', 'Draw a cat on a paint website.', true, 'url https://jspaint.app/']
])('opens no page for a drawing that belongs on their screen: %s for %s', async (name, words, final, line) => {
  const models = gateModels(gate, async () => new Response(chunk(JSON.stringify({ [name]: name === 'canvas' ? { target: '' } : { query: 'calculation', browser: '', newTab: true }, say: 'On it.' })) + end), ['Safari'])
  const out = outputs()
  await decide(models, JSON.stringify({ final, passable: final, words }), undefined, new AbortController().signal, trace(), out)
  if (line) expect(out.tool).toHaveBeenCalledWith(line)
  else expect(out.tool).not.toHaveBeenCalled()
})

it('asks once more with only the screen, a question or the chat left to choose from', async () => {
  let sent = ''
  const models = gateModels(gate, async (_, init) => {
    sent = JSON.parse(String(init?.body)).messages[1].content
    return new Response(chunk('{"clarify":{},"say":"Which calculation?"}') + end)
  }, ['Safari'])
  await decide(models, JSON.stringify({ final: true, passable: true, words: 'Draw a calculation on my screen', result: hereRetry }), undefined, new AbortController().signal, trace(), outputs())
  expect(JSON.parse(sent).allowed).toEqual(['show', 'clarify', 'handoff'])
})

const euros = { words: 'What’s 20% of 3.9 billion euros?', said: ['20% of 3.9 billion euros is 780 million euros.'] }
it('waits instead of opening a paint site when a partial asks to draw the previous answer', async () => {
  const models = gateModels(gate, async () => new Response(chunk('{"canvas":{"target":""}}') + end), ['Safari'])
  const out = outputs()
  const result = await decide(models, JSON.stringify({ final: false, passable: false, words: 'Could you sketch that', recent: [euros] }),
    undefined, new AbortController().signal, trace(), out)
  expect(result?.wait).toBe(true)
  expect(out.tool).not.toHaveBeenCalled()
})

it.each([
  ['Yeah. Could you draw it from-- for me on screen?', euros, 'retryAnswer'],
  ['Put that on my screen, please.', euros, 'retryAnswer'],
  ['Sketch that for me.', { words: 'How tall is it?', said: ['The tower is 330 metres tall.'] }, 'retryAnswer'],
  // Nothing to point at: a question is right.
  ['Could you draw it for me on screen?', undefined, 'asks'],
  ['Could you draw it for me on screen?', { words: 'Hi', said: ['What can I do for you today?'] }, 'asks'],
  ['Could you draw it for me on screen?', { words: 'Open Notes', said: ['Done.'] }, 'asks'],
  // Something else is missing than the subject.
  ['Put that in my notes.', euros, 'asks'],
  ['Draw a circle around it.', euros, 'asks']
])('never asks what "it" is right after an answer: %s', async (words, last, line) => {
  const models = gateModels(gate, async () => new Response(chunk('{"clarify":{},"say":"Sure, what should I draw for you?"}') + end), ['Notes'])
  const out = outputs()
  await decide(models, JSON.stringify({ final: true, passable: true, words, recent: last ? [last] : [] }), undefined, new AbortController().signal, trace(), out)
  if (line === 'retryAnswer') {
    expect(out.tool).toHaveBeenCalledWith('retryAnswer')
    expect(out.speech).not.toHaveBeenCalled()
  } else expect(out.tool).not.toHaveBeenCalledWith('retryAnswer')
})
const balls = [{ name: 'small-ball', what: 'drawing "small ball"', where: 'top right' }, { name: 'big-ball', what: 'drawing "big ball"', where: 'middle, big' }]
it('keeps the overlay context separate from the app window behind it', async () => {
  const onScreen = { app: 'Safari', title: 'New Tab', text: 'New Tab' }
  const marksUp = upGuide(balls)
  const request = async (marks?: string) => {
    let sent = ''
    let system = ''
    const models = gateModels(gate, async (_, init) => {
      const { messages } = JSON.parse(String(init?.body))
      system = messages[0].content
      sent = messages[1].content
      return new Response(chunk('{"overlay":{"target":"place @small-ball center"}}') + end)
    }, ['Safari'])
    const out = outputs()
    await decide(models, JSON.stringify({ final: true, passable: true, words: 'The smaller drawing belongs in the middle.', onScreen, marksUp: marks }), undefined, new AbortController().signal, trace(), out)
    expect(out.tool).toHaveBeenCalledWith('place @small-ball center')
    return { body: JSON.parse(sent), system }
  }
  const appOnly = await request()
  const withMarks = await request(marksUp)
  expect(appOnly.body).not.toHaveProperty('marksUp')
  expect(appOnly.system).not.toContain('marksUp for existing marks')
  expect(withMarks.system).toContain('marksUp for existing marks, including feedback about their position, size or whether they should stay; the window in front')
  expect(withMarks.system).toContain('overlay{target} Edit existing marks in marksUp. For an edit of the only visible mark, use its name.')
  expect(withMarks.system).toContain('With two marks up, remove both with clear.')
  expect(appOnly.system).not.toContain('Edit existing marks in marksUp')
  expect(withMarks.body.onScreen).toEqual(onScreen)
  expect(withMarks.body.marksUp).toBe(marksUp)
  expect(withMarks.body.onScreenGuide).toBe(appOnly.body.onScreenGuide)
  expect(Object.keys(withMarks.body).slice(-3)).toEqual(['marksUp', 'allowed', 'words'])
})
it.each([
  ['That should sit quietly over to the side.', '{"overlay":{"target":"place @big-ball top-right"}}', 'place @big-ball top-right'],
  ['The one in the corner can go.', '{"overlay":{"target":"clear @small-ball"}}', 'clear @small-ball'],
  ['Remove both.', '{"overlay":{"target":"clear"}}', 'clear'],
  ['The illustration needs more room.', '{"overlay":{"target":"place @small-ball big"}}', 'place @small-ball big'],
  ['Open Notes.', '{"open":{"target":"Notes","last":true}}', 'open Notes']
])('dispatches the model’s chosen action while marks are up: %s %s', async (words, reply, line) => {
  const out = outputs()
  const models = gateModels(gate, async () => new Response(chunk(reply) + end), ['Safari', 'Notes'])
  await decide(models, JSON.stringify({ final: true, passable: true, words, app: 'Safari', marksUp: upGuide(balls) }), undefined, new AbortController().signal, trace(), out)
  expect(out.tool).toHaveBeenCalledWith(line)
})
it('keeps clarification and silence available while marks are up', async () => {
  const clarify = outputs()
  const state = { final: true, passable: true, app: 'Safari', marksUp: upGuide(balls) }
  const pick = (reply: string) => gateModels(gate, async () => new Response(chunk(reply) + end), ['Safari'])
  await decide(pick('{"clarify":{},"say":"Which illustration do you mean?"}'),
    JSON.stringify({ ...state, words: 'The illustration needs more room.' }), undefined, new AbortController().signal, trace(), clarify)
  expect(clarify.speech).toHaveBeenCalledWith('Which illustration do you mean?')
  expect(clarify.tool).not.toHaveBeenCalled()
  const silent = outputs()
  const result = await decide(pick('{"staySilent":{}}'),
    JSON.stringify({ ...state, words: 'He said remove the small ball.' }), undefined, new AbortController().signal, trace(), silent)
  expect(result?.wait).toBe(true)
  expect(silent.speech).not.toHaveBeenCalled()
  expect(silent.tool).not.toHaveBeenCalled()
})
it('waits for complete words before changing what is beneath a visible mark', async () => {
  const marksUp = upGuide(balls.slice(1))
  expect(marksUp).toContain('One mark is on their screen')
  const run = async (input: object, reply: string) => {
    const out = outputs()
    const models = gateModels(gate, async () => new Response(chunk(reply) + end), ['Safari'])
    const result = await decide(models, JSON.stringify({ app: 'Safari', passable: true, ...input }),
      undefined, new AbortController().signal, trace(), out)
    return { out, result }
  }
  const scroll = '{"scroll":{"lines":-5,"viewportOnly":true,"last":true}}'
  const partial = { words: 'Shift it up', final: false }
  const ordinary = await run(partial, scroll)
  expect(ordinary.out.tool).toHaveBeenCalledWith('s -5')
  const withMark = await run({ ...partial, marksUp }, scroll)
  expect(withMark.result?.wait).toBe(true)
  expect(withMark.out.tool).not.toHaveBeenCalled()

  for (const action of [
    '{"open":{"target":"Notes","last":false}}',
    '{"find":{"target":"daily forecast","then":"open","last":false}}'
  ]) {
    const pending = await run({ words: 'Put the illustration', marksUp, final: false }, action)
    expect(pending.result?.wait).toBe(true)
    expect(pending.out.tool).not.toHaveBeenCalled()
  }

  const move = await run({ words: 'Shift it up to the right corner.', marksUp, final: true },
    '{"overlay":{"target":"place @big-ball top-right"}}')
  expect(move.out.tool).toHaveBeenCalledExactlyOnceWith('place @big-ball top-right')
  const explicitScroll = await run({ words: 'Scroll up in the Safari page.', marksUp, final: true }, scroll)
  expect(explicitScroll.out.tool).toHaveBeenCalledWith('s -5')
})
it('advertises the picture arguments on the first request that offers the tool', async () => {
  const prompts: string[] = []
  const models = gateModels(gate, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    const request = JSON.parse(body.messages[1].content)
    const catalogue: string = body.messages[0].content
    prompts.push(catalogue)
    if (!request.allowed.includes('picture')) return new Response(packet(answer) + end)
    const data = catalogue.includes('picture{target,last:boolean}')
      ? { target: 'grab window', last: true }
      : { steps: 'grab window' }
    return new Response(chunk(JSON.stringify({ picture: data })) + end)
  }, ['Safari'])
  const state = { final: true, passable: true, words: 'Take a screenshot of this window.', app: 'Safari' }
  const run = async (input: object) => {
    const out = outputs()
    await decide(models, JSON.stringify(input), undefined, new AbortController().signal, trace(), out)
    return out
  }
  await run({ ...state, words: 'Can you hear me?' })
  expect(prompts[0]).not.toContain('picture{')
  const out = await run({ ...state, pictures: 'Take a picture of the window.', marksUp: upGuide(balls) })
  expect(out.tool).toHaveBeenCalledExactlyOnceWith('grab window')
  expect(prompts[1]).toContain('picture{target,last:boolean}')
  expect(prompts[1]).toContain('Edit existing marks in marksUp')
})
it('the second look cannot ask either, and a page picked for "it" gets the same one', async () => {
  let sent = ''
  const pick = (reply: string) => gateModels(gate, async (_, init) => {
    sent = JSON.parse(String(init?.body)).messages[1].content
    return new Response(chunk(reply) + end)
  }, ['Safari'])
  const words = 'Could you draw it for me on screen?', state = { final: true, passable: true, words, recent: [euros] }
  const out = outputs()
  await decide(pick('{"show":{"style":"note","title":"","lines":["780 million euros"]},"say":"It’s up."}'), JSON.stringify({ ...state, result: answerRetry }), undefined, new AbortController().signal, trace(), out)
  expect(JSON.parse(sent).allowed).toEqual(['show', 'handoff'])
  const page = outputs()
  await decide(pick('{"canvas":{"target":""},"say":"On it."}'), JSON.stringify(state), undefined, new AbortController().signal, trace(), page)
  expect(page.tool).toHaveBeenCalledWith('retryAnswer')
  // 19.12.2026, the private gate: one of twelve opened Freeform for it, one passed it on.
  for (const reply of ['{"open":{"target":"Freeform"},"say":"Opening Freeform."}', '{"handoff":{},"say":"I’ll put it up and report back."}']) {
    const out = outputs()
    await decide(gateModels(gate, async () => new Response(chunk(reply) + end), ['Safari', 'Freeform']), JSON.stringify(state), undefined, new AbortController().signal, trace(), out)
    expect(out.tool).toHaveBeenCalledWith('retryAnswer')
    expect(out.speech).not.toHaveBeenCalled()
  }
  const second = outputs()
  await decide(pick('{"handoff":{},"say":"I’ll draw it."}'), JSON.stringify({ ...state, result: answerRetry }), undefined, new AbortController().signal, trace(), second)
  expect(second.tool).toHaveBeenCalledWith('handoff')
  const early = outputs()
  await decide(gateModels(gate, async () => new Response(chunk('{"open":{"target":"Freeform"}}') + end), ['Safari', 'Freeform']), JSON.stringify({ ...state, final: false, words: 'Could you draw it' }), undefined, new AbortController().signal, trace(), early)
  expect(early.tool).not.toHaveBeenCalledWith('open Freeform')
})
it.each([
  ['show me that on the screen', true], ['Could you put the result of that on my screen?', true], ['draw them', true], ['Now sketch it for me, please', true],
  ['draw a cat', false], ['What does it say on the screen?', false], ['draw it in Figma', false], ['Is that on my screen?', false], ['write it in the document', false]
])('tells words that point back from words that name something: %s', (words, yes) => expect(pointsBack(words)).toBe(yes))
