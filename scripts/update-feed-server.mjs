#!/usr/bin/env node
/**
 * A tiny local update feed for testing auto-update (never used by real users).
 * Serves one folder over plain HTTP: GET/HEAD, byte ranges, no listing, optional throttle
 * (`--rate <bytes/s>`: a slow line for progress and resume tests).
 *
 *   node scripts/update-feed-server.mjs <folder> [--port 8765] [--host 127.0.0.1]
 *
 * Point a test app at it with HELM_UPDATE_URL=http://<host>:<port>
 * (use --host 0.0.0.0 to reach it from the Windows PC over Tailscale).
 */
import { closeSync, createReadStream, existsSync, openSync, readSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const TYPES = { '.json': 'application/json', '.yml': 'text/yaml', '.sig': 'text/plain', '.zip': 'application/zip', '.exe': 'application/octet-stream' }

/**
 * Sends `file` bytes [start, end] at most `rate()` bytes per second (0 = full speed).
 * Stops when the client goes away (a quit mid-download).
 */
function sendThrottled(res, file, start, end, rate) {
  const fd = openSync(file, 'r')
  let pos = start
  const done = () => {
    try {
      closeSync(fd)
    } catch {
      // closed already
    }
  }
  res.on('close', done)
  const tick = () => {
    if (res.destroyed) return done()
    if (pos > end) return void res.end(done)
    const bps = rate()
    const n = Math.min(bps > 0 ? Math.max(1024, Math.floor(bps / 20)) : 1024 * 1024, end - pos + 1)
    const buf = Buffer.alloc(n)
    readSync(fd, buf, 0, n, pos)
    pos += n
    const ok = res.write(buf)
    const next = () => (bps > 0 ? setTimeout(tick, 50) : setImmediate(tick))
    if (ok) next()
    else res.once('drain', next)
  }
  tick()
}

/**
 * Serve `dir`. Resolves to { url, port, close(), hits, setRate(bytesPerSec) } once listening.
 * `bytesPerSec` throttles .zip/.exe downloads (tests of progress and resume); 0 = full speed.
 */
export function serveFolder(dir, { host = '127.0.0.1', port = 0, log = false, bytesPerSec = 0 } = {}) {
  const root = resolve(dir)
  const hits = []
  let rate = bytesPerSec
  const throttled = (name) => rate > 0 && /\.(zip|exe)$/i.test(name)
  const server = createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname).replace(/^\/+/, '')
    hits.push(`${req.method} /${name}${req.headers.range ? ` ${req.headers.range}` : ''}`)
    if (log) console.log(`feed: ${req.method} /${name}${req.headers.range ? ` (${req.headers.range})` : ''}`)
    // One flat folder: no subpaths, no dot-dot.
    if (!name || name !== basename(name) || name.startsWith('.')) return void res.writeHead(404).end()
    const file = join(root, name)
    if (!existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end()
    const size = statSync(file).size
    const ext = name.slice(name.lastIndexOf('.'))
    const headers = { 'Content-Type': TYPES[ext] ?? 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' }
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '')
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : size - Number(range[2])
      let end = range[1] && range[2] ? Number(range[2]) : size - 1
      start = Math.max(0, start)
      end = Math.min(size - 1, end)
      if (start > end) return void res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end()
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 })
      if (req.method === 'HEAD') return void res.end()
      if (throttled(name)) return void sendThrottled(res, file, start, end, () => rate)
      return void createReadStream(file, { start, end }).pipe(res)
    }
    res.writeHead(200, { ...headers, 'Content-Length': size })
    if (req.method === 'HEAD') return void res.end()
    if (throttled(name)) return void sendThrottled(res, file, 0, size - 1, () => rate)
    createReadStream(file).pipe(res)
  })
  return new Promise((ok) =>
    server.listen(port, host, () => {
      const p = server.address().port
      ok({
        url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${p}`,
        port: p,
        hits,
        setRate: (bps) => (rate = bps),
        close: () =>
          new Promise((r) => {
            server.closeAllConnections?.()
            server.close(() => r())
          })
      })
    })
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d)
  const dir = args.find((a, i) => !a.startsWith('--') && !['--port', '--host', '--rate'].includes(args[i - 1]))
  if (!dir) {
    console.error('usage: node scripts/update-feed-server.mjs <folder> [--port 8765] [--host 127.0.0.1]')
    process.exit(2)
  }
  const s = await serveFolder(dir, { host: opt('--host', '127.0.0.1'), port: Number(opt('--port', 8765)), log: true, bytesPerSec: Number(opt('--rate', 0)) })
  console.log(`feed: serving ${resolve(dir)} on port ${s.port} (HELM_UPDATE_URL=${s.url})`)
}
