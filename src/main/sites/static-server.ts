/**
 * Helm's own tiny web server for plain HTML sites (no npm, no install, works the
 * same on Mac and Windows). Serves one folder: never anything outside it (a link that leads out
 * counts as outside), nothing hidden (.git, .env) and no key files.
 */
import { closeSync, createReadStream, fstatSync, openSync, realpathSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { extname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream'
import { secretFile } from '../together/git'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.pdf': 'application/pdf',
  '.webmanifest': 'application/manifest+json'
}

/** The file a URL path means inside `root`, or null when it would leave the folder. */
export function resolveInRoot(root: string, urlPath: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0]?.split('#')[0] ?? '/')
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null
  // On Windows "name:stream" opens the same file under another name.
  if (process.platform === 'win32' && decoded.includes(':')) return null
  const base = resolve(root)
  const full = resolve(base, '.' + normalize('/' + decoded))
  if (full !== base && !full.startsWith(base + sep)) return null
  return full
}

/** May this path inside the site be served? No hidden files or folders and no key files. */
function isPublic(rel: string): boolean {
  const parts = rel.split(/[\\/]/)
  // `.well-known` is public by definition; pnpm keeps the packages themselves in node_modules/.pnpm.
  return !secretFile(rel) && parts.every((p, i) => !p.startsWith('.') || p === '.well-known' || (p === '.pnpm' && parts[i - 1] === 'node_modules'))
}

/** Opens `file` when it is a public file of the site, judged by where it really is, not by how it is spelled. */
function openPublic(root: string, file: string): number | null {
  let fd: number | null = null
  try {
    const real = realpathSync.native(file)
    const rel = relative(realpathSync.native(root), real)
    if (!rel || isAbsolute(rel) || rel.split(sep)[0] === '..') return null
    if (!isPublic(rel) || !isPublic(relative(resolve(root), file))) return null
    if (!statSync(real).isFile()) return null
    fd = openSync(real, 'r')
    if (fstatSync(fd).isFile()) return fd
  } catch {
    // not there, or not readable
  }
  if (fd !== null) closeSync(fd)
  return null
}

/** The open file a URL path means: itself, its folder's index.html, or "/about" -> about.html (pretty URLs). */
function fileFor(root: string, urlPath: string): { fd: number; path: string } | null {
  const full = resolveInRoot(root, urlPath)
  if (!full) return null
  for (const path of [full, join(full, 'index.html'), full + '.html']) {
    const fd = openPublic(root, path)
    if (fd !== null) return { fd, path }
  }
  return null
}

export function startStaticServer(root: string, port: number, host: string, log: (line: string) => void): Promise<Server> {
  const server = createServer((req, res) => {
    const file = fileFor(root, req.url ?? '/')
    if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) {
      if (file) closeSync(file.fd)
      res.writeHead(file ? 405 : 404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(file ? 'Method not allowed' : 'Not found')
      log(`${req.method} ${req.url} 404`)
      return
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file.path).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' })
    if (req.method === 'HEAD') {
      closeSync(file.fd)
      return void res.end()
    }
    // pipeline also closes the file when the visitor goes away halfway.
    pipeline(createReadStream(file.path, { fd: file.fd }), res, () => undefined)
  })
  server.keepAliveTimeout = 2_000
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolvePromise(server))
  })
}
