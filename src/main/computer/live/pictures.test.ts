import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { EngineEvent } from '@shared/engine'
import { GATE_MODEL_ID } from '@shared/providers'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from '../helper'
import { arrange } from '../overlay/handles'
import { OverlayLayer, type Drawing } from '../overlay/layer'
import { WindowView } from '../overlay/view'
import { ComputerService } from '../service'
import { Conversation } from './conversation'
import { gateReply } from './model-fixture'
import { gateModels } from './model'
import { parseOverlay } from './overlay'
import { parsePicture, pictureAgain, pictureAhead, pictureFirst, pictureLoose, pictureRequest } from './pictures'
import { parseTool, reversible } from './tools'
import { type ReflexBrain } from './provider'
import { LiveTrace } from './timing'

describe('the line', () => {
  it.each([
    ['grab e12 as weather | open Mail', [{ do: 'grab', what: { kind: 'part', id: 'e12' }, words: 'weather' }, { do: 'open', app: 'Mail' }]],
    ['grab exact e12 as heading', [{ do: 'grab', what: { kind: 'part', id: 'e12', exact: true }, words: 'heading' }]],
    ['grab window as notes in Notes', [{ do: 'grab', what: { kind: 'window' }, words: 'notes', app: 'Notes' }]],
    ['grab display 2 | save @it desktop', [{ do: 'grab', what: { kind: 'screen', display: 1 }, words: 'display 2' }, { do: 'save', names: ['it'], folder: 'desktop' }]],
    ['grab top-right as logo | copy @it', [{ do: 'grab', what: { kind: 'part', region: 'top-right' }, words: 'logo' }, { do: 'copy', names: ['it'] }]],
    ['paste @chart @notes into e45 | text Here | there\\nBye', [{ do: 'paste', names: ['chart', 'notes'], field: 'e45' }, { do: 'text', text: 'Here | there\nBye' }]],
    ['pin @weather over Google Chrome bottom-left small 50%', [{ do: 'pin', names: ['weather'], app: 'Google Chrome', to: { region: 'bottom-left', size: 'small', opacity: .5 } }]],
    ['pin @it', [{ do: 'pin', names: ['it'], to: {} }]],
    ['grab window in Terminal as shell | open Discord', [{ do: 'grab', what: { kind: 'window' }, words: 'shell', app: 'Terminal' }, { do: 'open', app: 'Discord' }]],
    ['grab e4 as plan in autumn', [{ do: 'grab', what: { kind: 'part', id: 'e4' }, words: 'plan', app: 'autumn' }]],
    ['grab box 50 0 50 100 as right half | copy @it', [{ do: 'grab', what: { kind: 'part', box: [50, 0, 50, 100] }, words: 'right half' }, { do: 'copy', names: ['it'] }]],
    ['pin @it over Xcode right-bottom', [{ do: 'pin', names: ['it'], app: 'Xcode', to: { region: 'bottom-right' } }]]
  ])('%s', (line, steps) => expect(parsePicture(line)).toEqual(steps))
  it.each(['grab', 'grab everything', 'grab e1 | c e2', 'paste e4', 'paste @a | open Mail | paste @a', 'grab window | text hi', 'pin @a Keynote', 'pin @a 5%', 'grab box 60 0 50 100', 'grab box 0 0 0 10',
    'save @a /etc', 'save @a', 'copy @a @b', 'grab e1 | ', 'grab e1 as a | t hello'])('refuses all of %s', line => expect(parsePicture(line)).toBeNull())
  it('one side keeps the height it has, for a pin and for a note', () => {
    const view = { width: 1000, height: 800 }
    const low = arrange([{ type: 'mark', shape: 'box', key: 'a', target: { percent: [4, 70, 20, 20] } }], { region: 'right' }, view)!
    expect(low[0]!.target).toEqual({ percent: [76, 70, 20, 20] })
    const note = arrange([{ type: 'caption', key: 'n', text: 'Hi', style: 'note', target: { region: 'top-right' } }], { region: 'bottom' }, view)!
    expect(note[0]!.target).toEqual({ region: 'bottom-right' })
    expect(parseOverlay('place @forecast right 100%')).toMatchObject({ name: 'forecast', place: { region: 'right', opacity: 1 } })
    expect(parseOverlay('place @forecast right | place @forecast 100%')).toEqual(parseOverlay('place @forecast right 100%'))
    expect(parseOverlay('place @forecast right | place @another 100%')).toBeNull()
    expect(parseOverlay('place @forecast right | place @forecast left')).toBeNull()
    expect(parseOverlay('place @forecast sideways')).toBeNull()
  })
  it('never runs on half a sentence and only opens installed apps', () => {
    const apps = { names: ['Mail', 'Notes'] }
    expect(reversible(parseTool('grab screen', apps)!)).toBe(false)
    expect(parseTool('grab window in notes | open mail', apps)).toMatchObject({ steps: [{ app: 'Notes' }, { app: 'Mail' }] })
    expect(parseTool('grab screen | open Evil', apps)).toBeUndefined()
  })
  it.each([
    ['Screenshot the weather in New York and put it into my email to Jessica.', true], ['Put the price table into the Slack chat with Dana.', true],
    ['The graph, into a new email.', true], ['Put that photo on top of the website so I can compare them.', true], ['Pin the cover in the middle, small.', true],
    ['Copy the top right of this.', true],
    ['Copy that graph for me.', true], ['Save this page as a picture.', true], ['Keep the recipe on top while I type.', true], ['Start over.', false], ['Copy the address.', false],
    ['Get the calendar window and lay it over Xcode in the corner.', true], ['Keep that table floating over my spreadsheet.', true],
    ['Open Notes.', false], ['What’s the weather?', false], ['Search for running shoes.', false], ['Play the newest video.', false]
  ])('hears a picture in %s', (words, yes) => expect(pictureRequest(words)).toBe(yes))
  it.each([['Screenshot the weather in', true], ['Could you grab that chart', true], ['Pin the forecast over', true], ['Take a picture of this', true],
    ['Open Notes and paste', false], ['Put the trip into', false], ['Find a pin for my jacket', false],
    ['Open the picture of the dog', false], ['Could you open the photo of the dog', false]
  ])('waits with other steps only when it is clear: %s', (words, yes) => expect(pictureAhead(words)).toBe(yes))
})

describe('where a picture still has to go', () => {
  const put = 'Screenshot the weather and put it into my email to Tom.'
  it.each<[string, string[], boolean]>([
    [put, [], false], [put, ['grab e1 as weather | open Mail'], true], [put, ['grab e1 as weather | open Mail', 'c e4', 'read', 'k cmd+n', 'scroll down', 'c e9', 'read'], true],
    [put, ['grab e1 as weather | open Mail', 'paste @it into e4'], false], ['Copy the top right of this.', ['grab top-right'], true],
    ['Copy the top right of this.', ['grab top-right | copy @it'], false], ['Take a picture of the map.', ['grab e2 as map'], false]
  ])('%s after %j', (words, steps, loose) => expect(pictureLoose(words, steps)).toBe(loose))
  it.each<[string, string[], string, boolean]>([
    // 19.12.2026, the private gate: the note was in Pages, then Pages itself was cut out and pasted too.
    ['Take a picture of this window and drop it in the Pages document.', ['grab window as notes | open Pages', 'paste @notes into e4'], 'grab window as pages | paste @it into e4', true],
    ['Take a picture of this window and drop it in the Pages document.', ['grab window as notes | open Pages', 'paste @notes into e4'], 'paste @it into e4', true],
    ['Screenshot both windows and put them into my note.', ['grab window | open Notes', 'paste @it into e4'], 'grab window in Safari', false],
    ['Put it in the mail and in my note.', ['paste @map into e4', 'open Notes'], 'paste @map into e9', false],
    ['Put the last two into the email.', ['paste @map into e4'], 'paste @chart into e4', false],
    [put, ['grab e1 as weather | open Mail'], 'paste @weather into e4', false]
  ])('once it is placed: %s %j %s', (words, steps, next, again) => expect(pictureAgain(words, steps, parsePicture(next)!)).toBe(again))
})

const id = 'chat'
let dir: string, fake: FakeComputer, service: ComputerService, scene: Drawing[], model: ReflexBrain | undefined, prompts: string[], events: EngineEvent[]
const app = (name: string) => fake.apps.find(a => a.name === name)!
const el = (name: string, label: string) => app(name).root.children!.flatMap(e => [e, ...e.children ?? []]).find(e => e.label === label)!
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'helm-pictures-'))
  fake = new FakeComputer()
  scene = []; prompts = []; events = []
  const helper = new InProcessHelper(fake)
  await helper.call('ping')
  service = new ComputerService({ helper, enabled: () => true, unavailable: () => null, shotsDir: dir, holdMs: 1, lingerMs: 1,
    self: { pid: 9999, bundleIds: ['com.helm'] }, emit: e => events.push(e), reflex: () => model, pictureFolders: { desktop: '/fake/Desktop' },
    overlays: new OverlayLayer({ dataDir: dir, enabled: () => true, paint: s => { scene = s }, source: new WindowView(helper, dir, undefined),
      observe: (_i, _p, fn) => { fn({ frame: { x: 360, y: 140, w: 640, h: 400 } }); return () => {} } }) })
})
afterEach(() => { service.onTurnEnd(id); service.overlays!.clearAll(); rmSync(dir, { recursive: true, force: true }) })

describe('on a call', () => {
  const pick = (line: string, say = '') => ({ name: 'picture', args: { target: line, last: true, say } })
  function call(...replies: { name: string; args: Record<string, unknown> }[]) {
    const sent: Record<string, any>[] = [], said: string[] = []
    const voice = new Conversation(service, id, 'full', { say(line: string) { said.push(line); return said.length }, quiet() {}, activity() {}, emit() {} } as never,
      { names: fake.apps.map(a => a.name), browser: 'Safari' }, { working: () => false, cancel() {}, connected: () => true,
        models: () => gateModels({ baseUrl: 'https://gate.invalid', model: GATE_MODEL_ID, key: 'x' }, async (_, init) => {
          const state = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content)
          if (!state.words) return gateReply('wait')
          sent.push(state)
          const next = replies.shift() ?? { name: 'report', args: { stuck: false, wants: 'shown', say: 'Done.' } }
          return gateReply(next.name, next.args)
        }, fake.apps.map(a => a.name)) })
    voice.context({ chatId: id, access: 'full', history: [] } as never)
    const ask = async (text: string) => {
      voice.receive({ type: 'words', role: 'user', text, final: true })
      await vi.waitFor(() => expect((voice as unknown as { active: Set<unknown> }).active.size).toBe(0), { timeout: 4000, interval: 5 })
    }
    return { sent, said, voice, ask }
  }
  it('pins over an app and changes that pin later by name', async () => {
    const c = call(pick('grab window as letter in TextEdit | pin @it over Notes bottom-left 50%', 'It’s on Notes.'),
      { name: 'overlay', args: { target: 'place @letter top-right', last: true, say: '' } }, { name: 'overlay', args: { target: 'clear @letter', last: true, say: '' } })
    await c.ask('Pin the letter over Notes, bottom left, half see-through.')
    expect(c.sent[0]!.allowed).toContain('picture')
    expect(service.pictures!.held(id)[0]).toMatchObject({ name: 'letter', pinned: { app: 'Notes', opacity: .5, spot: 'bottom left' } })
    expect(scene.some(p => p.item.type === 'picture')).toBe(true)
    await c.ask('Move it to the top right.')
    expect(c.sent.find(s => /top right/.test(s.words))!.pictures).toContain('@letter = the window of TextEdit')
    expect(service.pictures!.held(id)[0]!.pinned!.spot).toBe('top right')
    await c.ask('Take it away again.')
    expect(scene.some(p => p.item.type === 'picture')).toBe(false)
    c.voice.dispose()
    await vi.waitFor(() => expect(fake.shelf.size).toBe(0))
  })
  it('reads the window while the user speaks, opens nothing yet, and the first decision has the IDs', async () => {
    fake.front = app('TextEdit')
    const c = call(pick('grab ' + el('TextEdit', 'Document').id + ' as letter | copy @it', 'Copied.'))
    c.voice.receive({ type: 'words', role: 'user', text: 'Screenshot the letter in my', final: false })
    await new Promise(r => setTimeout(r, 300))
    expect(c.sent).toHaveLength(0)
    await c.ask('Screenshot the letter in my window and copy it.')
    expect(c.sent[0]!.window).toContain(el('TextEdit', 'Document').id)
    expect(fake.clipboard).toMatchObject({ app: 'TextEdit' })
    // Nobody can see a copy.
    expect(c.said).toEqual(['Copied.'])
    c.voice.dispose()
  })
  it.each(['grab window as page', 'window'])('says why on a password page even with the short picture command %s', async target => {
    fake.front = app('Safari')
    const c = call(pick(target, 'Got it.'), pick('grab screen'))
    await c.ask('Screenshot this and send it to Tom.')
    expect(c.said).toEqual([expect.stringContaining('password')])
    expect(c.sent).toHaveLength(1)
    expect(fake.shelf.size).toBe(0)
    expect(events.some(e => e.type === 'live-speech' && e.turn)).toBe(false)
    c.voice.dispose()
  })
  it('keeps a loose picture held while asking for its unspecified destination', async () => {
    fake.front = app('TextEdit')
    const c = call(pick('grab window as letter'), { name: 'clarify', args: { say: 'Which document do you mean?' } })
    await c.ask('Screenshot the letter and put it into my document.')
    expect(c.sent[1]!.pictureLeft).toContain('NOT where')
    for (const tool of ['searchWeb', 'handoff', 'windows', 'answer', 'done']) expect(c.sent[1]!.allowed).not.toContain(tool)
    expect(c.sent[1]!.allowed).toEqual(expect.arrayContaining(['picture', 'open', 'click', 'clarify']))
    expect(service.pictures!.held(id)).toHaveLength(1)
    expect(el('Notes', 'Note').pictures).toBeUndefined()
    expect(c.said).toEqual(['Which document do you mean?'])
    c.voice.dispose()
  })
  it.each([
    ['Screenshot the other screen and send it to the group chat with Lea.', { name: 'clarify', args: { say: 'Which Lea?' } }, 'grab display 2 as other-screen'],
    ['Get the TextEdit window and lay it over Notes in the corner.', { name: 'windows', args: { target: 'TextEdit right', last: true, say: '' } }, 'grab window in TextEdit as letter | pin @it over Notes top-right']
  ])('takes the picture before it asks or moves a window: %s', async (words, first, picture) => {
    const c = call(first, pick(picture))
    await c.ask(words)
    expect(c.sent[1]!.result).toBe(pictureFirst)
    expect(service.pictures!.held(id)).toHaveLength(1)
    c.voice.dispose()
  })
  it('finishes in the explicitly named app with the held picture', async () => {
    fake.front = app('TextEdit')
    const c = call(pick('grab window as letter'))
    await c.ask('Screenshot this window and paste it into Notes.')
    expect(el('Notes', 'Note').pictures).toHaveLength(1)
    expect(service.pictures!.held(id)).toHaveLength(1)
    expect(c.sent).toHaveLength(0)
    c.voice.dispose()
  })
  it.each(['new', 'held'])('places a %s picture after opening a fresh draft and leaves it unsent', async source => {
    fake.front = app('TextEdit')
    const compose = { id: 'e9901', role: 'AXButton', label: 'New Message' }
    app('Mail').root.children!.push(compose)
    const one = fake.one.bind(fake)
    fake.one = async (...args: Parameters<FakeComputer['one']>) => {
      const result = await one(...args)
      const action = args[0]
      if (action.do === 'click' && 'id' in action && action.id === compose.id) el('Mail', 'To').value = ''
      return result
    }
    const c = source === 'held' ? call(pick('grab window as invoice')) : call()
    try {
      if (source === 'held') {
        await c.ask('Screenshot this window.')
        expect(service.pictures!.held(id)).toHaveLength(1)
        await c.ask('Put the same one into a new email and type invoice ready.')
      } else {
        await c.ask('Screenshot this window and paste it into a new email and type invoice ready.')
      }
      expect(service.pictures!.held(id)).toHaveLength(1)
      expect(fake.log.filter(entry => entry.do === 'click' && entry.id === compose.id)).toHaveLength(1)
      expect(el('Mail', 'To').value).toBe('')
      expect(el('Mail', 'Message').pictures).toHaveLength(1)
      expect(el('Mail', 'Message').value).toContain('invoice ready')
      expect(fake.log.some(entry => entry.sent)).toBe(false)
    } finally { c.voice.dispose() }
  })
  it.each([
    ['Take the chart beneath the water levels caption and paste it into Notes.', 'e701', [552, 252, 416, 216]],
    ['Cut out the card that says the ferry leaves at noon and paste it into Notes.', 'e703', [552, 502, 416, 176]],
    ['Take only the harbour headline and paste it into Notes.', 'exact e700', [560, 200, 420, 40]],
  ] as const)('shows the source in layout order and captures the chosen part: %s', async (words, target, rect) => {
    const source = fake.front = app('TextEdit')
    fake.windowFrames.set(source.pid * 10, [360, 140, 680, 600])
    source.root.children = [{ id: 'e705', role: 'AXGroup', frame: [555, 190, 450, 62], children: [
      { id: 'e700', role: 'AXStaticText', label: 'Harbour bulletin', frame: [560, 200, 420, 40] },
    ] },
      { id: 'e704', role: 'AXStaticText', label: 'Water levels this week', frame: [560, 240, 240, 20] },
      { id: 'e701', role: 'AXImage', frame: [560, 260, 400, 200] },
      { id: 'e702', role: 'AXGroup', frame: [560, 510, 400, 160], children: [
        { id: 'e703', role: 'AXStaticText', label: 'Ferry leaves at noon', frame: [580, 530, 180, 30] },
      ] }]
    const c = call(pick('grab ' + target + ' as excerpt'))
    await c.ask(words)
    expect(c.sent[0]!.pictures).toContain('A caption just above a block identifies the next image, table or group')
    expect(c.sent[0]!.window).toMatch(/e704 \w+ "Water levels this week"\ne701 image\ne702 group\n {2}e703/)
    expect(el('Notes', 'Note').pictures).toEqual([expect.objectContaining({ rect })])
    c.voice.dispose()
  })
  it('asks before grabbing when two visible conversations match the name', async () => {
    fake.front = app('TextEdit')
    app('Mail').root.children!.push({ id: 'e9901', role: 'AXRow', label: 'Dana Chen' },
      { id: 'e9902', role: 'AXRow', label: 'Dana Reed' })
    const c = call(pick('grab window as letter | open Mail'))
    const text = 'Put the screenshot into the Mail message to Dana.'
    c.voice.receive({ type: 'words', role: 'user', text, final: false })
    c.voice.receive({ type: 'still' })
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(c.said).toEqual([])
    expect(c.sent.every(state => !state.final && !state.allowed.includes('picture'))).toBe(true)
    expect(fake.shelf.size).toBe(0)
    await c.ask(text)
    expect(c.said).toEqual(['Which conversation with Dana do you mean?'])
    expect(c.sent.every(state => !state.final)).toBe(true)
    expect(fake.shelf.size).toBe(0)
    expect(fake.front.name).toBe('TextEdit')
    c.voice.dispose()
  })
  it('keeps a capture in Tinihero when the model adds an unsolicited clipboard copy', async () => {
    fake.front = app('TextEdit')
    const clipboard = fake.clipboard
    const c = call(pick('grab window as letter | copy @it'))
    await c.ask('Screenshot this window.')
    expect(service.pictures!.held(id)).toHaveLength(1)
    expect(fake.clipboard).toBe(clipboard)
    c.voice.dispose()
  })
  it('refuses to open a different app with a held capture', async () => {
    fake.front = app('TextEdit')
    const c = call(pick('grab window as letter | open Mail'))
    await c.ask('Screenshot the letter and put it into Notes.')
    expect(service.pictures!.held(id)).toHaveLength(1)
    expect(el('Mail', 'Message').pictures).toBeUndefined()
    expect(fake.log).not.toContainEqual(expect.objectContaining({ cmd: 'open', app: 'Mail' }))
    c.voice.dispose()
  })
  it('offers no pictures for anything else, and none on half a sentence', async () => {
    const c = call({ name: 'answer', args: { say: 'Hello.' } })
    await c.ask('Hello there.')
    expect(c.sent.every(s => !s.pictures && !s.allowed.includes('picture'))).toBe(true)
    c.voice.receive({ type: 'words', role: 'user', text: 'Screenshot the letter and', final: false })
    await new Promise(r => setTimeout(r, 300))
    expect(c.sent.slice(1).every(s => !s.allowed.includes('picture'))).toBe(true)
    c.voice.dispose()
  })
})
