#!/usr/bin/env node
/**
 * Small full-screen programs for the terminal test (no AI, no network):
 *   node fake-tui.mjs trust <log>    Claude Code's folder question: keyboard only, logs every byte it gets
 *   node fake-tui.mjs mouse <log> [drag]  asks the terminal for mouse reports (drag = movement with a button held too) and logs them
 *   node fake-tui.mjs redraw <n> [hz] [heavy]  repaints the whole screen n times at hz (default 30), then prints the time it took;
 *     heavy = every character in its own colour
 */
import { appendFileSync } from 'node:fs'

const [mode, a, b, c] = process.argv.slice(2)
const heavy = c === 'heavy'
const out = (s) => process.stdout.write(s)
const log = (file, s) => appendFileSync(file, s + '\n')
const hex = (buf) => [...buf].map((x) => x.toString(16).padStart(2, '0')).join(' ')

function raw(onData) {
  process.stdin.setRawMode(true)
  process.stdin.resume()
  process.stdin.on('data', onData)
}
const quit = (code = 0) => {
  process.stdin.setRawMode?.(false)
  process.exit(code)
}

if (mode === 'trust') {
  let pick = 0
  const options = ['No, exit', 'Yes, I trust this folder']
  const draw = () => {
    out('\x1b[2J\x1b[H')
    out('Accessing workspace:\r\n\r\nQuick safety check.\r\n\r\n')
    options.forEach((o, i) => out(`${i === pick ? '> ' : '  '}${o}\r\n`))
    out('\r\nEnter to confirm\r\n')
  }
  draw()
  raw((d) => {
    log(a, hex(d))
    const s = d.toString('latin1')
    if (s === '\x1b[B' || s === '\x1b[A') pick = pick === 0 ? 1 : 0
    if (s === '\r') {
      out(`\r\nCHOSE:${options[pick]}\r\n`)
      quit()
    }
    draw()
  })
} else if (mode === 'mouse') {
  const kind = b === 'drag' ? 1002 : 1000
  out(`\x1b[?${kind}h` + '\x1b[?1006h\x1b[2J\x1b[HMOUSE-READY\r\n')
  raw((d) => {
    const s = d.toString('latin1')
    log(a, JSON.stringify(s))
    if (s === 'q') {
      out(`\x1b[?1006l\x1b[?${kind}l`)
      quit()
    }
  })
} else if (mode === 'redraw') {
  const total = Number(a) || 300
  const gap = 1000 / (Number(b) || 30)
  const started = Date.now()
  const rows = process.stdout.rows || 24
  const cols = process.stdout.columns || 80
  let n = 0
  out('\x1b[?1049h\x1b[?25l')
  const paint = () => {
    n++
    let s = '\x1b[H'
    for (let r = 0; r < rows; r++) {
      const text = `frame ${n} row ${r} `.padEnd(cols, '.').slice(0, cols)
      if (heavy) {
        // Every character its own colour: what a coloured diff or a syntax-highlighted screen costs at worst.
        for (let c2 = 0; c2 < text.length; c2++) s += `\x1b[38;5;${16 + ((n + r + c2) % 216)}m${text[c2]}`
        s += r < rows - 1 ? '\r\n' : ''
      } else {
        s += `\x1b[38;5;${16 + ((n + r) % 216)}m${text}${r < rows - 1 ? '\r\n' : ''}`
      }
    }
    out(s + '\x1b[0m')
    if (n >= total) {
      out('\x1b[?25h\x1b[?1049l')
      console.log(`REDRAW-DONE ${Date.now() - started}`)
      process.exit(0)
    }
    setTimeout(paint, gap)
  }
  paint()
}
