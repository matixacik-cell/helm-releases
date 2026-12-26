import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { InProcessHelper } from '../helper'
import { ComputerService } from '../service'
import { GateHealth, resilientPilot } from './backup'
import { type ReflexBrain } from './provider'
import { Conversation } from './conversation'
import { ReplayMac, type Scene } from './replay-mac'
import { recorded, discordRequest } from './recorded'
import { SpeechTargets } from './spoken-target'

type Lane = 'spoken' | 'typed'
type Case = [Lane, Scene, string, string?]
const cases: Case[] = [
  ['typed', 'empty', discordRequest], ['typed', 'normal', discordRequest, 'image'],
  ['spoken', 'launch', 'Open The Weather', 'Weather'],
  ['spoken', 'normal', recorded[0], 'Google Chrome'], ['spoken', 'search', recorded[1], 'weather New York'],
  ['spoken', 'normal', recorded[2], 'Google Chrome'], ['spoken', 'search', recorded[3], 'latest weather'],
  ['spoken', 'video', recorded[4], 'Ada Vale latest video'], ['spoken', 'question', recorded[5]],
  ['spoken', 'partial', recorded[6]],
  ['typed', 'window', 'open Weather please', 'Weather'],
  ['spoken', 'misheard', 'open bamboo studio', 'BambuStudio'],
  ['spoken', 'missing', 'open Unicorn Editor'],
  ['spoken', 'similar', 'open Orbit'],
  ['typed', 'normal', 'open Orbit Chat', 'Orbit Chat'],
  ['spoken', 'normal', 'open Orbit Work', 'Orbit Work'],
  ['spoken', 'writing', 'write a prompt for my research agent that asks for ten leads'],
  ['spoken', 'correction', 'open Notes wait actually not Notes do Discord', 'Discord'],
  ['typed', 'correction', 'open Chrome actually not Chrome do Notes', 'Notes'],
  ['typed', 'chain', 'open Notes and then open Finder', 'Notes,Finder'],
  ['spoken', 'chain', 'Open Notes and open Chrome', 'Notes,Google Chrome'],
  ['typed', 'partial', 'open BambuStudio and click MakerWorld then LEGO brick'],
  ['typed', 'empty', 'open Discord and pull up the newest image in my latest chat'],
  ['spoken', 'empty', 'Open Discord and show the latest chat and image'],
  ['typed', 'changing', 'open Discord and click latest chat'],
  ['spoken', 'dialog', 'open Discord and click more then cancel the dialog'],
  ['typed', 'windows', 'open Discord and click latest chat in the Work window'],
  ['typed', 'blur', 'open Notes and type meet me later', 'meet me later'],
  ['typed', 'list', 'open Discord and scroll down to click the older message'],
  ['spoken', 'parts', 'open Discord and click More then open the loaded image'],
  ['spoken', 'normal', 'Uh, open my Notes app.', 'Notes'],
  ['spoken', 'normal', 'Could you could you open up my Google Chrome', 'Google Chrome'],
  ['spoken', 'video', "and actually open a new tab and, uh, search YouTube and open Ada Vale's profile and open the latest video from from him.", 'Ada Vale latest video']
]
for (const [i, name] of ['Notes', 'Discord', 'Finder', 'Google Chrome', 'TextEdit', 'Mail', 'Safari', 'BambuStudio', 'Sketchpad', 'Browser'].entries()) {
  cases.push([i % 2 ? 'spoken' : 'typed', 'normal', 'open my ' + name, name],
    [i % 2 ? 'typed' : 'spoken', 'normal', 'launch ' + name + ' for me', name])
}
for (const query of ['weather in Vienna', 'LEGO models', 'a sushi place near me', 'flights from Vienna to New York', 'latest mac news']) {
  cases.push(['typed', 'search', 'search for ' + query + ' in Chrome', query], ['spoken', 'search', 'hey look up ' + query, query])
}
for (const note of ['milk and eggs', 'call Joe', 'you only live once', 'buy a train ticket']) {
  cases.push(['spoken', 'note', 'Open Notes and type ' + note, note], ['typed', 'note', 'type ' + note + ' in Notes', note])
}

// The added cases execute only the committed helper's JSON fixture entry points.
if (process.platform === 'darwin') cases.push(
  ['typed', 'ghost', 'open discord and my second latest thread'],
  ['spoken', 'number', 'open Discord and click my second latest thread'],
  ['typed', 'electron', 'open Discord and click latest chat'],
  ['spoken', 'early', 'Open The Weather', 'Weather'],
  ['typed', 'late', 'open Weather please', 'Weather']
)

for (const name of ['chatg[t', 'Chat GPT', 'chat.gpt desktop app', 'CHATGPT app', 'chatpgT', 'chxtgpz'])
  cases.push(['typed', 'normal', 'use computer use to open ' + name, 'ChatGPT'])
for (const prefix of ['and', 'can you', 'pls', 'use computer us eto', 'use computer use and', 'can you pls'])
  cases.push(['typed', 'normal', prefix + ' opne discrod desktop app', 'Discord'])
for (const name of ['claudr', 'cluade', 'cla ude', 'CLaude desktop app'])
  cases.push(['typed', 'normal', 'open ' + name, 'Claude'])
for (const phrase of ['in chrome on youtube', 'on youtube in chrome', 'youtube in chrome', 'on youtube using chorme'])
  cases.push(['typed', 'search', 'pls open a new tab and search for cats ' + phrase, 'cats'])

function script(scene: Scene, expected = '') {
  switch (scene) {
    case 'ghost': case 'number': return ['c e902\ndone Opened the second latest thread.']
    case 'electron': return ['c e901\ndone Opened the latest chat.']
    case 'empty': return ['c p1\nc p2\ndone Opened the latest image.']
    case 'partial': return ['fail IMAGE', 'c p1\nc p2\ndone Opened the model.']
    case 'search': return ['k cmd+t\nt ' + expected + '\nk return\ndone Submitted the search.']
    case 'video': return ['k cmd+t\nt ' + expected + '\nk return', 'video']
    case 'missing': return ['o Unicorn Editor']
    case 'note': case 'blur': return ['note', 'done Wrote the note.']
    case 'windows': case 'changing': return ['c e901\ndone Opened the chat.']
    case 'list': return ['s 6', 'c e903\ndone Found the older message.']
    case 'parts': return ['c e901', 'c e907\ndone Opened the image.']
    case 'dialog': return ['c e901', 'c e904\ndone Closed it.']
    default: return expected === 'image' ? ['c e901\nc e902\ndone Opened the latest image.'] : []
  }
}

it.each(cases.filter(([lane]) => lane !== 'typed'))('%s %s | %s', async (lane, scene, text, expected) => {
  const mac = new ReplayMac(scene)
  const dir = mkdtempSync(join(tmpdir(), 'helm-battery-'))
  const apps = { names: mac.apps.map(a => a.name), browser: 'Google Chrome' }
  const events: EngineEvent[] = []
  const emit = (e: EngineEvent) => { events.push(e) }
  const traces: string[][] = []
  const speech: string[] = []
  const turns = script(scene, expected)
  const views: string[] = []
  const service = new ComputerService({
    helper: new InProcessHelper(mac), reader: mac.reader, enabled: () => true, unavailable: () => null,
    shotsDir: dir, self: { pid: 9999, bundleIds: [] }, emit, logPhase: s => traces.push(s.split(' ')),
    reflex: () => ({ async *stream(_prompt, _signal, view = '') {
      views.push(view)
      // The first update can be the loading indicator, before the result.
      if (scene === 'parts' && turns[0]?.startsWith('c e907') && !view.includes('e907') && views.length < 6) {
        yield 'until 450ms Loaded image'
        return
      }
      const cmd = turns.shift()
      const id = (pattern: RegExp) => pattern.exec(view)?.[1]
      if (cmd === 'video') yield 'c ' + id(/(e\d+) link ".+ · Video/i) + '\ndone Opened the video.'
      else if (cmd === 'note') yield 'c ' + id(/(e\d+) button "New Note"/i) + '\nt@' + id(/(e\d+) textarea "Note"/i) + ' ' + expected + '\ndone Wrote the note.'
      else yield cmd ?? 'fail Unplanned turn'
    } })
  })
  // These are simulated model outputs. The independent exam supplies
  // real models. This battery checks dispatch, not recognition.
  const simple = (expected ?? '').split(',').map(name => 'open ' + name)
  const note = mac.get('Notes').root.children!
  const spoken: Partial<Record<Scene, string[]>> = {
    question: ['say What should the prompt say?'],
    missing: ['say That app is not installed.'],
    similar: ['say Orbit Chat or Orbit Work?'],
    writing: ['handoff'],
    search: ['search ' + expected],
    video: ['search ' + expected, 'video'],
    note: ['open Notes', 'c ' + note.find(e => e.label === 'New Note')?.id, 't@' + note.find(e => e.label === 'Note')?.id + ' ' + expected],
    partial: ['open BambuStudio', 'see BambuStudio', 'c p1', 'c p2'],
    empty: ['open Discord', 'c p1', 'c p2'],
    number: ['open Discord', 'c e902'],
    dialog: ['open Discord', 'c e901', 'c e904'],
    parts: ['open Discord', 'c e901', 'read Discord', 'c e907']
  }
  const plan = spoken[scene] ?? simple
  const voice = new Conversation(service, 'test', 'full', { emit, say: line => speech.push(line), quiet() {}, activity() {} },
    apps, { working: () => false, cancel() {}, models: () => [{ id: 'flash', async *stream(input) {
      const current = JSON.parse(input).window ?? ''
      if (current) views.push(current)
      if (scene === 'parts' && plan[0] === 'c e907' && !current.includes('e907')) {
        await new Promise(resolve => setTimeout(resolve, 140))
        yield 'read Discord\nmore'
        return
      }
      const line = plan.shift()
      if (!line) throw Error()
      const op = line === 'video' ? 'c ' + /(e\d+) link ".+ · Video/i.exec(current)?.[1] : line
      yield op + (plan.length ? '\nmore' : op.startsWith('say ') ? '' : '\nsay Done.')
    } }] })
  voice.context({ brain: 'claude', model: 'opus', access: 'full', chatId: 'test' })
  const start = Date.now()
  let passed = false
  let handovers = 0
  try {
    voice.receive({ type: 'words', text, role: 'user', final: true })
    await vi.waitFor(() => expect(!voice.busy || events.some(e => e.type === 'live-speech' && e.turn)).toBeTruthy(),
      { interval: 3, timeout: 7500 })
    handovers = events.filter(e => e.type === 'live-speech' && e.turn).length
    const acts = mac.log.filter(a => a.do)
    const clicks = acts.filter(a => a.do === 'click')
    const pictures = mac.log.filter(a => a.cmd === 'shot')
    expect(handovers).toBe(Number(scene === 'writing'))
    expect(events.filter(e => e.type === 'tool-end' && !e.ok)).toHaveLength(0)
    if (scene === 'partial' || scene === 'empty') {
      expect(views.length).toBeLessThanOrEqual(3)
      const app = scene === 'partial' ? 'BambuStudio' : 'Discord'
      expect(pictures.map(p => p.app)).toEqual([app, app, app, app])
      expect(clicks).toMatchObject([{ app, x: 1685, y: 236 }, { app, x: 2020, y: 370 }])
      if (scene === 'partial') expect(views[1]).toMatch(/Save[\s\S]*MakerWorld|MakerWorld[\s\S]*Save/)
    } else expect(pictures).toHaveLength(0)
    switch (scene) {
      case 'ghost': case 'number':
        expect(mac.front.pid).toBe(79337)
        expect(mac.controls).toContain('79337')
        expect(views.join(' ')).toContain('Second latest thread')
        expect(clicks.map(a => a.id)).toEqual(['e902'])
        break
      case 'electron':
        expect(mac.textAsked).toBe(true)
        expect(views.join(' ')).toContain('Latest chat')
        expect(clicks.map(a => a.id)).toEqual(['e901'])
        expect(mac.snapshots).toEqual(['small', 'small'])
        break
      case 'early': case 'late':
        expect(mac.launch?.ready).toBe(scene === 'early')
        expect(mac.launch?.elapsed).toBe(scene === 'early' ? 300 : 2460)
        expect(mac.front.window).toBe('Weather')
        expect(mac.snapshots).toEqual(['small'])
        break
      case 'partial': case 'empty': break
      case 'note': case 'blur': expect(mac.get('Notes').root.children?.find(e => e.label === 'Note')?.value).toBe(expected); break
      case 'missing': case 'similar': case 'question':
        expect(acts).toHaveLength(0)
        expect(speech.join(' ')).toMatch(scene === 'missing' ? /find|installed/i : scene === 'similar' ? /Orbit Chat.*Orbit Work/ : /what should the prompt say/i)
        break
      case 'writing': expect(events.some(e => e.type === 'live-speech' && e.turn?.background)).toBe(true); break
      case 'search': expect(mac.log.filter(e => e.query).map(e => e.query)).toEqual(['https://www.google.com/search?q=' + encodeURIComponent(expected!)]); break
      case 'video': expect(mac.front.window).toContain(encodeURIComponent(expected!) + ' · Video'); break
      case 'list': expect(acts.map(e => e.do)).toEqual(['open_app', 'scroll', 'click']); expect(clicks[0]?.id).toBe('e903'); break
      case 'parts': expect(clicks.map(a => a.id)).toEqual(['e901', 'e907']); break
      case 'dialog': expect(clicks.map(a => a.id)).toEqual(['e901', 'e904']); break
      case 'windows': expect(views.join(' ')).toContain('Personal'); expect(clicks[0]?.id).toBe('e901'); break
      case 'changing': expect(clicks.map(a => a.id)).toEqual(['e901']); break
      default:
        if (expected === 'image') expect(clicks.map(a => a.id)).toEqual(['e901', 'e902'])
        else {
          expect(acts.map(e => e.app)).toEqual(expected?.split(','))
          expect(mac.front.name).toBe(expected?.split(',').at(-1))
        }
    }
    passed = true
  } finally {
    console.log('REPLAY ' + JSON.stringify({ passed, lane, scene, text, requests: views.length, actions: mac.log.filter(a => a.do).length, first: traces.find(t => t[3] === 'first_action')?.[5] ?? null,
      total: Date.now() - start, pictures: mac.log.filter(a => a.cmd === 'shot').length, handovers,
      failures: events.filter(e => e.type === 'tool-end' && !e.ok).length }))
    voice.dispose()
    service.stopAll()
    mac.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 10000)
