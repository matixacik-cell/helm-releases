// `find` as the chat's own model calls it: one call through the service, with its permissions and the saved map.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { FakeComputer } from '../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from './helper'
import { ComputerService, type ComputerServiceOptions } from './service'

const dir = mkdtempSync(join(tmpdir(), 'helm-find-tool-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const cleanups: (() => void)[] = []
afterEach(() => { for (const c of cleanups.splice(0)) c() })

const sections: Record<string, [string, string][]> = {
  General: [['switch', 'Open at login'], ['popup', 'Theme']], Sounds: [['switch', 'Chime'], ['slider', 'Volume']],
  'Hands-free': [['switch', 'Dictate anywhere'], ['popup', 'Shortcut']]
}
function setup(options: Partial<ComputerServiceOptions> & { bundle?: string; version?: string } = {}) {
  const { bundle = 'com.example.notes', version = '4.2', ...rest } = options
  const mac = new FakeComputer({ live: true })
  const app = mac.apps.find(a => a.name === 'Notes')!
  app.bundleId = bundle
  mac.front = app
  const did: string[] = [], events: EngineEvent[] = []
  let open = 'General', stamp = 0
  const original = mac.handle.bind(mac)
  mac.handle = async (req, gen) => {
    const ok = (result: object) => ({ id: req.id, ok: true, result })
    const names = Object.keys(sections)
    if (req.cmd === 'outline') {
      const controls = bundle === 'com.apple.systempreferences' && open === 'Sounds'
        ? [['popup', 'Alert sound']] : sections[open]!
      return ok({ stamp: ++stamp, window: 'Settings', version, cut: false, elements: 9,
        rows: [...names.map(n => ['row', n, -1, 1]), ...controls.map(([k, l]) => [k, l, -1, 1])],
        places: names.map(label => ({ label, kind: 'sidebar', selected: label === open })) })
    }
    if (req.cmd === 'go') { open = names[Number(req.place)]!; did.push('go ' + open); return ok({ moved: true }) }
    if (req.cmd === 'reveal') { did.push('show'); return ok({ shown: true, id: 'e1' }) }
    if (req.cmd === 'panels') return ok({ panels: [{ id: 'com.example.Sounds', name: 'Sounds', rows: [['Alert sound', 'alerts']] }] })
    if (req.cmd === 'openPanel') { open = 'Sounds'; did.push('open ' + req.link); return ok({ moved: true }) }
    if (req.cmd === 'act') did.push('act')
    const answer = await original(req, gen)
    const result = answer.result as { capabilities?: object } | undefined
    if (result?.capabilities) result.capabilities = { ...result.capabilities, find: true, sections: true }
    return answer
  }
  const reflex = vi.fn()
  const service = new ComputerService({
    helper: new InProcessHelper(mac), enabled: () => true, unavailable: () => null, shotsDir: '', self: { pid: 9999, bundleIds: ['com.helm'] },
    emit: e => events.push(e), reflex, ...rest
  })
  cleanups.push(() => service.stopAll())
  return { service, did, events, reflex, find: (words: string) => service.run('c1', 'claude', { action: 'find', app: 'Notes', words }) }
}

it('finds a named setting in one call and goes straight there on the next search', async () => {
  const mapsDir = join(dir, 'one')
  const a = setup({ mapsDir })
  const first = await a.find('Dictate anywhere')
  expect(first).toMatchObject({ isError: false, title: 'Looked for Dictate anywhere in Notes' })
  expect(first.text).toContain('"Dictate anywhere", in the section "Hands-free". It is in view and marked now, so being taken there is done')
  expect(a.did).toEqual(['go Sounds', 'go Hands-free', 'show'])
  expect(a.reflex).not.toHaveBeenCalled()
  // Names of settings, nothing else, in a file of their own.
  expect(JSON.parse(readFileSync(join(mapsDir, 'com.example.notes.json'), 'utf8')).parts.at(-1)).toEqual({ name: 'Hands-free', rows: sections['Hands-free'] })
  const b = setup({ mapsDir })
  await b.find('Dictate anywhere')
  expect(b.did).toEqual(['go Hands-free', 'show'])
  // A new version of the app is looked through again.
  const c = setup({ mapsDir, version: '5.0' })
  await c.find('Dictate anywhere')
  expect(c.did).toEqual(['go Sounds', 'go Hands-free', 'show'])
})

it('only looks while a plan is being made', async () => {
  const f = setup({ planning: () => true })
  const reply = (await f.find('Dictate anywhere')).text
  expect(reply).toContain('call find again with exactly that name')
  expect(reply).not.toContain('Found:')
  expect(f.did).toEqual([])
  await f.find('theme')
  expect(f.did).toEqual(['show'])
})

it('returns discovered names to the selected chat for a semantic choice and restores the section', async () => {
  const f = setup()
  expect((await f.find('voice typing')).text).toMatch(/call find again with exactly that name: General; Sounds; Hands-free; Open at login/)
  expect(f.did.splice(0)).toEqual(['go Sounds', 'go Hands-free', 'go General'])
  expect((await f.find('Dictate anywhere')).text).toContain('"Dictate anywhere", in the section "Hands-free"')
  expect(f.did).toEqual(['go Hands-free', 'show'])
  expect(f.reflex).not.toHaveBeenCalled()
})

it('opens System Settings at the right place by its own link', async () => {
  const f = setup({ bundle: 'com.apple.systempreferences' })
  expect((await f.find('alert sound')).text).toContain('"Alert sound", in the section "Sounds"')
  expect(f.did).toEqual(['open x-apple.systempreferences:com.example.Sounds?alerts', 'show'])
})

it('says what is missing from the call', async () => {
  const f = setup()
  expect(await f.service.run('c1', 'claude', { action: 'find', app: 'Notes' })).toMatchObject({ isError: true, text: expect.stringContaining('find needs words') })
})
