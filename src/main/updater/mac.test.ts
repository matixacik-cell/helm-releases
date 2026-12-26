import { generateKeyPairSync, createHash, sign } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { UpdateState } from '@shared/ipc'
import { APPLY_SCRIPT, MacUpdater, appBundleOf, type MacUpdaterOptions } from './mac'

describe('appBundleOf', () => {
  it('finds the .app around the executable', () => {
    expect(appBundleOf('/Applications/Helm.app/Contents/MacOS/Helm')).toBe('/Applications/Helm.app')
    expect(appBundleOf('/Users/x/My Apps/Helm.app/Contents/MacOS/Helm')).toBe('/Users/x/My Apps/Helm.app')
    expect(appBundleOf('/usr/local/bin/electron')).toBeNull()
  })
  it('the swap script restores the old app when the new one cannot be moved in', () => {
    expect(APPLY_SCRIPT).toMatch(/mv "\$BAK" "\$OLD"/)
    expect(APPLY_SCRIPT).toMatch(/xattr -dr com\.apple\.quarantine/)
  })
})

function fakeFetch(files: Record<string, Buffer | object | number>): typeof fetch {
  return (async (url: string) => {
    const name = decodeURIComponent(String(url).split('/').pop() ?? '')
    const v = files[name]
    if (v === undefined || typeof v === 'number') return new Response(null, { status: typeof v === 'number' ? v : 404 })
    return new Response(Buffer.isBuffer(v) ? new Uint8Array(v) : JSON.stringify(v), { status: 200 })
  }) as unknown as typeof fetch
}

describe('MacUpdater refusals (no download is trusted without our signature)', () => {
  const kp = generateKeyPairSync('ed25519')
  const pub = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const zip = Buffer.from('PK fake zip bytes')
  const feed = (over: object = {}) => ({
    version: '9.0.0',
    file: 'Helm-9.0.0-arm64-mac.zip',
    sha512: createHash('sha512').update(zip).digest('base64'),
    size: zip.length,
    signature: sign(null, zip, kp.privateKey).toString('base64'),
    ...over
  })
  const make = (files: Record<string, Buffer | object | number>, extra: Partial<MacUpdaterOptions> = {}) => {
    const states: UpdateState[] = []
    const work = mkdtempSync(join(tmpdir(), 'helm-mac-upd-'))
    const u = new MacUpdater({
      feedBase: 'http://feed',
      publicKey: pub,
      currentVersion: '1.0.0',
      workDir: work,
      exePath: join(work, 'Helm.app', 'Contents', 'MacOS', 'Helm'),
      home: join(work, 'Helm.app'),
      setState: (s) => states.push(s),
      log: () => undefined,
      fetchImpl: fakeFetch(files),
      ...extra
    })
    return { u, states }
  }

  it('stays idle when the feed is not newer, and when there is no feed yet', async () => {
    const a = make({ 'latest-mac.json': feed({ version: '1.0.0' }) })
    await a.u.check()
    expect(a.states.map((s) => s.state)).toEqual(['idle'])
    const b = make({})
    await b.u.check()
    expect(b.states).toEqual([])
  })
  it('lets overlapping checks wait for the same feed result', async () => {
    let respond!: (response: Response) => void
    const fetchImpl = vi.fn(() => new Promise<Response>((resolve) => (respond = resolve)))
    const { u, states } = make({}, { fetchImpl })
    const first = u.check()
    let secondDone = false
    const second = u.check().then(() => { secondDone = true })
    await Promise.resolve()
    const waited = !secondDone
    respond(new Response(null, { status: 503 }))
    await Promise.all([first, second])
    expect(waited).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(states.at(-1)).toMatchObject({ state: 'error', failure: 'check' })
  })
  it('times out a stalled metadata body and lets the next check run', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockImplementationOnce(async (_url, init) => new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(Buffer.from('{"version":'))
          const release = setTimeout(() => stream.close(), 250)
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(release)
            stream.error(new Error('Aborted'))
          }, { once: true })
        }
      })))
      .mockResolvedValueOnce(Response.json(feed({ version: '1.0.0' })))
    const { u, states } = make({}, { fetchImpl, feedTimeoutMs: 20 })
    await u.check()
    expect(states.at(-1)).toMatchObject({ state: 'error', failure: 'check', detail: 'The update server took too long to answer.' })
    await u.check()
    expect(states.at(-1)).toEqual({ state: 'idle' })
  })
  it('refuses a zip signed by another key', async () => {
    const other = generateKeyPairSync('ed25519').privateKey
    const { u, states } = make({ 'latest-mac.json': feed({ signature: sign(null, zip, other).toString('base64') }), 'Helm-9.0.0-arm64-mac.zip': zip })
    await u.check()
    expect(states.at(-1)).toMatchObject({ state: 'error', failure: 'signature', detail: expect.stringMatching(/not signed by Tinihero/) })
    expect(u.readyVersion).toBeNull()
    expect(await u.verifyForInstall()).toBe(false)
    expect(u.launch(false)).toBe(false)
  })
  it('refuses a changed zip (checksum) and an unsigned feed', async () => {
    const a = make({ 'latest-mac.json': feed(), 'Helm-9.0.0-arm64-mac.zip': Buffer.concat([zip, Buffer.from('!')]) })
    await a.u.check()
    expect(a.states.at(-1)).toMatchObject({ state: 'error', failure: 'download' })
    const b = make({ 'latest-mac.json': feed({ signature: undefined }), 'Helm-9.0.0-arm64-mac.zip': zip })
    await b.u.check()
    expect(b.states.at(-1)).toMatchObject({ state: 'error', detail: expect.stringMatching(/not signed/) })
  })
})
