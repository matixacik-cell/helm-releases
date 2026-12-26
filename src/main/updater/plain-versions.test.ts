/**
 * The step from the old test versions to plain ones, on the real update classes of both systems
 * with a signed feed: installed 0.1.12-test.281 and .282 take 0.2.0, 0.2.0 takes 0.2.1 and never an old test version.
 */
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { UpdaterOptions } from './core'
import { MacUpdater } from './mac'
import { WinUpdater } from './win'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const PUBLIC = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const BASE = 'http://feed.test'

/** One check of `installed` against a feed that offers `offered`: the last state and the log. */
async function check(system: 'mac' | 'win', installed: string, offered: string) {
  const dir = mkdtempSync(join(tmpdir(), 'helm-plain-'))
  const file = system === 'mac' ? `Tinihero-${offered}-arm64-mac.zip` : `Tinihero-Setup-${offered}.exe`
  let bytes: Buffer = Buffer.from(`installer ${offered}`)
  if (system === 'mac' && process.platform === 'darwin') {
    const inside = join(dir, 'made', 'Tinihero.app', 'Contents')
    mkdirSync(inside, { recursive: true })
    writeFileSync(join(inside, 'Info.plist'), `<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${offered}</string></dict></plist>`)
    execFileSync('/usr/bin/ditto', ['-c', '-k', join(dir, 'made'), join(dir, 'made.zip')])
    bytes = readFileSync(join(dir, 'made.zip'))
  }
  const sha512 = createHash('sha512').update(bytes).digest('base64')
  const signature = sign(null, bytes, privateKey).toString('base64')
  const served: Record<string, string | Buffer> = {
    [file]: bytes,
    [`${file}.sig`]: signature,
    'latest-mac.json': JSON.stringify({ version: offered, file, sha512, size: bytes.length, signature }),
    'latest.yml': `version: ${offered}\nfiles:\n  - url: ${file}\n    sha512: ${sha512}\n    size: ${bytes.length}\npath: ${file}\nsha512: ${sha512}\n`
  }
  const log: string[] = []
  let state: Parameters<UpdaterOptions['setState']>[0] | undefined
  const o: UpdaterOptions = {
    feedBase: BASE,
    publicKey: PUBLIC,
    currentVersion: installed,
    workDir: join(dir, 'updates'),
    setState: (s) => (state = s),
    log: (l) => log.push(l),
    fetchImpl: (async (url: string | URL | Request) => {
      const body = served[decodeURIComponent(new URL(String(url)).pathname.slice(1))]
      return body === undefined ? new Response('', { status: 404 }) : new Response(typeof body === 'string' ? body : new Uint8Array(body))
    }) as typeof fetch
  }
  const app = join(dir, 'Tinihero.app')
  const updater = system === 'mac' ? new MacUpdater({ ...o, exePath: join(app, 'Contents', 'MacOS', 'Tinihero').replace(/\\/g, '/'), home: app }) : new WinUpdater(o)
  await updater.check()
  updater.stop()
  return { state, log: log.join('\n') }
}

// The Mac class unpacks its zip with macOS's own tools, so its full run needs a Mac.
const systems = process.platform === 'darwin' ? (['mac', 'win'] as const) : (['win'] as const)

describe.each(systems)('plain versions on %s', (system) => {
  it.each([
    ['0.1.12-test.281', '0.2.0'],
    ['0.1.12-test.282', '0.2.0'],
    ['0.2.0', '0.2.1'],
    ['0.2.9', '0.2.10']
  ])('installed %s takes %s: downloaded, checked, ready', async (installed, offered) => {
    const r = await check(system, installed, offered)
    expect(r.log).toContain(`found ${offered} (this is ${installed})`)
    expect(r.state).toEqual({ state: 'ready', version: offered })
  })

  it.each([
    ['0.2.0', '0.1.12-test.282'],
    ['0.2.0', '0.2.0'],
    ['0.2.1', '0.2.0']
  ])('installed %s leaves %s alone', async (installed, offered) => {
    const r = await check(system, installed, offered)
    expect(r.state).toEqual({ state: 'idle' })
    expect(r.log).toBe(`check: up to date (${installed}, feed ${offered})`)
  })
})
