import { isDeepStrictEqual } from 'node:util'
import { classify, type AppInfo, type Risk, type TargetInfo } from '../safety'
import { isFrame, type Frame, type Spot } from '../shot-map'
import type { LiveState } from './session'
import { displayOf } from './window-layout'
import type { Endpoint, WindowHost, WindowInfo } from './window-tools'

interface Access {
  check(): void
  apps(): ReturnType<WindowHost['apps']>
  permit(name: string): Promise<AppInfo>
  ask(risk: Risk, spoken?: string): Promise<boolean>
  /** Do risky steps wait for a card? (default yes) */
  asks?(): boolean
  mask(text: string, app: AppInfo): string
  call<T>(cmd: string, args: Record<string,unknown>, app?: AppInfo): Promise<T>
  read(app: string): Promise<LiveState>
}

type Hit = TargetInfo & { percent?: number }
function within([x,y,w,h]: Frame, p: Spot) {
  return p.x >= x && p.x < x+w && p.y >= y && p.y < y+h
}
function point(hit: Hit, endpoint: Endpoint, percent?: number) {
  if ('x' in endpoint && percent === undefined) return endpoint
  if (!isFrame(hit.frame)) throw Error('The control has no visible bounds.')
  const [x,y,w,h] = hit.frame
  const fraction = Math.max(.001, Math.min(.999,(percent ?? 50)/100))
  return { x: x+w*fraction, y: y+h/2 }
}
function outside(frame: Frame, screen: Frame) {
  const [x,y,w,h] = frame
  const candidates = [{x:x+w/2,y:y+h+30},{x:x+w+30,y:y+h/2},{x:x-30,y:y+h/2},{x:x+w/2,y:y-30}]
  const p = candidates.find(c => within(screen,c))
  if (!p) throw Error('There’s no clear space outside the window.')
  return p
}
function row(tree: string, id?: string) {
  return tree.split('\n').findIndex(line => line.trimStart().startsWith(id+' '))
}

export function windowBridge(access: Access): WindowHost {
  return {
    apps: access.apps,
    async screens() {
      access.check()
      return (await access.call<{ screens: Frame[] }>('screens',{})).screens
    },
    async windows(name, changes = []) {
      const app = await access.permit(name)
      access.check()
      const { windows } = await access.call<{ windows: WindowInfo[] }>('liveWindows', { app: String(app.pid), changes },app)
      if (!Array.isArray(windows) || windows.some(w => !isFrame(w.frame) || !w.id)) throw Error('Invalid accessibility window data.')
      return windows.map(w => ({ ...w, title: access.mask(w.title,app).slice(0,100) }))
    },
    confirm: async (question, detail) => access.asks?.() === false || access.ask({ category: 'delete', title: question[0]!.toUpperCase()+question.slice(1), why: detail }, question),
    async authorizeChoice(name, label, prompt, number) {
      const app = await access.permit(name)
      const risk = classify({ do: 'click' }, { app, target: { app, role: 'AXButton', label, dialog: { kind: 'keyboard menu', text: prompt } } })
      if (!risk || access.asks?.() === false) return
      const title = 'Choose ' + label + ' in ' + name + (number ? ' window ' + number : '')
      return access.ask({ ...risk, title }, title)
    },
    async closeButton(name, id) {
      const app = await access.permit(name)
      const win = (await this.windows(name)).find(w => w.id === id)
      if (!win) throw Error('That window is gone.')
      // Title bars differ in height. Probe the corner and accept only this
      // app's own close button, never whatever else is drawn there.
      const steps = [12,18,24,30]
      const targets = steps.flatMap(x => steps.map(y => ({ x: win.frame[0]+x, y: win.frame[1]+y })))
      access.check()
      const { targets: hits } = await access.call<{ targets: Hit[] }>('resolve',{ targets },app)
      const button = hits.find(h => h.subrole === 'AXCloseButton' && h.app?.pid === app.pid && h.enabled !== false && h.id)
      if (!button) throw Error('I couldn’t find that window’s close button.')
      return button.id!
    },
    async drag({from,to}, before) {
      if (!before.app || !before.pid || before.front !== before.app || !before.tree) throw Error('Read the front window first.')
      const app = await access.permit(before.app)
      const pid = app.pid
      if (pid !== before.pid) throw Error('The app changed before the drag.')
      const ends = [from, ...(to === 'out' || 'percent' in to ? [] : [to])]
      if (ends.some(e => 'id' in e && row(before.tree,e.id) < 0)) throw Error('I couldn’t find that control in this window.')
      const resolve = async (targets: Endpoint[]) => {
        access.check()
        const { targets: hits } = await access.call<{ targets: Hit[] }>('resolve',{ targets },app)
        if (hits.length !== targets.length || hits.some(hit => hit.unknown || hit.gone || hit.secure ||
          hit.enabled === false || hit.app?.pid !== pid)) throw Error('I couldn’t verify both drag targets in this app.')
        return hits
      }
      const hits = await resolve(ends)
      const source = hits[0]!
      const dest = hits[1] ?? source
      const slider = to !== 'out' && 'percent' in to ? to.percent : undefined
      if (slider !== undefined && source.role !== 'AXSlider') throw Error('That control isn’t a slider.')
      const start = point(source,from,slider === undefined || 'x' in from ? undefined : source.percent ?? Number(source.value ?? 50))
      const wins = await this.windows(app.name)
      const frame = wins[0]?.frame
      if (!frame || !within(frame,start)) throw Error('The drag must start in the front window.')
      let end: Spot
      if (to === 'out') {
        if (source.role !== 'AXTab' && source.subrole !== 'AXTabButton') throw Error('Only a tab can be detached.')
        const screens = await this.screens()
        end = outside(frame,screens[displayOf(frame,screens)]!)
      } else {
        end = 'percent' in to ? point(source,from,to.percent) : point(dest,to)
        if (!within(frame,end)) throw Error('The drop is outside this window.')
      }
      const risk = classify({ do: 'drag' },{ target: dest, app })
      if (risk && access.asks?.() !== false && !await access.ask(risk)) throw Error('I left the item where it was.')
      const current = await access.read(app.name)
      if (current.pid !== pid || current.front !== app.name || current.tree !== before.tree ||
          !isDeepStrictEqual(hits,await resolve(ends))) throw Error('The drag target changed. I stopped.')
      access.check()
      // Some browser canvases are exposed as images or unnamed groups by AX.
      // In those cases the checked tree calls that same element a canvas.
      const onCanvas = to !== 'out' && slider === undefined && !!source.id && source.id === dest.id &&
        (source.role === 'AXCanvas' || before.tree.split('\n')[row(before.tree, source.id)]?.trimStart().startsWith(source.id + ' canvas '))
      const result = await access.call<{ done: number; interrupted?: boolean; pixelsChanged?: boolean }>('liveDrag',{
        app: String(pid), from: start, to: end, detach: to === 'out', ms: 160, hold_ms: 20,
        source: source.id, destination: dest.id, ...(onCanvas && { verifyCanvas: true })
      },app)
      if (result.done !== 1 || result.interrupted) throw Error('The drag was interrupted.')
      const after = await access.read(app.name)
      if (after.pid !== pid) throw Error('The app changed after the drag.')
      if (onCanvas) {
        if (result.pixelsChanged === true) return after
        const why = result.pixelsChanged === false ? 'The canvas pixels didn’t change.' : 'I couldn’t verify the canvas pixels.'
        throw Error(why + ' Look at the canvas before making another stroke.')
      }
      const id = source.id
      if (to === 'out') {
        const updated = await this.windows(app.name)
        if (updated.length !== wins.length+1 || !updated.some(w => !wins.some(prev => prev.id === w.id)))
          throw Error('I couldn’t verify the new tab window.')
      } else if (row(after.tree,id) >= 0 || row(before.tree,id) < 0 || !id) {
        // A point can now be occupied by another row. Verify the original
        // element rather than whichever item moved into the vacant spot.
        const hit = (await resolve([id ? { id } : from]))[0]!
        const value = hit.percent ?? Number(hit.value)
        if (slider !== undefined ? !Number.isFinite(value) || Math.abs(value-slider) > 5 :
          hit.value === source.value && isDeepStrictEqual(hit.frame,source.frame) && row(before.tree,id) === row(after.tree,id))
          throw Error('I couldn’t verify the drop. I won’t repeat it.')
      } else if (slider !== undefined) throw Error('I couldn’t verify the slider value.')
      return after
    }
  }
}
