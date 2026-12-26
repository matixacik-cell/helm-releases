import { describe, expect, it } from 'vitest'
import { ghost, real, helpers, lookup, probe, processFact } from './native-fixtures'

describe.runIf(process.platform === 'darwin')('Mac app lookup on plain records', () => {
  it.each(['Discord', 'discord', 'com.hnc.Discord', '79337'])('resolves %s despite a ghost and helpers', query => {
    expect(lookup(query)).toMatchObject({ lookupPid: -1, pid: 79337, source: 'windows', apps: ['Discord'] })
    expect(lookup(query, { workspace: helpers })).toMatchObject({ pid: 79337, source: 'windows' })
  })
  it('finds a windowless process by executable even without a bundle id or matching name', () => {
    expect(lookup('Discord', { owners: [], processes: [processFact(real, { ...ghost, name: 'New', bundle: '' })] }))
      .toMatchObject({ pid: real.pid, source: 'executable' })
  })
  it('resolves a valid direct number without advertising the windowless process as an app', () => {
    const input = { workspace: [], owners: [], processes: [processFact(real)] }
    expect(lookup('79337', input)).toMatchObject({ pid: real.pid, appPids: [] })
    expect(lookup('Discord', input).pid).toBeUndefined()
  })
  it('accepts a nil lookup only with live process evidence', () => {
    for (const query of ['Discord', 'com.hnc.Discord', '79337']) {
      const processes = [processFact(real, null)]
      expect(lookup(query, { processes })).toMatchObject({ pid: 79337, source: 'windows' })
      expect(lookup(query, { processes, owners: [] })).toMatchObject({ pid: 79337, source: 'executable' })
    }
    const dead = { ...processFact(real, ghost), alive: false }
    const reused = { ...processFact(real, ghost), executable: '/fixture/Other.app/Contents/MacOS/Other' }
    expect(lookup('79337', { processes: [dead] }).pid).toBeUndefined()
    expect(lookup('79337', { processes: [reused], owners: [] }).pid).toBeUndefined()
    expect(lookup('79337', { processes: [{ ...processFact(real, ghost), executable: null }] }).pid).toBe(real.pid)
  })
  it('uses the first visible layer-zero owner if the front app has no number', () => {
    const owner = { name: real.name, pid: real.pid, layer: 0, visible: true }
    const owners = [{ ...owner, pid: 33, visible: false }, { ...owner, pid: 44, layer: 3 }, owner, { ...owner, pid: 55 }]
    expect(lookup('Discord', { owners }).front).toBe(real.pid)
  })
  it('prefers the visible app by name but respects a specific bundle or number', () => {
    const second = { ...real, bundle: 'other.discord', pid: 902 }
    const records = { workspace: [second, ghost], processes: [processFact(second), processFact(real, ghost)] }
    expect(lookup('Discord', records).pid).toBe(real.pid)
    expect(lookup('other.discord', records)).toMatchObject({ pid: second.pid, source: 'list' })
    expect(lookup('902', records).pid).toBe(second.pid)
  })
  it('keeps off-screen owners and ignores stale windows, invalid numbers and renderers', () => {
    expect(lookup('Discord', { owners: [{ name: real.name, pid: real.pid, layer: 0, visible: false }] }).source).toBe('windows')
    expect(lookup('Discord', { processes: [] }).error).toMatch(/no running process.*reopen/i)
    for (const id of ['0', '-1', '80301']) expect(lookup(id).pid).toBeUndefined()
  })
})

describe.runIf(process.platform === 'darwin')('Mac accessibility probes with a simulated clock', () => {
  const close = { role: 'AXButton', subrole: 'AXCloseButton' }
  const button = { role: 'AXButton', title: 'Messages' }
  const before = { role: 'AXWindow', children: [close, { role: 'AXWebArea' }] }
  const after = { role: 'AXWindow', children: [close, button] }
  it('reopens only when necessary and tries at most one new window', () => {
    const run = (runningWindow: string) => probe({ runningWindow })
    expect(run('front').operations).toEqual(['activate'])
    for (const state of ['hidden', 'minimized'])
      expect(run(state).operations).toEqual(['restore', 'activate'])
    expect(run('windowless')).toMatchObject({ operations: ['reopen', 'activate'], ready: true })
    expect(run('ignores')).toMatchObject({ operations: ['reopen', 'activate', 'new'], ready: true })
    expect(run('stuck')).toMatchObject({ operations: ['reopen', 'activate', 'new'], ready: false })
  })

  it('ignores window decorations and returns as soon as the controls arrive', () => {
    expect(probe({ before, after, delay: 75 })).toMatchObject({ asked: true, elapsed: 75, before: 0, after: 1, available: true })
    expect(probe({ before, after, delay: 900 })).toMatchObject({ asked: true, elapsed: 500, available: false })
  })
  it('leaves readable, excluded and previously asked apps alone', () => {
    for (const input of [{ before: after }, { before, asked: true }, { before, excluded: true },
      { before: { role: 'AXWindow', children: [{ role: 'AXStaticText', value: 'Notes' }] } }]) {
      expect(probe(input)).toMatchObject({ asked: false, elapsed: 0 })
    }
  })
  it('confirms activation against the real owner and stops on the first success', () => {
    const target = 79337
    expect(probe({ target, fronts: [target] })).toMatchObject({ activated: 'app', attempts: ['app'] })
    expect(probe({ target, fronts: [1, target], noApp: true })).toMatchObject({ activated: 'ax', attempts: ['app', 'ax'] })
    expect(probe({ target, fronts: [1, 2, target] })).toMatchObject({ activated: 'open', attempts: ['app', 'ax', 'open'] })
    expect(probe({ target, fronts: [1, 2, 3] }).activated).toBeNull()
  })
  it('leaves Discord alone when its existing controls are readable', () => {
    const before = { role: 'AXWindow', children: Array.from({ length: 137 }, (_, i) => ({ ...button, id: 'e' + i })) }
    expect(probe({ before })).toMatchObject({ asked: false, elapsed: 0, available: true, before: 137, after: 137 })
  })
  it('honours all three snapshot sizes and bounds a late launch', () => {
    for (const [snapshot, nodes] of [['none', 0], ['small', 80], ['full', 300]]) {
      expect(probe({ snapshot, windowMs: 300 })).toMatchObject({ nodes, ready: true, elapsed: 300 })
    }
    expect(probe({ windowMs: 5000 })).toMatchObject({ ready: false, elapsed: 2460 })
  })
})

describe.runIf(process.platform === 'darwin')('Mac census filtering', () => {
  it('keeps 14 real apps and drops executable-only workers, including other programs inside a ghost bundle', () => {
    const listed = Array.from({ length: 13 }, (_, i) => ({ ...real, name: 'App' + i, bundle: 'test.' + i, pid: i + 1 }))
    const extras = ['Worker', 'Roblox Studio', 'Python', 'CodexCLI', 'rcd', 'WezTerm'].flatMap((name, i) =>
      Array.from({ length: [14, 8, 4, 2, 1, 1][i]! }, (_, j) => ({ ...real, name, pid: 1000 + 100 * i + j,
        bundle: 'other.' + i, executable: real.path + '/Contents/MacOS/' + name })))
    const input = {
      workspace: [ghost, ...listed],
      processes: [...listed, ...extras].map(app => processFact(app)).concat(processFact(real, ghost))
    }
    const result = lookup('Discord', input)
    expect(result.appPids).toEqual([...listed.map(app => app.pid), 79337])
    expect(lookup('Python', input).pid).toBeUndefined()
    expect(lookup('Worker', input).pid).toBeUndefined()
  })
  it('keeps the visible Chrome instance when three automated instances have only off-screen windows', () => {
    const workspace = [12, 13, 14, 15].map(pid => ({ ...real, name: 'Google Chrome', bundle: 'com.google.Chrome', pid }))
    const owners = workspace.map(({ pid, name }) => ({ pid, name, visible: pid === 15, layer: 0,
      width: pid === 15 ? 1613 : pid === 13 ? 1 : 1200, height: pid === 15 ? 945 : pid === 13 ? 1 : 2116 }))
    const input = { workspace, owners, processes: workspace.map(app => processFact(app)) }
    expect(lookup('Google Chrome', input)).toMatchObject({ pid: 15, appPids: [15] })
    expect(lookup('12', input).pid).toBe(12)
  })
  it('chooses the visible browser over another Chrome process with a 1x1 or transparent window', () => {
    const workspace = [12, 13, 14].map(pid => ({ ...real, name: 'Google Chrome', bundle: 'com.google.Chrome', pid }))
    const owners = workspace.map(({ pid, name }) => ({ pid, name, visible: true, layer: 0,
      width: pid === 12 ? 1 : 1280, height: pid === 12 ? 1 : 820, alpha: pid === 13 ? 0 : 1 }))
    const input = { workspace, owners, processes: workspace.map(app => processFact(app)) }
    expect(lookup('Google Chrome', input).pid).toBe(14)
    expect(lookup('com.google.Chrome', input).pid).toBe(14)
    expect(lookup('12', input).pid).toBe(12)
  })
  it('ignores a 1x1 window and a transparent window when confirming who is in front', () => {
    const w = { pid: real.pid, name: real.name, visible: true, layer: 0, width: 40, height: 40, alpha: 1 }
    const owners = [{ ...w, pid: 12, width: 1, height: 1 }, { ...w, pid: 13, alpha: 0 }, w]
    expect(lookup('Discord', { owners }).front).toBe(real.pid)
    expect(probe({ target: real.pid, workspacePid: real.pid, fronts: [12] }).activated).toBe('app')
  })
})

describe.runIf(process.platform === 'darwin')('Mac text mode eligibility', () => {
  const toolbar = { role: 'AXToolbar', children: Array.from({ length: 20 }, (_, i) =>
    ({ role: 'AXButton', title: 'Control ' + i })) }
  const web = { role: 'AXWebArea', children: [] }
  const before = { role: 'AXWindow', children: [toolbar, web] }
  const after = { role: 'AXWindow', children: [toolbar, { ...web, children: [{ role: 'AXButton', title: 'Search' }] }] }
  it('requests browser text for a private read that found only the toolbar', () => {
    const input = { before: { role: 'AXWindow', children: [toolbar] }, after, delay: 125, expectWeb: true }
    expect(probe(input)).toMatchObject({ asked: true, elapsed: 125, webAreas: 1 })
    expect(probe({ ...input, before: after })).toMatchObject({ asked: false, elapsed: 0 })
    expect(probe({ ...input, expectWeb: false })).toMatchObject({ asked: false, elapsed: 0 })
    expect(probe({ ...input, asked: true })).toMatchObject({ asked: false, elapsed: 0 })
  })
  it('waits for the page even when the toolbar already has controls', () => {
    expect(probe({ before, after, delay: 100 })).toMatchObject({
      asked: true, elapsed: 100, before: 20, after: 21, beforeEmpty: 1, webAreas: 1, emptyWebAreas: 0
    })
    expect(probe({ before, after, asked: true })).toMatchObject({ asked: false, elapsed: 0 })
  })
  it('skips switching only for a trusted Chrome role refusal, not an empty or loading tab', () => {
    const input = { bundle: 'com.google.Chrome', trusted: true, role: -25211, error: -25211, before, after }
    expect(probe(input)).toMatchObject({ asked: false, elapsed: 0 })
    for (const change of [{ role: 0 }, { role: -25204 }, { trusted: false }, { bundle: 'com.brave.Browser' }])
      expect(probe({ ...input, ...change })).toMatchObject({ asked: true })
  })
  it('skips the wait for an explicit accessibility refusal', () => {
    expect(probe({ error: -25211, before: { role: 'AXWindow' } })).toMatchObject({
      asked: false, refused: true, elapsed: 0, text: 'Fixture refuses accessibility. Use the window picture.'
    })
  })
  it('never asks when there is no visible window or the app is an excluded editor', () => {
    expect(probe({ before, visible: false })).toMatchObject({ asked: false, elapsed: 0 })
    for (const bundle of ['com.microsoft.VSCode', 'com.microsoft.VSCodeInsiders', 'com.vscodium',
      'com.todesktop.230313mzl4w4u92', 'com.exafunction.windsurf']) {
      expect(probe({ before, bundle })).toMatchObject({ asked: false, elapsed: 0 })
    }
  })
})

describe.runIf(process.platform === 'darwin')('Chromium text after a renderer starts', () => {
  const toolbar = { role: 'AXButton', title: 'Reload' }
  const web = { role: 'AXWebArea', children: [{ role: 'AXStaticText', value: 'Page content' }] }
  const after = { role: 'AXWindow', children: [toolbar, web] }
  it.each(['com.google.Chrome', 'com.brave.Browser', 'company.thebrowser.Browser',
    'com.microsoft.edgemac', 'org.chromium.Chromium', 'com.github.Electron', 'custom'])(
    'recovers from a role refusal and rechecks the new tab for %s', bundle => {
      const fixture = { bundle, electron: bundle === 'custom', after, delay: 75 }
      expect(probe({ ...fixture, error: -25211 })).toMatchObject({ asked: true, elapsed: 75, refused: false, webAreas: 1 })
      for (const children of [[toolbar], [toolbar, { role: 'AXWebArea', children: [{ role: 'AXGroup' }] }]])
        expect(probe({ ...fixture, asked: true, before: { role: 'AXWindow', children } }))
          .toMatchObject({ asked: true, elapsed: 75, webAreas: 1 })
      expect(probe({ ...fixture, before: after })).toMatchObject({ asked: false, elapsed: 0 })
      expect(probe({ ...fixture, visible: false })).toMatchObject({ asked: false, elapsed: 0 })
    })
  it('still skips editors with screen reader audio', () => {
    expect(probe({ electron: true, excluded: true, error: -25211 })).toMatchObject({ asked: false, refused: true })
  })
})
