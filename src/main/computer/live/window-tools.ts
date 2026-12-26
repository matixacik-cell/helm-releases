import { isFrame, type Frame } from '../shot-map'
import { displayOf, fit, layout, layouts, MAX_WINDOWS, place, type Layout } from './window-layout'
import type { LiveState } from './session'
import type { VerifiedChoice } from './keyboard-menu'
import { batchFields, batchTools, parseBatch, type BatchTool } from './window-batch'
import type { VoiceApps } from './spoken-target'

export const windowTools = {
  arrange: 'Place windows left to right. Opens missing ones. front or these (last group). Display 0 keeps, 1 main, 2 second.',
  window: 'Empty id = front. list all includes displays.',
  drag: 'Drag visible IDs or explicit x,y. Reorder by row ID, slider to requested %, detach tab to out.',
  choose: 'Choose a visible keyboard-menu option in the current window after checking its selection marker. Give the option label or number as choice. Use nth for numbered windows, all=true for every window in the set. Do not type a choice or use Return yourself.',
  ...batchTools
}

const string = { type: 'string' }
const number = { type: 'integer', minimum: 0 }
export function windowFields(name: string) {
  switch (name) {
    case 'arrange': return {
      layout: { ...string, enum: layouts },
      apps: { type: 'array', items: string },
      count: { ...number, maximum: MAX_WINDOWS },
      display: number
    }
    case 'window': return {
      action: { ...string, description: 'list, raise, minimize, restore, fullscreen, exit-fullscreen, new, move x,y or resize width,height' },
      app: string, id: string
    }
    case 'drag': return { from: string, to: string }
    case 'choose': return { choice: string, app: string, last: { type: 'boolean' } }
    default: return batchFields(name)
  }
}

// Keep the line protocol internal. Model arguments can't introduce another
// operation, positional field or action, even if they contain punctuation.
export function windowArgument(name: string, data: Record<string,unknown>) {
  const part = (v: unknown) => {
    if (typeof v !== 'string' || /[|\x00-\x1f]/.test(v)) throw Error('Invalid window argument')
    return v.trim()
  }
  const integer = (v: unknown) => {
    if (v == null || v === 0) return ''
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw Error('Invalid window number')
    return String(v)
  }
  switch (name) {
    case 'arrange': {
      if (!Array.isArray(data.apps) || !data.apps.length || data.apps.length > MAX_WINDOWS) throw Error('Invalid apps')
      const names = data.apps.map(part)
      if (names.some(s => !s || s.includes(','))) throw Error('Invalid app name')
      const count = integer(data.count)
      const unique = new Set(names).size === 1 && Number(count) === names.length ? names.slice(0,1) : names
      return [part(data.layout),unique.join(','),count,integer(data.display)].join('|')
    }
    case 'window': return [part(data.action),part(data.app ?? '') || 'front',part(data.id ?? '')].join('|')
    case 'drag': return part(data.from)+' '+part(data.to)
    case 'windows': case 'nth': case 'choose': return JSON.stringify({ ...data, last: undefined, say: undefined })
  }
}

export interface WindowInfo {
  id: string
  title: string
  frame: Frame
  minimized: boolean
  fullscreen: boolean
  order: number
}
export type WindowChange = { op: 'set'; id: string; frame: Frame } |
  { op: 'minimize' | 'restore' | 'raise' | 'fullscreen' | 'exit-fullscreen'; id: string } | { op: 'new' }
export type Endpoint = { id: string } | { x: number; y: number }
export type Drag = { kind: 'drag'; from: Endpoint; to: Endpoint | 'out' | { percent: number } }
type WindowOp = Exclude<WindowChange['op'],'set'> | 'list' | 'move' | 'resize'
export type WindowTool = Drag | BatchTool |
  { kind: 'choose'; choice: string; app?: string } |
  { kind: 'arrange'; layout: Layout; targets: string[]; count?: number; display?: number } |
  { kind: 'window'; op: Exclude<WindowOp,'move' | 'resize'>; app: string; id?: string; pair?: undefined } |
  { kind: 'window'; op: 'move' | 'resize'; app: string; id?: string; pair: [number,number] }
/** n, has and frame are what a follow-up needs: its number, its content and its place. */
export type WindowRef = { app: string; id: string; n?: number; has?: string; frame?: Frame; choice?: VerifiedChoice }
export interface WindowHost {
  screens(): Promise<Frame[]>
  apps(): Promise<{ running: string[]; front: string }>
  windows(app: string, changes?: WindowChange[]): Promise<WindowInfo[]>
  drag(tool: Drag, before: LiveState): Promise<LiveState>
  /** The red button of one window in front, as an element ID. */
  closeButton(app: string, id: string): Promise<string>
  confirm(question: string, detail: string): Promise<boolean>
  authorizeChoice?(app: string, label: string, prompt: string, number?: number): Promise<boolean | undefined>
}

function pair(arg?: string): [number, number] | undefined {
  if (!arg || !/^-?\d{1,5},\s*-?\d{1,5}$/.test(arg)) return
  const [a,b] = arg.split(',').map(Number)
  return [a!,b!]
}
function endpoint(arg: string): Endpoint | undefined {
  if (/^e\d+$/.test(arg)) return { id: arg }
  const p = pair(arg)
  if (p) return { x: p[0], y: p[1] }
}

export function parseWindowTool(op: string, arg: string, { names, ...apps }: VoiceApps): WindowTool | undefined {
  if (Object.hasOwn(batchTools,op)) return parseBatch(op,arg,{ names, ...apps })
  if (op === 'choose') {
    let data
    try { data = JSON.parse(arg) } catch { return }
    const app = data?.app ? names.find(name => name.toLowerCase() === String(data.app).toLowerCase()) : undefined
    const choice = typeof data?.choice === 'string' ? data.choice.trim() : ''
    return choice && choice.length <= 250 && !/[\x00-\x1f]/.test(choice) && (!data.app || app) ? { kind: 'choose', choice, app } : undefined
  }
  if (op === 'drag' || op === 'g') {
    const [a,b,...rest] = arg.split(/\s+/)
    if (!a || !b || rest.length) return
    const from = endpoint(a)
    const to = b === 'out' ? b : /^(?:100|\d{1,2})%$/.test(b) ? { percent: Number(b.slice(0,-1)) } : endpoint(b)
    if (from && to) return { kind: 'drag', from, to }
    return
  }
  const name = (s: string) => s === 'front' ? s : names.find(n => n.toLowerCase() === s.toLowerCase())
  const fields = arg.split('|').map(v => v.trim())
  const [command, target = 'front', third, fourth] = fields
  if (!command || fields.length > 4) return
  if (op === 'window') {
    const [action, ...args] = command.split(' ')
    const app = target === 'all' && action === 'list' ? target : name(target)
    if (!app || fields.length > 3 || third && !/^e?\d+$/.test(third)) return
    if (action === 'move' || action === 'resize') {
      const value = pair(args.join(' '))
      if (value && (action === 'move' || value.every(n => n > 0)))
        return { kind: 'window', op: action, app, pair: value, id: third || undefined }
    }
    if (['list','minimize','restore','raise','fullscreen','exit-fullscreen','new'].includes(command))
      return { kind: 'window', op: command as Exclude<WindowOp,'move' | 'resize'>, app, id: third || undefined }
    return
  }
  if (op !== 'arrange' || !layouts.includes(command as Layout)) return
  const targets = target === 'these' ? ['these'] : target.split(',').map(s => name(s.trim()))
  if (!targets.every((s): s is string => !!s) || targets.length > MAX_WINDOWS) return
  if ([third,fourth].some(s => s && !/^[1-9]\d?$/.test(s))) return
  const count = third ? Number(third) : undefined
  if (count && (count > MAX_WINDOWS || targets.length > 1 && count !== targets.length)) return
  return { kind: 'arrange', layout: command as Layout, targets, count, display: fourth ? Number(fourth) : undefined }
}

export const windowTool = (tool: { kind: string }): tool is WindowTool => Object.hasOwn(windowTools,tool.kind)
export function earlyWindowTool(tool: WindowTool) {
  // A named pair can be positioned during speech. Creating additional
  // windows and exiting a full-screen Space still wait at the point of use.
  if (tool.kind === 'arrange') {
    if (new Set(tool.targets).size > 1) return tool.layout !== 'swap'
    return tool.targets[0] !== 'these' && (tool.count ?? 1) === 1 &&
      !['halves','thirds','quarters','grid','swap','other-display','other-side','bigger','smaller'].includes(tool.layout)
  }
  return tool.kind === 'window' && ['list','move','resize','raise'].includes(tool.op)
}

export class WaitForWindowFinal extends Error {}

export async function manipulate(tool: Exclude<WindowTool,Drag | BatchTool | { kind: 'choose' }>, host: WindowHost, last: WindowRef[],
  open: (app: string) => Promise<unknown>, final: boolean) {
  const screens = await host.screens()
  if (!screens.length || screens.some(s => !isFrame(s))) throw Error('I couldn’t read the usable displays.')
  const { running, front } = await host.apps()
  const resolve = (app: string) => app === 'front' ? front : app
  const group = tool.kind === 'arrange' && tool.targets[0] === 'these'
  let requested: { app: string; id?: string }[] = tool.kind === 'window'
    ? (tool.app === 'all' ? running.map(app => ({ app })) : [{ app: resolve(tool.app), id: tool.id }])
    : group ? last.slice() : tool.targets.map(app => ({ app: resolve(app) }))
  if (!requested.length || requested.some(r => !r.app)) throw Error('I couldn’t identify the requested windows.')
  if (tool.kind === 'arrange') {
    if (tool.display && !screens[tool.display-1]) throw Error('That display is unavailable.')
    const fixed = ({ halves: 2, thirds: 3, quarters: 4, swap: 2 } as Partial<Record<Layout,number>>)[tool.layout]
    const count = tool.count ?? fixed ?? requested.length
    if (tool.layout === 'swap' && requested.length !== 2) throw Error('I need two windows to swap.')
    if (fixed && count !== fixed || count !== 1 && !['grid','quarters','halves','thirds','swap'].includes(tool.layout))
      throw Error('The layout and number of windows don’t match.')
    if (count > requested.length && new Set(requested.map(r => r.app)).size !== 1)
      throw Error('The layout needs ' + count + ' windows. Only ' + requested.length + ' were specified for ' +
        [...new Set(requested.map(r => r.app))].join(' and ') + '.')
    requested = requested.slice(0,count)
    while (requested.length < count) requested.push({ app: requested[0]!.app })
    if (tool.layout === 'swap') {
      // Names can be supplied in either order. Swap the actual pair by ID.
      const apps = (refs: { app: string }[]) => refs.map(w => w.app).sort()
      const previous = apps(last)
      if (last.length !== 2 || apps(requested).some((app,i) => app !== previous[i]))
        throw Error('I couldn’t identify the previous pair.')
      requested = last.slice().reverse()
    }
  }
  const byApp = new Map<string,WindowInfo[]>()
  const listing = tool.kind === 'window' && tool.op === 'list'
  for (const {app,id} of requested) {
    if (byApp.has(app)) continue
    if (!running.includes(app)) {
      if (id || listing || tool.kind === 'window' && tool.op !== 'new') throw Error(app+' isn’t open.')
      await open(app)
    }
    byApp.set(app, await host.windows(app))
  }
  if (listing) {
    const windows = [...byApp].flatMap(([app,list]) => list.map(w => ({ app, ...w, display: displayOf(w.frame,screens)+1 })))
    return { result: JSON.stringify({ screens,windows }), app: front }
  }
  const selected: (WindowInfo & WindowRef)[] = []
  for (const {app,id} of requested) {
    const list = byApp.get(app)!
    let win = list.find(w => id ? id === w.id : !selected.some(s => s.app === app && s.id === w.id) &&
      (tool.kind === 'window' ? tool.op !== 'restore' || w.minimized : !w.minimized))
    if (id && !win) throw Error('That window is gone.')
    if (!win || tool.kind === 'window' && tool.op === 'new' && running.includes(app)) {
      if (!final) throw new WaitForWindowFinal()
      if (tool.kind === 'window' && tool.op !== 'new') throw Error('I couldn’t find that window.')
      const after = await host.windows(app,[{ op: 'new' }])
      const added = after.filter(w => !list.some(old => old.id === w.id))
      if (added.length !== 1) throw Error('I couldn’t confirm a new window in '+app+'.')
      win = added[0]!
      byApp.set(app,after)
    }
    selected.push({ ...win, app })
  }
  const first = selected[0]!
  const app = first.app
  const source = displayOf(first.frame,screens)
  const index = tool.kind === 'window' && tool.op === 'move' ? displayOf([...tool.pair,first.frame[2],first.frame[3]],screens) :
    tool.kind === 'arrange' && tool.display ? tool.display-1 :
    tool.kind === 'arrange' && tool.layout === 'other-display' ? (source+1)%screens.length : source
  if (tool.kind === 'arrange' && tool.layout === 'other-display' && index === source) throw Error('There’s no other display.')
  const screen = screens[index]!
  if (tool.kind === 'window' && !tool.pair) {
    if (tool.op !== 'new' && tool.op !== 'list') {
      const after = await host.windows(app,[{ op: tool.op, id: first.id }])
      const win = after.find(w => w.id === first.id)
      if (!win || (tool.op === 'raise' ? win.order !== 0 : tool.op === 'minimize' ? !win.minimized :
        tool.op === 'restore' ? win.minimized : win.fullscreen !== (tool.op === 'fullscreen')))
        throw Error('I couldn’t verify the change to '+app+'.')
    }
    return { app, result: app+' window '+first.id+' verified: '+tool.op }
  }
  for (const w of selected) {
    if (w.fullscreen) {
      if (!final) throw new WaitForWindowFinal()
      const updated = await host.windows(w.app,[{ op: 'exit-fullscreen', id: w.id }])
      const restored = updated.find(a => a.id === w.id)
      if (!restored || restored.fullscreen) throw Error('I couldn’t exit full screen.')
      w.frame = restored.frame
    }
  }
  const current = selected.map(w => w.frame)
  const placedFrames = () => selected.map(w => {
    const found = byApp.get(w.app)?.find(a => a.id === w.id)
    if (!found || !isFrame(found.frame) || found.minimized || found.fullscreen) throw Error('I couldn’t read the placed window.')
    return found.frame
  })
  const frames = await place(screen,current,minimum => {
    if (tool.kind === 'arrange') return layout(tool.layout,screen,current,minimum,screens[source]!)
    const [x,y,w,h] = first.frame
    if (!tool.pair) throw Error('Missing frame dimensions.')
    const [a,b] = tool.pair
    const [mw,mh] = minimum[0]!
    return [fit(tool.op === 'move' ? [a,b,w,h] : [x,y,Math.max(a,mw),Math.max(b,mh)],screen)]
  }, async frames => {
    for (const name of byApp.keys()) {
      const changes = selected.flatMap((w,i): WindowChange[] => w.app === name ? [{ op: 'set', id: w.id, frame: frames[i]! }] : [])
      byApp.set(name, await host.windows(name,changes))
    }
    return placedFrames()
  }, async () => {
    for (const name of byApp.keys()) byApp.set(name, await host.windows(name))
    return placedFrames()
  })
  if (tool.kind === 'arrange' && (tool.layout === 'bigger' || tool.layout === 'smaller')) {
    const area = (f: Frame) => f[2]*f[3]
    if (tool.layout === 'bigger' ? area(frames[0]!) <= area(current[0]!) : area(frames[0]!) >= area(current[0]!))
      throw Error('The window could not change size.')
  }
  const refs = selected.map(({app,id},i): WindowRef => ({ ...last.find(w => w.app === app && w.id === id), app, id, frame: frames[i] }))
  // Moving one window of a numbered set leaves the others their numbers.
  if (last.some(w => w.n) && refs.length < last.length && refs.every(r => last.some(w => w.app === r.app && w.id === r.id)))
    for (const r of refs) last.find(w => w.app === r.app && w.id === r.id)!.frame = r.frame
  else last.splice(0,last.length,...refs.map(({ n: _, ...r }) => r))
  return { app, result: 'Verified '+(tool.kind === 'arrange' ? tool.layout : tool.op)+' on display '+(index+1)+': '+
    selected.map((w,i) => w.app+' '+w.id+' ['+frames[i]+']').join(', ') }
}
