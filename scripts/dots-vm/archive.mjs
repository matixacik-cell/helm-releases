/**
 * The Heroes' program as one .tgz the app carries and uploads by itself (docs/HANDOFF-hero-computer.md). Plain JS, so it
 * is the same on a Mac and on a Windows build machine: modes and line endings are set here, not taken from the disk.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'

const TEXT = /(\.(sh|mjs|cjs|js|json|md|txt|css|html)|(^|\/)(helm-[a-z-]+|VERSION))$/

function header(name, size, mode) {
  const h = Buffer.alloc(512)
  let prefix = ''
  if (Buffer.byteLength(name) > 100) {
    const cut = name.lastIndexOf('/', 155)
    prefix = name.slice(0, cut)
    name = name.slice(cut + 1)
    if (cut < 0 || Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) throw new Error(`path too long for the archive: ${prefix}/${name}`)
  }
  const num = (n, at, len) => h.write(`${n.toString(8).padStart(len - 1, '0')}\0`, at, 'latin1')
  h.write(name, 0)
  num(mode, 100, 8)
  num(0, 108, 8)
  num(0, 116, 8)
  num(size, 124, 12)
  num(0, 136, 12) // no dates: the same program gives the same file
  h.write('        0ustar\x0000', 148, 'latin1')
  h.write(prefix, 345)
  let sum = 0
  for (const b of h) sum += b
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1')
  return h
}

export function writeArchive(dir, file) {
  const parts = []
  const names = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)).split(sep).join('/')).filter((n) => !n.endsWith('.map')).sort()
  for (const name of names) {
    let data = readFileSync(join(dir, name))
    if (TEXT.test(name) && !data.includes(0)) data = Buffer.from(data.toString('utf8').replace(/\r\n/g, '\n'))
    const program = data.subarray(0, 2).toString('latin1') === '#!'
    parts.push(header(name, data.length, program ? 0o755 : 0o644), data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  parts.push(Buffer.alloc(1024))
  writeFileSync(file, gzipSync(Buffer.concat(parts), { level: 9 }))
  return names.length
}

/** Every file in such an archive (the release check reads them all). */
export function readArchive(file) {
  const b = gunzipSync(readFileSync(file))
  const text = (at, len) => b.subarray(at, at + len).toString('utf8').replace(/\0.*$/s, '')
  const out = []
  for (let at = 0; at + 512 <= b.length && b[at]; ) {
    const size = parseInt(text(at + 124, 12), 8)
    const prefix = text(at + 345, 155)
    out.push({ name: `${prefix ? `${prefix}/` : ''}${text(at, 100)}`, mode: parseInt(text(at + 100, 8), 8), data: b.subarray(at + 512, at + 512 + size) })
    at += 512 + Math.ceil(size / 512) * 512
  }
  return out
}
