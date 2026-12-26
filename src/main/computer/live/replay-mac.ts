import { lookup, probe } from '../native-fixtures'
import { FakeComputer, type FakeElement } from '../../../../scripts/lib/fake-computer.mjs'

type App = FakeComputer['front']
const button = (label: string, id = 'e901'): FakeElement => ({ role: 'AXButton', label, id })
export type LaunchState = 'cold' | 'front' | 'windowless' | 'minimized' | 'hidden' | 'ignores' | 'stuck' | 'unreadable'

export type Scene = 'prompt' | 'settings' | 'thread' | 'refusing' | 'painted' | 'ghost' | 'number' | 'electron' | 'early' | 'late' | 'normal' | 'empty' | 'partial' | 'launch' | 'window' | 'changing' | 'dialog' |
  'windows' | 'similar' | 'missing' | 'misheard' | 'blur' | 'list' | 'parts' | 'question' | 'writing' | 'chain' | 'correction' | 'video' | 'search' | 'note'

// Extra behaviours only in the replay battery. No shell, browser or desktop.
export class ReplayMac extends FakeComputer {
  readonly discord = this.get('Discord')
  readonly studio = this.get('Spotify')
  readonly snapshots: unknown[] = []
  readonly controls: unknown[] = []
  launch?: { elapsed: number; ready: boolean }
  textAsked = false
  private n = 0
  private timers: NodeJS.Timeout[] = []
  get(name: string) { return this.apps.find(a => a.name === name)! }
  constructor(readonly scene: Scene) {
    super({ live: true, closed: ['Weather'] })
    this.studio.name = 'BambuStudio'
    this.studio.root.children = [button('Save', 'e950')]
    for (const name of ['Weather', 'Orbit Chat', 'Orbit Work', 'Studio Bot', 'ChatGPT', 'Claude']) {
      const pid = 300 + this.apps.length
      this.apps.push({ ...this.studio, pid, name, bundleId: 'test.app' + pid, window: name,
        root: { id: 'e' + pid, role: 'AXWindow', label: name, children: [] } })
    }
    this.discord.root.children = scene === 'empty' ? [] : [button('Latest chat'), button('Latest image', 'e902')]
    if (scene === 'prompt') this.get('ChatGPT').root.children = [
      { id: 'e940', role: 'AXButton', label: 'New chat' },
      { id: 'e941', role: 'AXTextArea', label: 'Message ChatGPT', value: '' }
    ]
    if (scene === 'settings') this.get('Claude').root.children = [button('Settings…', 'e942')]
    if (scene === 'thread') this.discord.root.children = [button('Latest DM thread'), button('Older DM thread', 'e902')]
    if (this.painted) this.windowFrames.set(this.get('Google Chrome').pid * 10, [1600, 140, 640, 400])
    if (scene === 'ghost' || scene === 'number') {
      // Feed the Swift resolver the captured bad record and its real window owner.
      const hit = lookup(scene === 'number' ? '79337' : 'Discord')
      if (hit.lookupPid !== -1 || hit.pid !== 79337) throw new Error('Failed to recover the real Discord process')
      this.discord.pid = hit.pid
      this.discord.root.children = [button('Latest thread'), button('Second latest thread', 'e902')]
    }
    if (scene === 'electron') this.discord.root.children = []
    if (scene === 'windows') this.discord.window = 'Work'
    if (['list', 'parts', 'dialog'].includes(scene)) this.discord.root.children = [button('More')]
    if (['video', 'search'].includes(scene)) this.front = this.get('Google Chrome')
    this.windowFrames.set(this.discord.pid * 10, [1600, 140, 640, 400])
    this.windowFrames.set(this.studio.pid * 10, [1600, 140, 640, 400])
  }

  private show(app: App, controls: FakeElement[]) {
    app.root.children = controls
    this.onEvent({ event: 'changes', app: { pid: app.pid, name: app.name, bundleId: app.bundleId },
      changes: controls.map(c => c.id + ' ' + c.role.slice(2).toLowerCase() + ' "' + c.label + '"').join('\n') })
  }
  close() { this.timers.forEach(clearTimeout) }

  get painted() { return this.scene === 'refusing' || this.scene === 'painted' }
  played = false
  submitted = ''
  readonly reader = {
    read: async () => {
      if (this.painted) {
        const labels = this.played ? ['YouTube', 'Red Kite', 'Pause video'] :
          this.log.some(e => e.query) ? ['YouTube', 'Red Kite · latest video', 'Older uploads'] :
          ['Address and search bar', 'Bookmarks', 'New tab']
        return labels.map((text, i) => ({ text, x: 65, y: 30 + 90 * i, w: 60, h: 20 }))
      }
      const labels = this.scene === 'partial' ? ['MakerWorld', 'LEGO brick'] : ['Latest chat', 'Latest image']
      return labels.map((text, i) => ({ text, x: 65 + i * 335, y: 86 + i * 134, w: 40, h: 20 }))
    }
  }

  // The helper's virtual-clock fixture runs the production reopen policy.
  // Activation by itself never creates a window or restores a minimized one.
  private initial?: { app: App; state: LaunchState; title: string }
  prepareLaunch(name: string, state: LaunchState) {
    const app = this.get(name)
    if (state === 'cold') this.closed.add(name.toLowerCase())
    else this.closed.delete(name.toLowerCase())
    this.front = state === 'front' ? app : this.apps.find(other => other !== app && !this.closed.has(other.name.toLowerCase()))!
    this.initial = { app, state, title: app.window }
    if (!['cold', 'front', 'unreadable'].includes(state)) app.window = ''
  }

  override async one(...args: Parameters<FakeComputer['one']>) {
    const [action] = args
    const init = this.initial
    if (init && action?.do === 'open_app' && action.app === init.app.name && !init.app.window) {
      // A helper predating reopen only confirms foreground activation.
      // That can unhide an app, but cannot create or unminimize a window.
      const pid = init.app.pid
      const result = probe({ runningWindow: init.state, target: pid, workspacePid: pid, fronts: [] })
      if (result.elapsed) await new Promise(resolve => setTimeout(resolve, result.elapsed))
      if (result.ready || (result.activated && init.state === 'hidden')) init.app.window = init.title
    }
    return super.one(...args)
  }

  override async handle(req: Record<string, unknown>, gen?: number) {
    const action = (req.actions as { do: string; app?: string; keys?: string; id?: string; x?: number; y?: number }[] | undefined)?.[0]
    const init = this.initial
    if (init && req.cmd === 'tree' && init.state === 'unreadable')
      return { ok: true, result: { text: '', count: 0, textAvailable: false } }
    if (req.cmd === 'act') this.snapshots.push(req.snapshot)
    if (req.cmd === 'control' && req.on) this.controls.push(req.app)
    if (req.cmd === 'tree' && this.scene === 'electron' && !this.textAsked) {
      const after = { role: 'AXWindow', children: [{ role: 'AXButton', title: 'Latest chat' }] }
      const result = probe({ before: this.discord.root, after, delay: 75 })
      this.textAsked = result.asked
      if (result.asked && result.available) this.discord.root.children = [button('Latest chat')]
    }
    if (action?.do === 'open_app' && (this.scene === 'early' || this.scene === 'late')) {
      const windowMs = this.scene === 'early' ? 300 : 5000
      const app = this.get('Weather')
      app.window = ''
      const wait = probe({ windowMs, snapshot: req.snapshot })
      this.launch = wait
      this.timers.push(setTimeout(() => { app.window = app.name; this.show(app, [button('Weather')]) }, windowMs))
      await new Promise(r => setTimeout(r, wait.elapsed))
    }
    if (this.scene === 'empty' && req.cmd === 'control' && req.on)
      return { ok: false, error: 'Tinihero could not check for your input in Discord. Read the app again.' }
    if (action?.do === 'open_app' && this.scene === 'launch') await new Promise(r => setTimeout(r, 5000))
    if (action?.do === 'open_app' && this.scene === 'window') {
      const app = this.get(action.app!)
      app.window = ''
      await new Promise(r => setTimeout(r, 260))
      app.window = app.name
    }
    if (this.scene === 'changing' && req.cmd === 'tree') this.discord.root.children![2] = {
      id: 'e905', role: 'AXStaticText', label: 'Updated ' + ++this.n
    }
    if (this.painted && req.cmd === 'tree') return { ok: true, result: { count: 0, text: '', refused: this.scene === 'refusing' } }
    const result = await super.handle(req, gen)
    if (this.painted && action?.do === 'click' && action.x === 1695 && action.y === 270 && this.log.some(e => e.query))
      this.played = true
    if (this.scene === 'prompt') {
      const field = this.get('ChatGPT').root.children![1]!
      if (action?.id === 'e940') this.setFocus(this.front, field)
      if (action?.keys === 'return' && field.value) {
        this.submitted = field.value
        this.show(this.front, [button('Stop generating')])
      }
    }
    if (this.scene === 'settings' && (action?.keys === 'cmd+,' || action?.id === 'e942')) {
      this.front.window = 'Settings'
      this.show(this.front, [{ id: 'e943', role: 'AXHeading', label: 'User Settings' }])
      Object.assign(result.result as object, { changes: 'Gone (94): e942 button Settings; …' })
    }
    if (this.scene === 'thread' && action?.id === 'e901') this.front.window = 'Latest DM thread'
    const data = result.result as { text?: string; apps?: App[] } | undefined
    if (init && !init.app.window && data) {
      const row = data.apps?.find(a => a.pid === init.app.pid)
      if (row) Object.assign(row, { hidden: init.state === 'hidden', windows: [] })
    }
    if (this.scene === 'electron' && data && (req.cmd === 'tree' || req.cmd === 'app')) {
      Object.assign(data, { textMode: this.textAsked, textAvailable: this.textAsked })
    }
    if (this.scene === 'windows' && data) {
      if (data.text) data.text = data.text.replace('\n', ' (2 windows)\n')
      const row = data.apps?.find(a => a.pid === this.discord.pid)
      if (row) Object.assign(row, { windows: [{ title: 'Work' }, { title: 'Personal' }] })
    }
    if (action?.do === 'scroll' && this.scene === 'list') this.show(this.discord, [button('Older message', 'e903')])
    if (action?.do === 'click') {
      if (this.scene === 'dialog') this.show(this.discord, [{ id: 'e906', role: 'AXDialog', label: 'Allow access?', children: [button('Cancel', 'e904')] }])
      if (this.scene === 'blur') this.setFocus(this.get('Notes'), null)
      if (this.scene === 'parts') {
        this.show(this.discord, [button('Loading')])
        this.timers.push(setTimeout(() => this.show(this.discord, [button('Loaded image', 'e907')]), 130))
      }
    }
    return result
  }
}
