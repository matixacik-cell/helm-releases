/**
 * Install a vendor's official program from its own npm package, without npm: ask the npm
 * registry for the newest version, download that package's tarball, unpack it with the
 * system's tar into <userData>/clis/<id>/package. The old copy is replaced only once the new
 * one is unpacked and has the program in it. No admin rights (Mac and Windows).
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { IS_WIN, runQuiet } from '../platform'

export interface InstallProgress {
  text: string
  percent?: number
}

export interface NpmInstall {
  /** Where Helm keeps it: <userData>/clis/<id>. */
  dir: string
  /** The package whose `latest` version is wanted ("@openai/codex"). */
  latestOf: string
  /** The tarball to fetch for that version: package name + file version. */
  tarball: (version: string) => { pkg: string; version: string }
  /** The program inside the unpacked package (null = not there). */
  check: (pkgDir: string) => string | null
  /** For the progress line ("Codex"). */
  name: string
}

const REGISTRY = 'https://registry.npmjs.org'

export async function installFromNpm(
  spec: NpmInstall,
  onProgress: (p: InstallProgress) => void,
  opts: { fetchImpl?: typeof fetch; registry?: string; signal?: AbortSignal } = {}
): Promise<void> {
  const f = opts.fetchImpl ?? fetch
  const registry = (opts.registry ?? process.env.HELM_SUBS_REGISTRY ?? REGISTRY).replace(/\/+$/, '')
  onProgress({ text: `Finding the newest ${spec.name}…` })
  const meta = await f(`${registry}/${spec.latestOf}/latest`, { signal: opts.signal ?? AbortSignal.timeout(20_000) })
  if (!meta.ok) throw new Error(`Could not reach the download server (${meta.status}).`)
  const latest = String(((await meta.json()) as { version?: unknown }).version ?? '')
  if (!/^\d+\.\d+\.\d+/.test(latest)) throw new Error(`The download server gave no ${spec.name} version.`)
  const t = spec.tarball(latest)
  const base = t.pkg.split('/').pop()!
  const url = `${registry}/${t.pkg}/-/${base}-${t.version}.tgz`
  mkdirSync(spec.dir, { recursive: true })
  const tgz = join(spec.dir, `download-${Date.now()}.tgz`)
  const res = await f(url, opts.signal ? { signal: opts.signal } : {})
  if (!res.ok || !res.body) throw new Error(`The ${spec.name} download failed (${res.status}).`)
  const total = Number(res.headers.get('content-length') ?? 0)
  let got = 0
  let lastPct = -1
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      got += chunk.length
      const pct = total > 0 ? Math.floor((got / total) * 100) : undefined
      if (pct !== undefined && pct !== lastPct) {
        lastPct = pct
        onProgress({ text: `Downloading ${spec.name} ${latest}… ${pct}%`, percent: pct })
      }
      cb(null, chunk)
    }
  })
  try {
    await pipeline(Readable.fromWeb(res.body as never), counter, createWriteStream(tgz))
    onProgress({ text: `Unpacking ${spec.name}…`, percent: 100 })
    const fresh = join(spec.dir, `unpack-${Date.now()}`)
    mkdirSync(fresh, { recursive: true })
    await untar(tgz, fresh)
    const pkg = join(fresh, 'package')
    const program = spec.check(pkg)
    if (!program) throw new Error(`The ${spec.name} download did not have the program in it.`)
    if (!IS_WIN && !program.endsWith('.js')) await runQuiet('/bin/chmod', ['+x', program])
    const target = join(spec.dir, 'package')
    rmSync(target, { recursive: true, force: true })
    renameSync(pkg, target)
  } finally {
    // The download and any half-unpacked folder, also from an interrupted install.
    for (const name of existsSync(spec.dir) ? readdirSync(spec.dir) : []) if (name.startsWith('unpack-') || name.endsWith('.tgz')) rmSync(join(spec.dir, name), { recursive: true, force: true })
  }
}

export interface ManifestInstall {
  /** Where Helm keeps it: <userData>/clis/<folder>. */
  dir: string
  /** Who runs the download server, for a line about it ("Google"). */
  vendor: string
  /** Reads the vendor's release server: this computer's newest version, its file and that file's checksum. */
  release: (get: (url: string) => Promise<Response>) => Promise<VendorRelease>
  /** The program's file name in `dir` ("agy", "agy.exe"). */
  bin: string
  /** The file inside a .tar.gz download ("antigravity"); a plain download is the program itself. */
  archiveEntry?: string
  /** For the progress line ("Antigravity CLI"). */
  name: string
  /** The button to press again after a bad download (default "Connect"). */
  again?: string
}

export interface VendorRelease {
  version: string
  url: string
  hash: 'sha512' | 'sha256'
  checksum: string
}

const text = (v: unknown) => (typeof v === 'string' ? v : '')

/** Google's manifest for one computer: `{ version, url, sha512 }`. */
export const manifestRelease = (manifestUrl: string): ManifestInstall['release'] => async (get) => {
  const m = (await (await get(manifestUrl)).json()) as { version?: unknown; url?: unknown; sha512?: unknown }
  return { version: text(m.version), url: text(m.url), hash: 'sha512', checksum: text(m.sha512).toLowerCase() }
}

/** Kimi's release server: `<base>/latest`, then that version's manifest of every computer's file and sha256. */
export const versionsRelease = (base: string, platform: string): ManifestInstall['release'] => async (get) => {
  const version = (await (await get(`${base}/latest`)).text()).trim()
  // It becomes part of an address: nothing but a version may.
  if (!/^\d+\.\d+\.\d+[\w.-]*$/.test(version)) return { version: '', url: '', hash: 'sha256', checksum: '' }
  const folder = `${base}/binaries/${version}`
  const m = (await (await get(`${folder}/manifest.json`)).json()) as { platforms?: Record<string, { filename?: unknown; checksum?: unknown } | undefined> }
  const file = m.platforms?.[platform]
  const name = text(file?.filename)
  return { version, url: /^[\w.-]+$/.test(name) ? `${folder}/${name}` : '', hash: 'sha256', checksum: text(file?.checksum).toLowerCase() }
}

/** Anthropic's release server: `<base>/latest`, then `<base>/<version>/manifest.json` = every computer's file and sha256. */
export const claudeRelease = (base: string, platform: string): ManifestInstall['release'] => async (get) => {
  const version = (await (await get(`${base}/latest`)).text()).trim()
  // It becomes part of an address: nothing but a version may.
  if (!/^\d+\.\d+\.\d+[\w.-]*$/.test(version)) return { version: '', url: '', hash: 'sha256', checksum: '' }
  const m = (await (await get(`${base}/${version}/manifest.json`)).json()) as { platforms?: Record<string, { binary?: unknown; checksum?: unknown } | undefined> }
  const file = m.platforms?.[platform]
  const name = text(file?.binary)
  return { version, url: /^[\w.-]+$/.test(name) ? `${base}/${version}/${platform}/${name}` : '', hash: 'sha256', checksum: text(file?.checksum).toLowerCase() }
}

/**
 * Install a vendor's single native program from its own release manifest (what the vendor's
 * install script does, without touching the user's shell setup or PATH): read the manifest,
 * download, check the checksum the manifest names, unpack the one file, swap it in. The old copy
 * is replaced only once the new one is there and checked. No admin rights.
 */
export async function installFromManifest(
  spec: ManifestInstall,
  onProgress: (p: InstallProgress) => void,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {}
): Promise<{ version: string }> {
  const f = opts.fetchImpl ?? fetch
  onProgress({ text: `Finding the newest ${spec.name}…` })
  const { version, url, hash: algorithm, checksum } = await spec.release(async (from) => {
    const res = await f(from, { signal: opts.signal ?? AbortSignal.timeout(20_000) })
    if (!res.ok) throw new Error(`Could not reach ${spec.vendor}'s download server (${res.status}).`)
    return res
  })
  if (!/^\d+\.\d+/.test(version) || !/^https?:\/\//.test(url) || !(algorithm === 'sha512' ? /^[0-9a-f]{128}$/ : /^[0-9a-f]{64}$/).test(checksum)) throw new Error(`The download server gave no usable ${spec.name} version.`)
  mkdirSync(spec.dir, { recursive: true })
  const stamp = Date.now()
  const isTar = /\.t(ar\.)?gz(\?|$)/i.test(url)
  const file = join(spec.dir, `download-${stamp}${isTar ? '.tgz' : '.bin'}`)
  const res = await f(url, opts.signal ? { signal: opts.signal } : {})
  if (!res.ok || !res.body) throw new Error(`The ${spec.name} download failed (${res.status}).`)
  const total = Number(res.headers.get('content-length') ?? 0)
  const hash = createHash(algorithm)
  let got = 0
  let lastPct = -1
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      got += chunk.length
      hash.update(chunk)
      const pct = total > 0 ? Math.floor((got / total) * 100) : undefined
      if (pct !== undefined && pct !== lastPct) {
        lastPct = pct
        onProgress({ text: `Downloading ${spec.name} ${version}… ${pct}%`, percent: pct })
      }
      cb(null, chunk)
    }
  })
  try {
    await pipeline(Readable.fromWeb(res.body as never), counter, createWriteStream(file))
    if (hash.digest('hex') !== checksum) throw new Error(`The ${spec.name} download did not match ${spec.vendor}'s checksum, so Tinihero did not use it. Try ${spec.again ?? 'Connect'} again.`)
    onProgress({ text: `Unpacking ${spec.name}…`, percent: 100 })
    const fresh = join(spec.dir, `unpack-${stamp}`)
    mkdirSync(fresh, { recursive: true })
    let program: string
    if (isTar && spec.archiveEntry) {
      await untar(file, fresh, [spec.archiveEntry])
      program = join(fresh, spec.archiveEntry)
    } else {
      program = join(fresh, spec.bin)
      renameSync(file, program)
    }
    if (!existsSync(program)) throw new Error(`The ${spec.name} download did not have the program in it.`)
    if (!IS_WIN) await runQuiet('/bin/chmod', ['+x', program])
    const target = join(spec.dir, spec.bin)
    rmSync(target, { force: true })
    renameSync(program, target)
    return { version }
  } finally {
    for (const name of existsSync(spec.dir) ? readdirSync(spec.dir) : []) if (name.startsWith('unpack-') || name.startsWith('download-')) rmSync(join(spec.dir, name), { recursive: true, force: true })
  }
}

/** Unpack a .tgz with the system's tar (macOS and Windows 10+ both have it). */
function untar(file: string, into: string, only: string[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    const tar = IS_WIN ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
    const p = spawn(existsSync(tar) ? tar : 'tar', ['-xzf', file, '-C', into, ...only], { windowsHide: true, stdio: 'ignore' })
    const timer = setTimeout(() => p.kill('SIGKILL'), 5 * 60_000)
    p.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    p.on('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error('Could not unpack the download.'))
    })
  })
}
