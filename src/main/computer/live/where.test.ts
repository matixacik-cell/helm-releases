import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { expect, it, onTestFinished, vi } from 'vitest'
import { GATE_MODEL_ID } from '@shared/providers'
import { InProcessHelper } from '../helper'
import { ComputerService } from '../service'
import { Conversation } from './conversation'
import { asksWhere, onlyKind } from './ending'
import { gateModels } from './model'
import { gateReply } from './model-fixture'
import { type ReflexBrain } from './provider'
import { ReplayMac } from './replay-mac'
import { LiveTrace } from './timing'
// @ts-expect-error The replay desktop is plain JavaScript.
import { desktop, names } from './replay/desktop.mjs'

it.each([
  ['Which site or app?', 'Could you change my profile to my school one?'],
  ['Sure, in which app?', 'Switch to the month view.'],
  ['What website should I sign you out of?', 'Sign me out.'],
  ['Which web page do you mean?', 'Open the settings.']
])('knows "%s" for a question that the screen answers', (line, words) => expect(asksWhere(line, words)).toBe(true))

it.each([
  ['Which app do you want?', 'Open the app.'],
  ['Which site is it?', 'Open that site I like.'],
  ['Which profile, school or home?', 'Change my profile.'],
  ['Which dentist appointment, Tuesday or Thursday?', 'Move the dentist appointment.'],
  ['Who should I send it to?', 'Send it.'],
  ['That is the app you opened.', 'What is this?']
])('leaves "%s" alone', (line, words) => expect(asksWhere(line, words)).toBe(false))

const classes = { app: 'Google Chrome', title: 'Fernhill Classes', url: 'https://fernhillclasses.example/stream',
  items: ['heading Stream', 'button Account: mia@home.example', 'link Biology'] }

function call(replies: (string | ((state: any) => string))[], front = classes) {
  const actions: string[] = []
  const mac = desktop(ReplayMac, 0, (kind: string, detail: unknown) => { if (kind === 'action') actions.push(JSON.stringify(detail)); return {} })
  mac.show(front)
  const service = new ComputerService({ helper: new InProcessHelper(mac), enabled: () => true, unavailable: () => null,
    shotsDir: '', self: { pid: 9999, bundleIds: [] }, emit() {}, overlays: mac.overlays })
  const sent: any[] = [], said: string[] = []
  const models = gateModels({ baseUrl: 'https://gate.invalid', model: GATE_MODEL_ID, key: 'test' }, async (_, init) => {
    const body = JSON.parse(String(init?.body)), input = body.messages.at(-1).content
    const state = JSON.parse(input.slice(input.indexOf('{')))
    if (state.final) sent.push(state)
    const next = state.final ? replies.shift() ?? '{"done":{},"say":""}' : ''
    const content = typeof next === 'function' ? next(state) : next || '{"wait":{},"say":""}'
    if (body.tools) {
      const [name, args] = Object.entries(JSON.parse(content))[0] as [string, object]
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name, arguments: JSON.stringify({ ...args, say: JSON.parse(content).say ?? '' }) } }] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n')
    }
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  }, names)
  const out: any[] = []
  const voice = new Conversation(service, 'live', 'full', { emit: (e: any) => out.push(e), say: (text: string) => said.push(text), quiet() {}, activity() {} } as never,
    { names, browser: 'Google Chrome' }, { working: () => false, cancel() {}, connected: () => true, models: () => models })
  onTestFinished(() => { voice.dispose(); service.stopAll(); mac.close() })
  const say = async (text: string) => {
    voice.receive({ type: 'hearing', speechStart: Date.now() } as never)
    await sleep(200)
    voice.receive({ type: 'words', role: 'user', text, final: true } as never)
    await sleep(100)
    for (let i = 0; voice.busy && i < 60; i++) await sleep(50)
  }
  return { say, sent, said, actions, voice, mac, out }
}

it('looks at the page in front instead of asking which site', async () => {
  const f = call(['{"clarify":{},"say":"Which site or app?"}', '{"report":{},"say":"Your account menu is at the top."}'])
  await f.say('Could you change my profile to my school one?')
  expect(f.said.join(' ')).not.toMatch(/which site/i)
  expect(f.sent[0]).toMatchObject({ onScreen: { app: 'Google Chrome', title: 'Fernhill Classes' }, mac: { front: 'Google Chrome' } })
  expect(f.sent[1].here).toContain('Google Chrome')
  expect(f.sent[0].onScreen).not.toHaveProperty('pid')
  expect(f.sent[1].window).toContain('Account: mia@home.example')
})

const albums = { app: 'Photos', title: 'Albums', url: '', items: ['button Lake trip', 'button Garden'] }

it.each([
  ['Switch to the school account.', 'School account'],
  ['Use my work profile in here.', 'Work profile'],
  ['Open the maths class.', 'Maths class'],
  ['Show the school term dates.', 'Term dates'],
  ['Bring up the returns form.', 'Returns form'],
  ['Open the shop account settings.', 'Account settings'],
  ['Go to the delivery preferences.', 'Delivery preferences'],
  ['Open the registration form.', 'Registration form']
])('starts the requested spoken work in one breath: %s', async (words, label) => {
  const f = call([s => {
    const row = s.onScreen.text.split('\n').find((line: string) => line.endsWith(': ' + label))
    return JSON.stringify({ click: { target: row.split(' ')[0], basis: label, left: '' } })
  }], { ...classes, items: ['button ' + label] })
  await f.say(words)
  expect(f.actions.join()).toContain('click Google Chrome ' + label)
  expect(f.said.some(line => line.endsWith('?'))).toBe(false)
})

it.each(['No, just go.', 'The second one.'])('keeps the open spoken request after "%s"', async reply => {
  const f = call([
    '{"clarify":{},"say":"Which account, home or school?"}',
    s => {
      expect(s.words).toContain('Switch accounts in Fernhill Classes.')
      if (reply === 'The second one.') expect(s.words).toContain(reply)
      const row = s.onScreen.text.split('\n').find((line: string) => line.endsWith(': School account'))
      return JSON.stringify({ click: { target: row.split(' ')[0], basis: 'School account', left: '' } })
    }
  ], { ...classes, items: ['button Home account', 'button School account'] })
  await f.say('Switch accounts in Fernhill Classes.')
  expect(f.said).toContain('Which account, home or school?')
  await f.say(reply)
  expect(f.actions.join()).toContain('click Google Chrome School account')
})

it('looks at the app in front instead of opening it again and calling that done', async () => {
  const f = call(['{"open":{"target":"Photos","last":true},"say":"Opening the lake trip."}', '{"done":{},"say":""}'], albums)
  await f.say('Open the lake trip.')
  expect(f.actions).toEqual([])
  expect(f.sent[1].here).toContain('Photos')
  expect(f.sent[1].window).toContain('Lake trip')
})

it('clicks what the window in front shows in the first step, without another look', async () => {
  const f = call([(s: any) => `{"click":{"target":"${/(e\d+) button: Lake trip/.exec(s.onScreen.text)![1]}","last":true},"say":"Opening the lake trip."}`], albums)
  await f.say('Open the lake trip.')
  expect(f.sent[0].allowed).toEqual(expect.arrayContaining(['click', 'enterText']))
  expect(f.sent[0].onScreen).not.toHaveProperty('tree')
  expect(f.actions.join()).toContain('click Photos Lake trip')
  expect(f.sent).toHaveLength(1)
  // The user sees it open, so there is nothing to say.
  expect(f.said).toEqual([])
})

it('opens the place where a missing detail is chosen, looks there and only then asks', async () => {
  const f = call([(s: any) => `{"clarify":{"opens":"${/(e\d+) button: Account/.exec(s.onScreen.text)![1]}"}}`,
    '{"clarify":{},"say":"Which of the two, Mill Road or Hill Road?"}'])
  await f.say('Could you change my profile to my school one?')
  expect(f.sent[0].onScreenGuide).toContain('it comes before clarify')
  expect(f.actions.join()).toContain('click Google Chrome Account')
  expect(f.sent[1].window).toContain('Account')
  // This button opens nothing, so Live looks a little longer before it asks.
  expect(f.said.at(-1)).toBe('Which of the two, Mill Road or Hill Road?')
})

it('opens a message that is only text in its window, named by one word of it', async () => {
  const f = call([(s: any) => `{"click":{"target":"${/(e\d+) text: Mira/.exec(s.onScreen.text)![1]}","last":true}}`],
    { app: 'Messages', title: 'Messages', items: ['Jonas: are you home', 'Mira: sent you the keys'] } as never)
  await f.say('Open what Mira wrote.')
  expect(f.sent[0].onScreenGuide).toContain('when one row alone fits')
  expect(f.actions.join()).toContain('click Messages Mira')
  expect(f.said).toEqual([])
})

it.each([['Open the link.', 'link'], ['Could you press that button for me?', 'button'], ['Open the app', 'app']])('"%s" does not say which', (words, kind) =>
  expect(onlyKind(words, kind)).toBe(true))
it.each([['Open the link about bread.', 'link'], ['Press the second button.', 'button'], ['Switch to the jazz one.', 'button'], ['Press accept.', 'button']])('"%s" does', (words, kind) =>
  expect(onlyKind(words, kind)).toBe(false))

it('asks which one when there are several and the user did not say', async () => {
  const f = call([(s: any) => `{"click":{"target":"${/(e\d+) button: Lake trip/.exec(s.onScreen.text)![1]}","last":true},"say":"Pressing it."}`], albums)
  await f.say('Press the button.')
  expect(f.actions).toEqual([])
  expect(f.said).toEqual(['Which one, Lake trip or Garden?'])
})

it('presses the only one without asking', async () => {
  const f = call([(s: any) => `{"click":{"target":"${/(e\d+) button: Garden/.exec(s.onScreen.text)![1]}","last":true},"say":"Pressing it."}`], { ...albums, items: ['button Garden'] })
  await f.say('Press the button.')
  expect(f.actions.join()).toContain('click Photos Garden')
})

it('does not click a row that is not what the model saw any more', async () => {
  const f = call([(s: any) => {
    const id = /(e\d+) button: Lake trip/.exec(s.onScreen.text)![1]!
    f.mac.find(id).e.label = 'Delete all'
    return `{"click":{"target":"${id}","last":true},"say":"Opening the lake trip."}`
  }, '{"report":{},"say":"That album is gone."}'], albums)
  await f.say('Open the lake trip.')
  expect(f.actions).toEqual([])
  expect(f.sent[1].window).toContain('Delete all')
})

it('opens the app in front when the user names it', async () => {
  const f = call(['{"open":{"target":"Photos","last":true},"say":"Here is Photos."}'], albums)
  await f.say('Open Photos.')
  expect(f.actions.join()).toContain('open_app Photos')
})

it('still asks when the caller left the app out themselves', async () => {
  const f = call(['{"clarify":{},"say":"Which app do you mean?"}'])
  await f.say('Open the app.')
  expect(f.said.join(' ')).toContain('Which app do you mean?')
  expect(f.actions).toEqual([])
})

it.each([
  ['a row that leads there is opened first', 'e2', ['click']],
  ['no row leads there', '', []],
  ['a row that is not there', 'e99', []]
])('asks only after a look where the choice is made: %s', async (_, place, want) => {
  const id = (state: any) => place === 'e2' ? /^(e\d+) button/m.exec(state.onScreen.text)![1] : place
  const f = call([state => JSON.stringify({ clarify: { opens: id(state) }, say: 'Which account do you mean?' }), '{"clarify":{"opens":""},"say":"Only your home account is there. Add the school one?"}'])
  await f.say('Change my profile to my school one.')
  expect(f.actions.filter(a => a.includes('click')).length).toBe(want.length)
  // The made-up menu never opens, so Live may say that it waits for it.
  expect(f.said.filter(line => line !== 'One moment.')).toEqual([want.length ? 'Only your home account is there. Add the school one?' : 'Which account do you mean?'])
})

it('can put up every window in replay/windows.json', async () => {
  const windows = JSON.parse(readFileSync(new URL('./replay/windows.json', import.meta.url), 'utf8'))
  for (const [i, front] of windows.entries()) {
    const mac = desktop(ReplayMac, 0, () => ({}))
    try { mac.show(front) } catch { throw Error(`Window ${i + 1}: ${front.app} is not on the replay desktop`) } finally { mac.close() }
  }
})

it.each([
  ['Open the one from Ida.', ['Ida Holm: Boiler service', 'Ida Holm: Lake photos', 'Choir: New room'], 'Ida Holm: Boiler', 'Which one, Ida Holm: Boiler service or Ida Holm: Lake photos?'],
  ['Open the contract, please.', ['button contract-flat.pdf', 'button contract-car.pdf'], 'contract-flat', 'Which one, contract-flat.pdf or contract-car.pdf?'],
  ['Open the one about the heating from Ida.', ['Ida Holm: Boiler service', 'Ida Holm: Lake photos'], 'Ida Holm: Boiler', undefined],
  ['Open the first contract.', ['button contract-flat.pdf', 'button contract-car.pdf'], 'contract-flat', undefined],
  ['Open the car contract.', ['button contract-flat.pdf', 'button contract-car.pdf'], 'contract-car', undefined],
  ['Open settings.', ['button Settings', 'button Settings help'], 'Settings$', undefined]
])('"%s" asks only when two rows fit every word', async (words, items, pick, question) => {
  const f = call([(s: any) => JSON.stringify({ click: { target: new RegExp('^(e\\d+) \\w+: ' + pick, 'm').exec(s.onScreen.text)![1], last: true }, say: '' })],
    { app: 'Mail', title: 'Inbox', items } as never)
  await f.say(words)
  expect(f.said).toEqual(question ? [question] : [])
  expect(f.actions.filter(a => a.includes('click')).length).toBe(question ? 0 : 1)
})

it('asks for the row that leads there only with rows in front, and changes no other request', async () => {
  const reply = '{"answer":{},"say":"It is your class page."}'
  const row = call([reply]), none = call([reply], { app: 'Mail', title: 'Inbox', items: [] } as never)
  await row.say('Change my profile to my school one.')
  await none.say('Change my profile to my school one.')
  expect(row.sent[0].clarify).toContain('"opens"')
  expect(none.sent[0]).not.toHaveProperty('clarify')
})

it('says what it just read in one request, also when the answer comes under its other name', async () => {
  const f = call(['{"read":{"target":"","last":false}}', '{"answer":{},"say":"It ends with the garden."}', '{"report":{},"say":"A second request."}'],
    { app: 'TextEdit', title: 'Letter', items: ['We would be glad to come again if the garden is ready.'] } as never)
  await f.say('How does this letter end?')
  expect(f.said).toEqual(['It ends with the garden.'])
  expect(f.sent).toHaveLength(2)
})

it('gives no reason to read a page with a password on it aloud', async () => {
  const f = call(['{"answer":{},"say":"There is a password on it, so I do not look."}'],
    { ...classes, items: ['field Customer number', 'password Password', 'Last sign-in from Lisbon', 'button Sign in'] })
  await f.say('What does this page say?')
  expect(f.sent[0].onScreen).toMatchObject({ private: true })
  expect(JSON.stringify(f.sent[0].onScreen)).not.toContain('Lisbon')
  expect(f.sent[0].onScreenGuide).toContain('no text without private')
  expect(f.sent[0].onScreenGuide).toContain('never read it for that')
})

const signIn = { app: 'Google Chrome', title: 'Northbank', url: 'https://northbank.example/login',
  items: ['heading Welcome back Mia', 'field Customer number', 'password Password', 'Last sign-in from Lisbon', 'link Accounts of Mia', 'button Sign in'] }

it('never lets a window with a password on it out of Tinihero, whatever the model asks for', async () => {
  const f = call(['{"read":{"target":"","last":false}}', '{"report":{},"say":"There is a password on it, so I do not look."}',
    '{"answer":{},"say":"I did not look at it."}'], signIn)
  await f.say('What does this page say?')
  expect(f.sent[1].window).toContain('a password field is on it')
  // Its bare ID stays: a step that reaches it makes Helm sign in by itself.
  expect(f.sent[1].window).toMatch(/^e\d+ password$/m)
  await f.say('And what was the last line of it?')
  // Nor in the hand-over, nor in what the next request remembers.
  expect(f.sent.length).toBeGreaterThan(2)
  expect(JSON.stringify([f.sent, f.out])).not.toMatch(/Lisbon|Welcome|Customer/)
  // The names of what can be pressed stay in the one request that may press it.
  expect(JSON.stringify([f.sent.slice(2), f.out])).not.toContain('Accounts of')
})

it('hands a window with a password on it to the chat without what it says', async () => {
  const f = call(['{"read":{"target":"","last":false}}', '{"handoff":{},"say":""}'], signIn)
  await f.say('Compare what this page says with my notes and plan the week.')
  const passed = f.out.find(e => e.type === 'live-speech' && e.turn?.background)
  expect(passed?.turn.view.app).toBe('Google Chrome')
  expect(JSON.stringify(f.out)).not.toMatch(/Lisbon|Welcome|Customer|Accounts of/)
})

it('still reads the same page once the password field is gone', async () => {
  const f = call(['{"read":{"target":"","last":false}}', '{"report":{},"say":"Your last sign-in was from Lisbon."}'],
    { ...signIn, items: signIn.items.filter(i => !i.startsWith('password')) })
  await f.say('Read this page again.')
  expect(f.sent[1].window).toContain('Lisbon')
})

it('looks only through the buttons and links of a window with a password on it', async () => {
  const f = call(['{"find":{"target":"last sign-in","then":"show"},"say":""}', '{"report":{},"say":"There is a password on it, so I do not look."}'], signIn)
  await f.say('Where is my last sign-in on here?')
  expect(f.said.join(' ')).toContain('password on it')
  expect(JSON.stringify([f.sent, f.out])).not.toMatch(/Lisbon|Welcome|Customer/)
})

it('still presses a button or link the user names on a page with a password on it', async () => {
  const f = call(['{"read":{"target":"","last":false}}', (s: any) => `{"click":{"target":"${/(e\d+) link "Forgot password/.exec(s.window)![1]}","last":true}}`],
    { ...signIn, items: [...signIn.items, 'link Forgot password?'] })
  const one = f.mac.one.bind(f.mac)
  f.mac.one = async (...args: Parameters<ReplayMac['one']>) => {
    const result = await one(...args)
    if (args[0]?.do === 'click') f.mac.show({ ...signIn, title: 'Reset access', items: ['heading Reset access'] })
    return result
  }
  await f.say('Press forgot password.')
  expect(f.actions.join()).toContain('click Google Chrome Forgot password?')
  expect(f.sent[1].window).not.toMatch(/Lisbon|Welcome|Customer/)
  expect(f.sent).toHaveLength(2)
  expect(f.said).toEqual([])
})

const chats = { app: 'Messages', title: 'Messages', url: '', items: ['Jonas: are you home', 'Mira: sent you the keys', 'button Delete', 'button Send'] }
const idOf = (label: string) => (s: any) => new RegExp('(e\\d+) \\w+(?:: | ")' + label).exec(s.onScreen?.text ?? s.window)![1]!

it('can open a section after the first Find only marked its location', async () => {
  const click = (state: any) => JSON.stringify({ click: { target: idOf('Display controls')(state) } })
  const f = call([
    '{"find":{"target":"Display controls","then":"show","last":false}}',
    click,
    '{"find":{"target":"Display controls","then":"open","last":false}}',
    click
  ], { app: 'System Settings', title: 'Settings', url: '', items: ['button Display controls'] })
  await f.say('Show me the Display controls.')
  expect(f.sent[2].result).toContain('The last Find only marked the location.')
  expect(f.actions).toEqual(['"click System Settings Display controls"'])
  expect(f.said).toEqual([])
})

it('reads before asking and holds the dated selection through a misdirected click', async () => {
  const front = { app: 'Pages', title: 'Version history', url: '', items: ['button 15:10', 'button 14:20', 'button Apply selected version'] }
  const f = call([
    '{"clarify":{"opens":"","checkWindow":true},"say":"Which document do you mean?"}',
    s => JSON.stringify({ chooseDate: { ids: [idOf('15:10')(s), idOf('14:20')(s)], order: 'newest',
      before: '15:00', left: 'Apply the selected version' } }),
    s => JSON.stringify({ click: { target: idOf('15:10')(s), left: 'Apply the selected version' } }),
    s => JSON.stringify({ click: { target: idOf('Apply selected version')(s), left: '' } })
  ], front)
  const one = f.mac.one.bind(f.mac)
  f.mac.one = async (...args: Parameters<ReplayMac['one']>) => {
    const result = await one(...args)
    if (args[0]?.do === 'click' && f.actions.some(action => action.includes('Pages 14:20')))
      f.mac.show({ ...front, items: [...front.items, 'Selected version: 14:20'] })
    return result
  }
  await f.say('Restore the version from before three.')
  expect(f.sent[1].window).toContain('14:20')
  expect(f.actions.filter(a => a.includes('click'))).toEqual([
    '"click Pages 14:20"', '"click Pages Apply selected version"'
  ])
  expect(f.said).not.toContain('Which document do you mean?')
})

it('asks once more when the chosen row has nothing to do with the user\'s words and another one has them', async () => {
  const click = (label: string) => (s: any) => `{"click":{"target":"${idOf(label)(s)}","last":true}}`
  const f = call([click('Jonas'), click('Mira')], chats as never)
  await f.say('Open what Mira wrote.')
  expect(f.sent[1].misfit).toContain('Mira: sent you the keys')
  expect(f.actions.filter(a => a.includes('click'))).toHaveLength(1)
  expect(f.actions.join()).toContain('Mira')
})

it.each(['click', 'clarify'])('checks a generic shortcut proposed by %s before it runs', async tool => {
  const inbox = { ...classes, items: [
    'button Latest document', 'button Latest download', 'button Latest attachment',
    'button Ivo, document, Monday', 'button Ivo, document, Wednesday'
  ] }
  const click = (label: string) => (s: any) => `{"click":{"target":"${idOf(label)(s)}"}}`
  const shortcut = tool === 'click' ? click('Latest document') : (s: any) =>
    JSON.stringify({ clarify: { opens: idOf('Latest document')(s) }, say: 'Which document?' })
  const f = call([shortcut, click('Ivo, document, Wednesday')], inbox)
  await f.say('Open the latest document Ivo dropped off.')
  expect(f.sent[1].misfit).toContain('Ivo, document, Monday')
  expect(f.sent[1].misfit).toContain('Ivo, document, Wednesday')
  expect(f.actions.filter(a => a.includes('click'))).toEqual(['"click Google Chrome Ivo, document, Wednesday"'])
  expect(f.said).not.toContain('Which document?')
})

it('does not retry a matching item because a generic shortcut shares one rare word', async () => {
  const inbox = { ...classes, items: [
    'button Newest attachment',
    'button Mina Design estimate, Monday',
    'button Mina Design invoice, Tuesday',
    'button Mina Design estimate, Wednesday',
    'button North Design estimate, Thursday'
  ] }
  const f = call([s => JSON.stringify({ click: { target: idOf('Mina Design estimate, Wednesday')(s) } })], inbox)
  await f.say('Open the newest estimate from Mina Design.')
  expect(f.sent.every(state => !state.misfit)).toBe(true)
  expect(f.actions.filter(a => a.includes('click'))).toEqual(['"click Google Chrome Mina Design estimate, Wednesday"'])
})

it('lets a row that leads to it stand when it is chosen twice', async () => {
  const front = { ...classes, items: [...classes.items, 'link School newsletter'] }
  const click = (s: any) => `{"click":{"target":"${idOf('Account')(s)}","last":false}}`
  const f = call([click, click, '{"clarify":{},"say":"Only your home account is there. Add one?"}'], front)
  await f.say('Change my profile to my school one.')
  expect(f.actions.join()).toContain('click Google Chrome Account')
})

it('never presses an ID it was not given', async () => {
  const f = call(['{"click":{"target":"e999","last":true}}', (s: any) => `{"click":{"target":"${idOf('Mira')(s)}","last":true}}`], chats as never)
  await f.say('Open what Mira wrote.')
  expect(f.actions.filter(a => a.includes('click'))).toHaveLength(1)
  expect(f.actions.join()).toContain('Mira')
})

it.each([
  ['Find "Read later" and turn it on.', 'findToChange Read later\nmore\n'],
  ['Find Read later so I can turn it on.', 'find Read later\ndone\n'],
  ['Find the note called "Read later and turn it on".', 'find Read later\ndone\n']
])('keeps the correct Find action for %s', async (words, expected) => {
  const [model] = gateModels({ baseUrl: 'https://gate.invalid', model: GATE_MODEL_ID, key: 'test' },
    async () => gateReply('find', { target: 'Read later', then: 'show', last: true }), names)
  const output: string[] = []
  for await (const line of model!.stream(JSON.stringify({ words, final: true }), new AbortController().signal)) output.push(line)
  expect(output.join('')).toBe(expected)
})

it.each([
  ['Scroll to the examples', true, 'find examples\ndone\n'],
  ['Go up to where we talked about the projector', true, 'find projector\ndone\n'],
  ['Go up to', false, 'wait\n'],
  ['Scroll to the end of the document', true, 'viewport-only\ns 25\ndone\n']
])('uses Find for a named scroll destination in %s', async (words, final, expected) => {
  const [model] = gateModels({ baseUrl: 'https://gate.invalid', model: GATE_MODEL_ID, key: 'test' },
    async () => gateReply('scroll', { lines: 25, viewportOnly: true, last: true }), names)
  const output: string[] = []
  for await (const line of model!.stream(JSON.stringify({ words, final }), new AbortController().signal)) output.push(line)
  expect(output.join('')).toBe(expected)
})

it.each([
  ['Open what Mira wrote.', false], ['Show me the message from Mira.', false],
  ['Delete what Mira wrote.', true], ['Send it to Mira.', false]
])('%s: the Delete button can be pressed: %s', async (words, can) => {
  const f = call(['{"read":{"target":"","last":false}}', '{"done":{},"say":""}'], chats as never)
  await f.say(words)
  expect(/e\d+ button: Delete/.test(f.sent[0].onScreen.text)).toBe(can)
  // It still says that the button is there.
  expect(f.sent[0].onScreen.text).toContain('button: Delete')
  if (/^(?:Open|Show)/.test(words)) expect(f.sent[1].window).toMatch(/^\s*button "Delete"/m)
})

it.each([['Reed bed', true], ['Delete all', false]])('a click on the row find named, outside the short view: %s', async (label, can) => {
  const request = vi.fn<typeof fetch>(async () => new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: '{"click":{"target":"e904","last":true}}' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n'))
  const model = gateModels({ baseUrl: 'https://gate.invalid', model: GATE_MODEL_ID, key: 'dummy' } as never, request, names)[0]!
  const lines: string[] = []
  const ask = async () => { for await (const line of model.stream(JSON.stringify({ final: true, words: 'Show me where the plants are.', app: 'Notes', currentApp: 'Notes', window: 'Notes\ne1 button "Help"',
    result: `Found: e904 button "${label}". It is in view and marked now.`, dispatched: ['find'], stepRan: true, stepWorked: true, toolsUsed: ['find thing'] }), new AbortController().signal)) lines.push(line) }
  if (can) { await ask(); expect(lines.join('')).toContain('e904') }
  else { await ask().catch(() => undefined); expect(lines.join('')).not.toContain('c e904') }
  const body = String(request.mock.calls[0]![1]!.body)
  expect(body).toContain(label)
  expect(body.includes('e904')).toBe(can)
})

it.each([
  ['answer', 'I don\u2019t look at pages with a password on them.'], ['answer', 'There\u2019s a password on this page, so I can\u2019t read it out.']
])('says itself that it does not look at a password, and passes nothing on (%s: %s)', async (name, line) => {
  const f = call([JSON.stringify({ [name]: {}, say: line })], signIn)
  await f.say('What does this page say?')
  expect(f.said).toEqual([line])
  expect(f.out.filter(e => e.type === 'live-speech' && e.turn?.background)).toEqual([])
})

it('still passes on what it cannot answer for another reason, on such a page too', async () => {
  const f = call(['{"answer":{},"say":"I can\u2019t tell who won the match."}'], signIn)
  await f.say('Who won the match last night?')
  expect(f.said).not.toContain('I can\u2019t tell who won the match.')
})

it('keeps visible dated choices available for comparison after a full read', async () => {
  const front = { app: 'Pages', title: 'Version History', url: '',
    items: ['button Today 10:50', 'button Today 13:15, current', 'button Today 11:45'] }
  const f = call([
    '{"clarify":{"opens":"","checkWindow":true},"say":"Which version history should I inspect?"}',
    '{"clarify":{},"say":"Do you mean the current document?"}'
  ], front)
  await f.say('Show me the last version before lunch.')
  expect(f.sent).toHaveLength(2)
  expect(f.sent[0].datedChoices.map(({ time }: { time: string }) => time.slice(-5))).toEqual(['13:15', '11:45', '10:50'])
  expect(f.sent[0].datedChoices[0].current).toBe(true)
  expect(f.sent[1].datedChoices).toEqual(f.sent[0].datedChoices)
  expect(f.actions).toEqual([])
})

it('compares dates only among rows matching both the named subject and item type', async () => {
  const front = { app: 'Mail', title: 'Inbox', url: '', items: [
    'button Ada, report, Monday at 09:00', 'button Ada, receipt, Tuesday at 16:00',
    'button Mira, report, Tuesday at 08:00', 'button Ada, report, Monday at 15:30'
  ] }
  const f = call([
    s => JSON.stringify({ chooseDate: { ids: s.datedChoices.map(({ id }: { id: string }) => id), order: 'newest', left: '' } }),
    '{"done":{"left":""}}'
  ], front)
  await f.say('Open the newest report from Ada.')
  expect(f.actions.filter(action => action.includes('click'))).toEqual(['"click Mail Ada, report, Monday at 15:30"'])
})

it('lets a newly visible apply control finish a dated choice when the model omitted the follow-up', async () => {
  const front = { app: 'Pages', title: 'Version History', url: '',
    items: ['button Today 10:50', 'button Today 13:15', 'button Today 11:45'] }
  const f = call([
    s => JSON.stringify({ chooseDate: { ids: s.datedChoices.map(({ id }: { id: string }) => id),
      order: 'newest', before: '12:00', left: '' } }),
    s => JSON.stringify({ click: { target: idOf('Apply selected version')(s), left: '' } }),
    '{"done":{"left":""}}'
  ], front)
  const one = f.mac.one.bind(f.mac)
  f.mac.one = async (...args: Parameters<ReplayMac['one']>) => {
    const result = await one(...args)
    if (args[0]?.do === 'click' && !f.actions.some(action => action.includes('Apply selected version')))
      f.mac.show({ ...front, items: [...front.items, 'button Apply selected version'] })
    return result
  }
  await f.say('Restore the last version before lunch.')
  expect(f.actions.filter(action => action.includes('click'))).toEqual([
    '"click Pages Today 11:45"', '"click Pages Apply selected version"'
  ])
})
