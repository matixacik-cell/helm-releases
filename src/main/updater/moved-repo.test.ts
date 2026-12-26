/**
 * The downloads repo was renamed from helm-releases to tinihero. Installed apps keep asking the
 * old address and GitHub sends them on: 301 to the new name, 302 to the release, 302 to the file on another host.
 * Here a real local server does the same, and the real update classes go through it with the real `fetch`.
 */
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { UpdaterOptions } from './core'
import { partPath } from './download'
import { MacUpdater } from './mac'
import { WinUpdater } from './win'

const OLD = '/matixacik-cell/helm-releases/releases/latest/download/'
const NEW = '/matixacik-cell/tinihero/releases/latest/download/'
const TAG = '/matixacik-cell/tinihero/releases/download/v0.3.0/'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach((f) => f()))

async function listen(handler: RequestListener): Promise<string> {
  const server: Server = createServer(handler)
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  cleanup.push(() => { server.close(); server.closeAllConnections() })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

/** GitHub after the rename: `asked` = every path with its Range, the file host's as "file:". */
async function github(files: Record<string, Buffer>) {
  const asked: string[] = []
  const note = (where: string, url: string, range?: string): number => asked.push(`${where}${url}${range ? ` ${range}` : ''}`)
  const host = await listen((req, res) => {
    note('file:', req.url!, req.headers.range)
    const body = files[decodeURIComponent(req.url!.slice(1))]
    if (!body) return void res.writeHead(404).end()
    const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0)
    res.writeHead(from ? 206 : 200, from ? { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` } : {}).end(body.subarray(from))
  })
  const site = await listen((req, res) => {
    const url = req.url!
    note('', url)
    if (url.startsWith(OLD)) res.writeHead(301, { location: `${site}${NEW}${url.slice(OLD.length)}` })
    else if (url.startsWith(NEW)) res.writeHead(302, { location: `${site}${TAG}${url.slice(NEW.length)}` })
    else if (url.startsWith(TAG)) res.writeHead(302, { location: `${host}/${url.slice(TAG.length)}` })
    else res.writeHead(404)
    res.end()
  })
  return { site, asked }
}

// The Mac class unpacks its zip with macOS's own tools, so its full run needs a Mac.
it.each(process.platform === 'darwin' ? (['mac', 'win'] as const) : (['win'] as const))('%s: an installed app that asks the old address gets its update', async (system) => {
  const dir = mkdtempSync(join(tmpdir(), 'helm-moved-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = system === 'mac' ? 'Tinihero-0.3.0-arm64-mac.zip' : 'Tinihero-Setup-0.3.0.exe'
  let bytes: Buffer = randomBytes(50_000)
  if (system === 'mac') {
    const inside = join(dir, 'made', 'Tinihero.app', 'Contents')
    mkdirSync(inside, { recursive: true })
    writeFileSync(join(inside, 'Info.plist'), '<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>0.3.0</string></dict></plist>')
    writeFileSync(join(inside, 'filler'), bytes)
    execFileSync('/usr/bin/ditto', ['-c', '-k', join(dir, 'made'), join(dir, 'made.zip')])
    bytes = readFileSync(join(dir, 'made.zip'))
  }
  const sha512 = createHash('sha512').update(bytes).digest('base64')
  const signature = sign(null, bytes, privateKey).toString('base64')
  const feed = system === 'mac' ? 'latest-mac.json' : 'latest.yml'
  const gh = await github({
    [file]: bytes,
    ...(system === 'mac'
      ? { [feed]: Buffer.from(JSON.stringify({ version: '0.3.0', file, sha512, size: bytes.length, signature })) }
      : { [feed]: Buffer.from(`version: 0.3.0\nfiles:\n  - url: ${file}\n    sha512: ${sha512}\n    size: ${bytes.length}\npath: ${file}\nsha512: ${sha512}\n`), [`${file}.sig`]: Buffer.from(signature) })
  })
  // A download that broke off before: it goes on through the move too.
  const workDir = join(dir, 'updates')
  mkdirSync(workDir)
  writeFileSync(partPath(join(workDir, file)), bytes.subarray(0, 20_000))
  writeFileSync(`${partPath(join(workDir, file))}.json`, JSON.stringify({ sha512, size: bytes.length }))

  let state: Parameters<UpdaterOptions['setState']>[0] | undefined
  const o: UpdaterOptions = {
    feedBase: `${gh.site}${OLD.slice(0, -1)}`, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    currentVersion: '0.2.0', workDir, setState: (s) => (state = s), log: () => undefined
  }
  const app = join(dir, 'Tinihero.app')
  const updater = system === 'mac' ? new MacUpdater({ ...o, exePath: join(app, 'Contents', 'MacOS', 'Tinihero'), home: app }) : new WinUpdater(o)
  await updater.check()
  updater.stop()

  expect(state).toEqual({ state: 'ready', version: '0.3.0' })
  const way = (name: string, range = ''): string[] => [`${OLD}${name}`, `${NEW}${name}`, `${TAG}${name}`, `file:/${name}${range}`]
  expect(gh.asked).toEqual([...way(feed), ...(system === 'win' ? way(`${file}.sig`) : []), ...way(file, ' bytes=20000-')])
})
