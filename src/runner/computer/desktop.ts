import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { BadCommandError } from '../../main/browser/commands'
import type { ScreenIn } from '@shared/dot-screen'

const execute = promisify(execFile)
const FILE_APPS = { files: 'pcmanfm', editor: 'mousepad', images: 'ristretto', office: 'libreoffice' } as const
const INPUT_CLASSES = /(^|[.])(pcmanfm|mousepad|ristretto|libreoffice[\w-]*)([.]|$)/i
const SCREEN_LIMIT = 850_000

const XK: Record<string, string> = {
  Alt: 'Alt_L', Control: 'Control_L', Shift: 'Shift_L', Meta: 'Super_L', Escape: 'Escape', Backspace: 'BackSpace',
  Enter: 'Return', ' ': 'space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  PageUp: 'Prior', PageDown: 'Next', Tab: 'Tab', Home: 'Home', End: 'End', Delete: 'Delete', Insert: 'Insert',
  ',': 'comma', '.': 'period', '/': 'slash', ';': 'semicolon', "'": 'apostrophe', '[': 'bracketleft',
  ']': 'bracketright', '-': 'minus', '=': 'equal', '\\': 'backslash', '`': 'grave'
}
const xkey = (key: string): string | undefined => XK[key] ?? (/^[a-zA-Z0-9]$|^F(?:[1-9]|1[0-2])$/.test(key) ? key : undefined)
const button = (b?: string): string => b === 'right' ? '3' : b === 'middle' ? '2' : '1'

export interface DesktopSpec {
  display: number
  user?: string
  profile: string
  width: number
  height: number
  log(line: string): void
}

export class Desktop {
  private stream?: ChildProcess
  private width = 0
  private inputQueue: Promise<void> = Promise.resolve()
  private readonly buttons = new Set<string>()
  private readonly keys = new Map<string, string>()
  private move?: Extract<ScreenIn, { k: 'mouse' }>
  private moving = false

  constructor(private readonly s: DesktopSpec) {}

  private cmd(program: string, args: string[]): [string, string[]] {
    const home = dirname(this.s.profile)
    const env = ['GTK_THEME=Adwaita:dark', `DISPLAY=:${this.s.display}`, `XAUTHORITY=${join(home, '.Xauthority')}`,
      `DBUS_SESSION_BUS_ADDRESS=unix:path=${join(home, '.helm-desktop', 'bus')}`, '/usr/bin/' + program, ...args]
    return this.s.user ? ['sudo', ['-n', '-H', '-u', this.s.user, '--', '/usr/bin/env', ...env]] : ['/usr/bin/env', env]
  }

  private capture(width: number, streaming: boolean): [string, string[]] {
    const { display, width: w, height: h } = this.s
    return this.cmd('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-nostdin', '-filter_threads', '1',
      '-f', 'x11grab', '-framerate', streaming ? (width <= 480 ? '2' : '10') : '1',
      '-video_size', `${w}x${h}`, '-i', `:${display}`, '-vf', `scale=${Math.min(width, w)}:-2`,
      ...(!streaming ? ['-frames:v', '1'] : []), '-c:v', 'mjpeg', '-threads', '1', '-q:v', '5', '-f', 'image2pipe', 'pipe:1'])
  }

  async still(width = 960): Promise<Buffer> {
    const [program, args] = this.capture(width, false)
    const { stdout } = await execute(program, args, { timeout: 5000, maxBuffer: SCREEN_LIMIT, encoding: 'buffer' })
    return stdout
  }

  watch(width: number, frame: (jpeg: Buffer) => void): void {
    if (this.stream && this.width === width) return
    this.stop()
    this.width = width
    const [program, args] = this.capture(width, true)
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'ignore'] })
    this.stream = child
    let tail = Buffer.alloc(0)
    let previous: Buffer | undefined
    const begin = Buffer.from([255, 216])
    const end = Buffer.from([255, 217])
    child.stdout.on('data', (data: Buffer) => {
      if (this.stream !== child) return
      tail = Buffer.concat([tail, data])
      let offset = tail.indexOf(begin)
      while (offset >= 0) {
        const last = tail.indexOf(end, offset + 2)
        if (last < 0) break
        const jpeg = tail.subarray(offset, last + 2)
        if (!previous?.equals(jpeg)) {
          frame(jpeg)
          previous = jpeg
        }
        offset = tail.indexOf(begin, last + 2)
        tail = tail.subarray(offset >= 0 ? offset : last + 2)
        offset = tail.indexOf(begin)
      }
      if (tail.length > SCREEN_LIMIT) tail = Buffer.alloc(0)
    })
    const clear = () => { if (this.stream === child) this.stream = undefined }
    child.on('error', clear)
    child.on('exit', clear)
  }

  stop(): void {
    this.stream?.kill('SIGTERM')
    this.stream = undefined
  }

  private async shell(program: string, args: string[]): Promise<string> {
    const [bin, parameters] = this.cmd(program, args)
    const { stdout } = await execute(bin, parameters, { timeout: 4000, maxBuffer: 100_000 })
    return stdout
  }

  private x(...args: string[]): Promise<string> { return this.shell('xdotool', args) }

  private point(x: number, y: number): string[] {
    return ['mousemove', String(Math.max(0, Math.min(this.s.width - 1, Math.round(x)))),
      String(Math.max(0, Math.min(this.s.height - 1, Math.round(y))))]
  }

  /** Only the authenticated holder may enqueue calls here. Coalesce pointer motion while busy. */
  input(event: ScreenIn, allowed: () => boolean): Promise<void> {
    if (event.k === 'mouse' && event.type === 'move') {
      this.move = event
      if (this.moving) return this.inputQueue
      this.moving = true
      return this.enqueue(async () => {
        try {
          while (this.move && allowed()) {
            const m = this.move
            this.move = undefined
            await this.x(...this.point(m.x, m.y))
          }
        } finally { this.move = undefined; this.moving = false }
      })
    }
    return this.enqueue(async () => { if (allowed()) await this.apply(event) })
  }

  private enqueue(f: () => Promise<void>): Promise<void> {
    const next = this.inputQueue.then(f)
    this.inputQueue = next.catch(() => undefined)
    return next
  }

  private async apply(m: ScreenIn): Promise<void> {
    switch (m.k) {
      case 'mouse': {
        const b = button(m.button)
        if (m.type === 'down') this.buttons.add(b)
        else this.buttons.delete(b)
        await this.x(...this.point(m.x, m.y), m.type === 'down' ? 'mousedown' : 'mouseup', b)
        return
      }
      case 'tap':
        await this.x(...this.point(m.x, m.y), 'click', '1')
        return
      case 'wheel': {
        const delta = Math.abs(m.dy) >= Math.abs(m.dx) ? m.dy : m.dx
        if (!delta) return
        const b = Math.abs(m.dy) >= Math.abs(m.dx) ? (delta > 0 ? '5' : '4') : (delta > 0 ? '7' : '6')
        await this.x(...this.point(m.x, m.y), 'click', '--repeat', String(Math.min(10, Math.max(1, Math.round(Math.abs(delta) / 80)))), b)
        return
      }
      case 'key': {
        const code = m.code || m.key
        const key = this.keys.get(code) ?? xkey(m.key) ?? (m.text?.length === 1 ? `U${m.text.codePointAt(0)!.toString(16)}` : undefined)
        if (!key) return
        if (m.type === 'down') this.keys.set(code, key)
        else this.keys.delete(code)
        await this.x(m.type === 'down' ? 'keydown' : 'keyup', key)
        return
      }
      case 'text':
        await this.paste(m.text)
    }
  }

  async readClipboard(): Promise<string> {
    return (await this.shell('xclip', ['-selection', 'clipboard', '-out'])).slice(0, 8000)
  }

  private async paste(text: string): Promise<void> {
    const app = (await this.activeWindow()).app
    const terminal = /xterm/i.test(app)
    const selection = terminal ? 'primary' : 'clipboard'
    const [bin, args] = this.cmd('env', ['LC_ALL=C', '/usr/bin/xclip', '-selection', selection, '-in', '-quiet'])
    const child = spawn(bin, args, { stdio: ['pipe', 'ignore', 'pipe'], timeout: 5000 })
    try {
      // GTK can request the offered target types before fetching the text. Keep the selection
      // alive across those requests and only press Paste after xclip owns it.
      await new Promise<void>((ready, fail) => {
        let diagnostic = ''
        child.once('error', fail)
        child.once('exit', () => fail(new Error('Could not paste into this desktop.')))
        child.stderr.on('data', (data: Buffer) => {
          diagnostic = (diagnostic + data.toString()).slice(-400)
          if (diagnostic.includes('Waiting for selection requests')) ready()
        })
        child.stdin.on('error', fail)
        child.stdin.end(text)
      })
      await this.x('key', '--clearmodifiers', terminal ? 'shift+Insert' : /xfce4-terminal/i.test(app) ? 'ctrl+shift+v' : 'ctrl+v')
    } finally {
      // A paste into a sign-in field should not leave a persistent remote selection.
      setTimeout(() => child.kill('SIGTERM'), 1200).unref?.()
    }
  }

  release(): void {
    this.move = undefined
    void this.enqueue(async () => {
      const inputs = [
        ...[...this.keys.values()].flatMap((key) => ['keyup', key]),
        ...[...this.buttons].flatMap((b) => ['mouseup', b])
      ]
      this.keys.clear()
      this.buttons.clear()
      if (inputs.length) await this.x(...inputs)
    }).catch(() => undefined)
  }

  private async activeWindow(): Promise<{ id: number; app: string }> {
    const id = Number((await this.x('getactivewindow')).trim())
    const windows = await this.shell('wmctrl', ['-lx'])
    const row = windows.split('\n').map((line) => line.trim().split(/\s+/, 4)).find(([win]) => Number(win) === id)
    return { id, app: row?.[2] ?? '' }
  }

  async focusBrowser(): Promise<void> {
    const row = (await this.shell('wmctrl', ['-lx'])).split('\n').find((line) => /\bchromium\b|\bgoogle-chrome\b/i.test(line))
    if (row) await this.shell('wmctrl', ['-ia', row.split(/\s+/)[0]!])
  }

  async tool(args: Record<string, unknown>, approve: (what: string) => Promise<void>, allowed: () => boolean): Promise<unknown> {
    const check = () => { if (!allowed()) throw new BadCommandError('Your desktop is with the owner right now.') }
    check()
    switch (args.action) {
      case 'screenshot': {
        const width = Math.min(960, this.s.width)
        const height = 2 * Math.round(this.s.height * width / this.s.width / 2)
        return { image: (await this.still(width)).toString('base64'), mimeType: 'image/jpeg', width, height }
      }
      case 'windows':
        return (await this.shell('wmctrl', ['-lx'])).trim()
      case 'focus':
        if (typeof args.window !== 'string' || !/^0x[0-9a-f]{1,8}$/i.test(args.window)) throw new BadCommandError('Use a window ID from windows.')
        await this.shell('wmctrl', ['-ia', args.window])
        return 'Window focused.'
      case 'open': {
        const app = typeof args.app === 'string' && Object.hasOwn(FILE_APPS, args.app) ? args.app as keyof typeof FILE_APPS : undefined
        if (!app) throw new BadCommandError('Open files, editor, images or office. Use the browser or terminal tool for those apps.')
        const file = typeof args.file === 'string' ? args.file : ''
        if (file.length > 300 || file.startsWith('/') || file.split('/').includes('..')) throw new BadCommandError('Give a path relative to ~/files.')
        const home = dirname(this.s.profile)
        const script = 'set -eu; cd "$HOME/files"; target=$(realpath -e -- "${2:-.}"); case "$target" in "$PWD"|"$PWD"/*) ;; *) exit 5;; esac; if [ "$1" != pcmanfm ]; then [ -f "$target" ] || [ -z "$2" ] || exit 5; fi; if [ -n "$2" ] || [ "$1" = pcmanfm ]; then exec "$1" "$target"; fi; exec "$1"'
        const [bin, parameters] = this.cmd('sh', ['-c', script, 'helm-desktop', FILE_APPS[app], file])
        const [pathBin, pathArgs] = this.cmd('realpath', ['-e', '--', join(home, 'files', file)])
        const { stdout } = await execute(pathBin, pathArgs, { timeout: 2000 }).catch(() => { throw new BadCommandError('That local file does not exist.') })
        const path = stdout.trim()
        if (path !== join(home, 'files') && !path.startsWith(join(home, 'files') + '/')) throw new BadCommandError('Open files inside ~/files.')
        if (file && (app === 'files' || (app === 'images' && !/\.(png|jpe?g|gif|webp|bmp)$/i.test(file)) ||
          (app === 'editor' && !/\.(txt|md|log|csv|json|yaml|yml|xml|ini)$/i.test(file)) || app === 'office')) {
          throw new BadCommandError('Open local text or image files in their viewer. Use the Files launcher to show your work folder.')
        }
        check()
        const child = spawn(bin, parameters, { stdio: 'ignore' })
        child.on('error', (err) => this.s.log(err.message))
        child.unref()
        return `Opened ${app}.`
      }
      case 'click':
      case 'type':
      case 'key': {
        const info = await this.activeWindow()
        if (!INPUT_CLASSES.test(info.app)) throw new BadCommandError('Use this input only in the local file apps. Use browser_needs_you for sign-in, passwords, codes or CAPTCHAs.')
        await approve(`Use ${String(args.action)} in ${info.app.slice(0, 60)}?`)
        check()
        if ((await this.activeWindow()).id !== info.id) throw new BadCommandError('The active window changed.')
        if (args.action === 'click' && typeof args.x === 'number' && typeof args.y === 'number' && Number.isFinite(args.x) && Number.isFinite(args.y)) {
          const scale = this.s.width / Math.min(960, this.s.width)
          await this.x(...this.point(args.x * scale, args.y * scale), 'click', '1')
        }
        else if (args.action === 'type' && typeof args.text === 'string' && args.text.length <= 2000) await this.x('type', '--clearmodifiers', '--', args.text)
        else if (args.action === 'key' && typeof args.key === 'string' && /^(?:(?:ctrl|shift|alt)\+){0,3}(?:[a-z0-9]|Return|Escape|Tab|Up|Down|Left|Right|BackSpace|Home|End)$/i.test(args.key)) await this.x('key', '--clearmodifiers', args.key)
        else throw new BadCommandError('Give coordinates, text, or a key combo for this action.')
        return 'Input sent.'
      }
      default:
        throw new BadCommandError('Use screenshot, windows, focus, open, click, type or key.')
    }
  }
}
