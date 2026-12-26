import { expect, it, vi } from 'vitest'
import type { Frame } from '../shot-map'
import { displayOf, fits, grid, layout, place } from './window-layout'
import { earlyWindowTool, manipulate, parseWindowTool, type WindowChange, type WindowHost, type WindowInfo, type WindowRef } from './window-tools'
import { windowBridge } from './window-bridge'

const screen: Frame = [0,32,1729,1011]
const second: Frame = [-1440,-200,1440,880]
const area = (frame: Frame) => frame[2]*frame[3]

it.each([2,3,4,5,6,7,8,9])('fits %i windows with shared edges and no wasted space',count => {
  for (const display of [screen,second]) {
    const cells = grid(display,count)
    expect(cells).toHaveLength(count)
    expect(fits(cells,display)).toBe(true)
    expect(cells.map(area).reduce((a,b) => a+b)).toBe(area(display))
  }
})

it('uses the work area, including negative display origins, for named positions and relative moves',() => {
  const full = [screen]
  const left = layout('left',screen,full)
  expect(left).toEqual([[0,32,865,1011]])
  expect(layout('top-right',screen,full)).toEqual([[865,32,864,506]])
  expect(layout('middle-third',screen,full)).toEqual([[576,32,577,1011]])
  expect(layout('other-side',screen,left)).toEqual([[864,32,865,1011]])
  const moved = layout('other-display',second,left,[],screen)
  expect(displayOf(moved[0]!,[screen,second])).toBe(1)
  expect(fits(moved,second)).toBe(true)
  expect(layout('center',screen,[[3,44,801,501]])).toEqual([[464,287,801,501]])
  expect(area(layout('bigger',screen,left)[0]!)).toBeGreaterThan(area(left[0]!))
  expect(area(layout('smaller',screen,left)[0]!)).toBeLessThan(area(left[0]!))
})

it('reflows both axes when a window refuses its quarter, and stops on impossible sizes',async () => {
  const four = grid(screen,4)
  const apply = vi.fn(async (frames: Frame[]) => frames.map(([x,y,w,h],i): Frame =>
    i ? [x,y,w,h] : [x,y,Math.max(w,960),Math.max(h,600)]))
  const result = await place(screen,four,minimum => grid(screen,4,minimum),apply)
  expect(result).toEqual([[0,32,960,600],[960,32,769,600],[0,632,865,411],[865,632,864,411]])
  expect(fits(result,screen)).toBe(true)
  expect(apply).toHaveBeenCalledTimes(2)
  await expect(place(screen,four,minimum => grid(screen,4,minimum),async () => four.map(() => screen))).rejects.toThrow(/fit/)
  const refused = vi.fn(async () => { throw Error('Accessibility refused') })
  await expect(place(screen,four,() => four,refused)).rejects.toThrow('Accessibility refused')
  expect(refused).toHaveBeenCalledOnce()
})

const names = ['Terminal','Editor']
const parse = (s: string) => parseWindowTool(s.split(' ')[0]!,s.slice(s.indexOf(' ')+1),{ names })
it('validates a bounded tool grammar, with no close or partial drag capability',() => {
  for (const line of ['window close|front','window resize 10,-1|Editor','arrange grid|Terminal|999',
    'arrange left|unknown','drag e1 e2 more','drag e1 103%']) expect(parse(line)).toBeUndefined()
  for (const line of ['drag e1 e2','drag e1 51%','drag -43,57 e1','drag e1 out','window new|Editor'])
    expect(earlyWindowTool(parse(line)!)).toBe(false)
  expect(earlyWindowTool(parse('arrange left|front')!)).toBe(true)
})

function windowInfo(id: string): WindowInfo {
  return { id, title: 'Shell', frame: [40,50,640,400], minimized:false,fullscreen:false,order:0 }
}

it('opens only missing windows, verifies identities, reuses these, and applies four frames in one batch',async () => {
  const last: WindowRef[] = []
  let windows = [windowInfo('e1')]
  const host: WindowHost = {
    screens: async () => [screen,second],
    apps: async () => ({running:names,front:names[0]!}),
    windows: vi.fn(async (_app: string,changes: WindowChange[] = []) => {
      for (const change of changes) {
        if (change.op === 'new') windows = [windowInfo('e'+(windows.length+1)),...windows]
        if (change.op === 'set') windows.find(w => w.id === change.id)!.frame = change.frame
      }
      return windows
    }),
    drag: vi.fn(), closeButton: vi.fn(), confirm: vi.fn()
  }
  const run = (line: string) => {
    const tool = parse(line)!
    if (tool.kind === 'drag' || tool.kind === 'windows' || tool.kind === 'nth' || tool.kind === 'choose') throw Error()
    return manipulate(tool,host,last,vi.fn(),true)
  }
  await run('arrange quarters|Terminal|4')
  expect(windows).toHaveLength(4)
  expect(new Set(last.map(r => r.id)).size).toBe(4)
  expect(host.windows).toHaveBeenCalledTimes(5)
  await run('arrange grid|these|4|2')
  expect(fits(windows.map(w => w.frame),second)).toBe(true)
  expect(host.windows).toHaveBeenCalledTimes(7)
  host.windows = vi.fn(async () => windows)
  await expect(run('window new|Terminal')).rejects.toThrow('confirm')
  expect(host.windows).toHaveBeenCalledTimes(2)
})

const app = { name:'Editor',pid:42,bundleId:'test.editor' }
const before = { app:app.name, pid:42, front:app.name, tree:'Editor\ne1 row "Draft"\ne2 row "Destination"' }
function fixture(label: string, changed = true) {
  const ask = vi.fn(async () => false)
  const sent: Record<string,unknown>[] = []
  const host = windowBridge({
    check() {}, ask, mask: s => s, apps: vi.fn(), permit: async () => app,
    async read() { return before },
    async call<T>(cmd: string,args: Record<string,unknown>) {
      if (cmd === 'liveWindows') return { windows:[windowInfo('e8')] } as T
      if (cmd === 'liveDrag') { sent.push(args); return {done:1} as T }
      if (cmd !== 'resolve') throw Error(cmd)
      return { targets:(args.targets as {id:string}[]).map(({id}) => ({
        app,id,label:id === 'e2' ? label : 'Draft',frame:[140,id === 'e2' ? 240 : 130,20,20],
        value:changed && sent.length ? label : ''
      })) } as T
    }
  })
  return { sent,ask,run:() => host.drag({ kind:'drag',from:{id:'e1'},to:{id:'e2'} },before) }
}
it.each(['Trash','Delete','Pay','Send'])('requires fresh approval for a drop on %s',async label => {
  const f = fixture(label)
  await expect(f.run()).rejects.toThrow()
  expect(f.ask).toHaveBeenCalledOnce()
  expect(f.sent).toHaveLength(0)
})
it('sends one 180 ms gesture, then checks the result and never retries a silent drop',async () => {
  const f = fixture('Archive')
  await f.run()
  expect(f.sent).toMatchObject([{ ms:160,hold_ms:20,from:{x:150,y:140},to:{x:150,y:250} }])
  const silent = fixture('Archive',false)
  await expect(silent.run()).rejects.toThrow('verify')
  expect(silent.sent).toHaveLength(1)
})

it.each([true, false, undefined])('verifies a canvas drag by pixels when the tree stays the same: %s', async pixelsChanged => {
  const state = { ...before, tree: 'Editor\ne7 canvas 500x300' }
  const canvas = { app, id: 'e7', role: 'AXCanvas', frame: [70, 70, 500, 300] }
  const call = vi.fn(async (cmd: string) => {
    if (cmd === 'liveWindows') return { windows: [windowInfo('e8')] }
    if (cmd === 'resolve') return { targets: [canvas, canvas] }
    if (cmd === 'liveDrag') return { done: 1, pixelsChanged }
    throw Error(cmd)
  })
  const host = windowBridge({
    check() {}, ask: vi.fn(), mask: s => s, apps: vi.fn(), permit: async () => app, read: async () => state,
    call: call as Parameters<typeof windowBridge>[0]['call']
  })
  const drag = host.drag({ kind: 'drag', from: { x: 120, y: 170 }, to: { x: 300, y: 230 } }, state)
  if (pixelsChanged) await expect(drag).resolves.toEqual(state)
  else await expect(drag).rejects.toThrow('Look at the canvas before making another stroke.')
  expect(call.mock.calls.filter(([cmd]) => cmd === 'liveDrag')).toHaveLength(1)
})

it('uses an explicit starting point and the slider track for the requested percentage',async () => {
  const events: Record<string,unknown>[] = []
  const state = { ...before,tree:'Editor\ne7 slider "Width"' }
  const host = windowBridge({
    check() {}, ask:vi.fn(), mask:s => s, apps:vi.fn(), permit:async () => app, read:async () => state,
    async call<T>(cmd: string,args: Record<string,unknown>) {
      if (cmd === 'liveWindows') return { windows:[windowInfo('e8')] } as T
      if (cmd === 'liveDrag') { events.push(args); return {done:1} as T }
      if (cmd !== 'resolve') throw Error(cmd)
      if (events.length) expect(args.targets).toEqual([{id:'e7'}])
      return { targets:[{ app,id:'e7',role:'AXSlider',frame:[140,130,200,20],percent:events.length ? 75 : 10 }] } as T
    }
  })
  await host.drag({ kind:'drag',from:{x:161,y:142},to:{percent:75} },state)
  expect(events).toMatchObject([{from:{x:161,y:142},to:{x:290,y:140}}])
})

it('never runs a drop twice from a single source when the model changes the destination',async () => {
  const { identity } = await import('./tools')
  expect(identity(parse('drag e2 e3')!,'Editor')).toBe(identity(parse('drag e2 e4')!,'Editor'))
  expect(identity(parse('drag e2 e3')!,'Editor')).not.toBe(identity(parse('drag e4 e3')!,'Editor'))
})

it('counts a swap and explicit placements of the same pair only once per utterance',async () => {
  const { identity } = await import('./tools')
  const key = (line: string) => identity(parse(line)!, 'Editor', ['Editor','Terminal'])
  const swap = key('arrange swap|these')
  expect(swap).toBe(key('arrange swap|Editor,Terminal|2'))
  expect(swap).toBe(key('arrange halves|Terminal,Editor|2'))
  expect(swap).toBe(key('arrange grid|Terminal,Editor|2'))
  expect(swap).not.toBe(key('arrange halves|Editor,Terminal|2'))
  expect(earlyWindowTool(parse('arrange swap|Terminal,Editor|2')!)).toBe(false)
})

it('preserves window IDs when swapping a pair and respects the explicit display',async () => {
  const last = [{ app:'Terminal',id:'e2' },{ app:'Editor',id:'e1' }]
  const wins = new Map([['Terminal',windowInfo('e2')],['Editor',windowInfo('e1')]])
  const host: WindowHost = {
    screens:async () => [screen,second], apps:async () => ({ running:names,front:'Terminal' }),
    async windows(name,changes = []) {
      const w = wins.get(name)!
      for (const change of changes) {
        if (change.op !== 'set') throw Error('Unexpected window operation')
        expect(change.id).toBe(w.id)
        w.frame = change.frame
      }
      return [w]
    },
    drag:vi.fn(), closeButton:vi.fn(), confirm:vi.fn()
  }
  await manipulate({ kind:'arrange',layout:'swap',targets:['these'],display:2 },host,last,vi.fn(),true)
  expect(last.map(w => w.id)).toEqual(['e1','e2'])
  expect(wins.get('Editor')!.frame).toEqual([-1440,-200,720,880])
  expect(wins.get('Terminal')!.frame).toEqual([-720,-200,720,880])
  await manipulate({ kind:'arrange',layout:'swap',targets:['Editor','Terminal'] },host,last,vi.fn(),true)
  expect(last.map(w => w.id)).toEqual(['e2','e1'])
})
