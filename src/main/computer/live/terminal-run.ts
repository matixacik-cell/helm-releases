import { watch } from 'node:fs'
import { access, mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { WindowRef } from './window-tools'

const quote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'"

export interface TerminalRun {
  input: string
  detect?: { input: string; shell: Promise<'bash' | 'zsh' | 'other' | undefined> }
  started: Promise<boolean>
  finished: Promise<number | undefined>
  abandon(): void
}

export type RunInTerminal = (window: WindowRef, command: string, send: (text: string) => Promise<unknown>) => Promise<void>

/** Source the command in the terminal's own interactive shell. The small
 * executable identifies the shell and returns its numeric exit status. */
export class TerminalRuns {
  private readonly busy = new Set<string>()

  async prepare(window: WindowRef, command: string): Promise<TerminalRun> {
    const key = window.app + '\0' + window.id
    if (this.busy.has(key)) throw Error('A command is already running in that terminal.')
    if (this.busy.size >= 16) throw Error('There are already 16 terminal commands running.')
    this.busy.add(key)
    let dir: string | undefined
    try {
      dir = await mkdtemp('/tmp/hl-')
      const helper = join(dir, 'p')
      const script = join(dir, 'r')
      const status = join(dir, 'status')
      const detected = join(dir, 'shell')
      const marker = join(dir, 'started')
      const publish = (name: string) => ' > ' + quote(name + '.tmp') + ' && /bin/mv -f ' + quote(name + '.tmp') + ' ' + quote(name)
      const literal = quote(command)
      await Promise.all([writeFile(helper, [
        '#!/bin/sh',
        'umask 077',
        'if [ "$#" -eq 1 ]; then',
        '  printf "%s\\n" "$1"' + publish(status),
        '  exit "$1"',
        'fi',
        'parent=$(/bin/ps -p "$PPID" -o comm=)',
        'case "${parent##*/}" in',
        '  bash|-bash) shell=bash ;;',
        '  zsh|-zsh) shell=zsh ;;',
        '  *) shell=other ;;',
        'esac',
        'printf "%s\\n" "$shell"' + publish(detected)
      ].join('\n') + '\n', { mode: 0o700, flag: 'wx' }), writeFile(script, [
        '/bin/rm -f ' + quote(script),
        ': > ' + quote(marker),
        'if [ -n "${ZSH_VERSION-}" ]; then',
        '  builtin print -sr -- ' + literal,
        'else',
        '  builtin history -s ' + literal,
        'fi',
        'builtin printf "%s\\n" ' + literal,
        'builtin eval -- ' + literal,
        helper + ' "$?"',
        'return "$?"'
      ].join('\n') + '\n', { mode: 0o600, flag: 'wx' })])
      const folder = dir
      let finish!: (code?: number) => void
      let start!: (ready: boolean) => void
      let found!: (shell?: 'bash' | 'zsh' | 'other') => void
      let closed = false
      const finished = new Promise<number | undefined>(resolve => { finish = resolve })
      const started = new Promise<boolean>(resolve => { start = resolve })
      const shell = new Promise<'bash' | 'zsh' | 'other' | undefined>(resolve => { found = resolve })
      const read = async (path: string) => {
        try {
          const file = await open(path, 'r')
          try {
            const result = await file.read({ buffer: Buffer.alloc(7), length: 7 })
            return result.buffer.subarray(0, result.bytesRead).toString()
          } finally { await file.close() }
        } catch { return '' }
      }
      const check = (file?: string | null) => {
        if (closed) return
        if (!file || file === 'status') void read(status).then(text => {
          if (/^(?:0|[1-9]\d{0,2})\n$/.test(text) && Number(text) <= 255) close(Number(text))
        })
        if (!file || file === 'shell') void read(detected).then(text => {
          const name = text.trim()
          if (name === 'bash' || name === 'zsh' || name === 'other') found(name)
        })
        if (!file || file === 'started') void access(marker).then(() => start(true), () => undefined)
      }
      const watcher = watch(folder, { persistent: false }, (_event, file) => check(file))
      // macOS drops a watch's changes while another watch in Helm opens or closes, so also look once a second.
      const look = setInterval(() => check(), 1000)
      look.unref()
      const timeout = setTimeout(() => close(), 24 * 60 * 60 * 1000)
      timeout.unref()
      const close = (code?: number) => {
        if (closed) return
        closed = true
        clearTimeout(timeout)
        clearInterval(look)
        watcher.close()
        this.busy.delete(key)
        found()
        start(code !== undefined)
        finish(code)
        void rm(folder, { recursive: true, force: true }).catch(() => undefined)
      }
      watcher.on('error', () => close())
      return { input: '. ' + script, detect: { input: helper, shell }, started, finished, abandon: () => close() }
    } catch (error) {
      this.busy.delete(key)
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
  }
}
