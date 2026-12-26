/** Connect / state / Disconnect against FakeCodex, on a scratch HOME (no network, no account). */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubscriptionProgress } from '@shared/subscriptions'
import { MIN_CODEX, WHERE_CHATGPT_APP, WHERE_HELM_COPY, WHERE_USER_COPY, chatgptAppCodex, chatgptTooOldLine, codexAccount, codexAtLeast, codexModels, codexTarget, findCodex } from './codex'
import { SubscriptionService } from './service'
import { realFs } from '../platform'

const FAKE = resolve(__dirname, '../../../scripts/lib/fake-codex.mjs')
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-subs-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

function onlyScratchPrograms(): void {
  const isFile = realFs.isFile
  vi.spyOn(realFs, 'isFile').mockImplementation((path) => path.startsWith(dir + '/') && isFile(path))
}

function service(extra: Record<string, string> = {}) {
  const progress: SubscriptionProgress[] = []
  const s = new SubscriptionService({
    userData: join(dir, 'userData'),
    nodeRunner: process.execPath,
    env: { HOME: dir, CODEX_HOME: join(dir, '.codex'), PATH: process.env.PATH, HELM_CODEX_PATH: FAKE, HELM_FAKE_CODEX_LOGIN_MS: '50', ...extra },
    progress: (p) => progress.push(p),
    fetchImpl: async () => {
      throw new Error('no network in tests')
    }
  })
  const opened = () => progress.map((p) => p.url).filter(Boolean)
  return { s, opened, progress }
}

describe('SubscriptionService (ChatGPT on FakeCodex)', () => {
  it('not signed in -> Connect opens the sign-in link -> Connected as the account, with the live models', async () => {
    const { s, opened, progress } = service()
    expect(await s.state('chatgpt', true)).toMatchObject({ installed: true, connected: false, version: '0.167.2' })
    const st = await s.connect('chatgpt')
    expect(st).toMatchObject({ installed: true, connected: true, account: 'amy@example.com', plan: 'plus' })
    // Codex's own order (0.173: its default GPT-6.2 Sol first); "Previous generation" ones after the current ones.
    expect(st.models?.slice(0, 4).map((m) => m.id)).toEqual(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna'])
    expect(st.models?.slice(4).map((m) => m.id)).toEqual(['gpt-6.1-sol', 'gpt-5.5'])
    // The program opens the page itself; the card gets its link (never opened twice).
    expect(opened()).toEqual([expect.stringMatching(/^https:\/\/auth\.openai\.com\/oauth\/authorize\?/)])
    expect(progress.map((p) => p.step)).toEqual(['signin', 'signin', 'done'])
    expect(progress.at(-1)!.text).toBe('Connected as amy@example.com')
    // Disconnect = the program's own sign-out.
    expect(await s.disconnect('chatgpt')).toMatchObject({ connected: false })
  })

  it('shows the new account and its models even when a signed-out state was cached', async () => {
    const { s } = service()
    expect(await s.state('chatgpt')).toMatchObject({ connected: false })
    await s.accountAction({ kind: 'add', provider: 'chatgpt' })
    expect(await s.state('chatgpt')).toMatchObject({ connected: true, managedAccounts: 1, models: expect.arrayContaining([expect.objectContaining({ id: 'gpt-6.2-sol' })]) })
  })

  it('a failed sign-in is one plain line', async () => {
    const { s, progress } = service({ HELM_FAKE_CODEX_LOGIN: 'fail' })
    await expect(s.connect('chatgpt')).rejects.toThrow(/The sign-in did not finish: Error logging in/)
    expect(progress.at(-1)).toMatchObject({ step: 'error' })
  })

  it('missing program + no network: Connect says so (the install is tried first)', async () => {
    onlyScratchPrograms()
    const s = new SubscriptionService({
      userData: join(dir, 'userData'),
      nodeRunner: process.execPath,
      env: { HOME: dir, PATH: '', HELM_CHATGPT_APPS: '' },
      progress: () => {},
      fetchImpl: async () => new Response('nope', { status: 503 })
    })
    expect(await s.state('chatgpt', true)).toEqual({ installed: false, connected: false })
    await expect(s.connect('chatgpt')).rejects.toThrow(/Could not reach the download server \(503\)/)
  })

  /** A scratch ChatGPT.app with FakeCodex as its bundled Codex (a shell entrypoint, like the real one). */
  function fakeChatgptApp(version: string): string {
    const app = join(dir, 'Apps', 'ChatGPT.app')
    const cli = join(app, 'Contents', 'Resources', 'codex-cli')
    mkdirSync(join(cli, 'bin'), { recursive: true })
    mkdirSync(join(cli, 'codex-path'), { recursive: true })
    writeFileSync(join(cli, 'codex-package.json'), JSON.stringify({ layoutVersion: 1, version, entrypoint: 'bin/codex', pathDir: 'codex-path' }))
    writeFileSync(join(cli, 'bin', 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`)
    chmodSync(join(cli, 'bin', 'codex'), 0o755)
    return app
  }

  it('the ChatGPT app is installed and already signed in: Connected at once, no download, no sign-in, says where', async () => {
    const app = fakeChatgptApp('0.169.0-alpha.11.1')
    const codexHome = join(dir, '.codex')
    mkdirSync(codexHome, { recursive: true })
    writeFileSync(join(codexHome, 'fake-auth.json'), JSON.stringify({ email: 'amy@example.com', plan: 'plus' }))
    let fetched = 0
    const progress: SubscriptionProgress[] = []
    const s = new SubscriptionService({
      userData: join(dir, 'userData'),
      nodeRunner: process.execPath,
      env: { HOME: dir, CODEX_HOME: codexHome, PATH: process.env.PATH, HELM_CHATGPT_APPS: app },
      progress: (p) => progress.push(p),
      fetchImpl: async () => {
        fetched++
        throw new Error('no network in tests')
      }
    })
    expect(await s.state('chatgpt', true)).toMatchObject({ installed: true, connected: true, account: 'amy@example.com', where: 'Using Codex from the ChatGPT app' })
    expect(s.codex()).toMatchObject({ helmOwned: false, launcher: { path: join(app, 'Contents/Resources/codex-cli/bin/codex') } })
    expect(await s.connect('chatgpt')).toMatchObject({ connected: true })
    expect(progress.map((p) => p.step)).toEqual(['done'])
    expect(fetched).toBe(0)
  })

  it('the ChatGPT app\'s Codex is too old: the card says why, Connect downloads a newer one', async () => {
    onlyScratchPrograms()
    const app = fakeChatgptApp('0.150.0')
    const progress: SubscriptionProgress[] = []
    const s = new SubscriptionService({
      userData: join(dir, 'userData'),
      nodeRunner: process.execPath,
      env: { HOME: dir, PATH: '', HELM_CHATGPT_APPS: app },
      progress: (p) => progress.push(p),
      fetchImpl: async () => new Response('nope', { status: 503 })
    })
    expect(await s.state('chatgpt', true)).toEqual({ installed: false, connected: false, where: expect.stringMatching(/ChatGPT app is version 0\.150\.0, too old/) })
    await expect(s.connect('chatgpt')).rejects.toThrow(/Could not reach the download server/)
    expect(progress[0]!.text).toMatch(/too old \(0\.150\.0\), so Tinihero is getting a newer copy of Codex/)
  })
})

describe('SubscriptionService (Google AI and Copilot on FakeACP)', () => {
  const LIB = resolve(__dirname, '../../../scripts/lib')
  const svc = (extra: Record<string, string> = {}) => {
    const progress: SubscriptionProgress[] = []
    const s = new SubscriptionService({
      userData: join(dir, 'userData'),
      nodeRunner: process.execPath,
      env: { HOME: dir, PATH: process.env.PATH, HELM_GEMINI_PATH: join(LIB, 'fake-agy.mjs'), HELM_COPILOT_PATH: join(LIB, 'fake-copilot.mjs'), HELM_KIMI_PATH: join(LIB, 'fake-kimi.mjs'), HELM_FAKE_ACP_LOGIN_MS: '50', HELM_CODEX_PATH: FAKE, ...extra },
      progress: (p) => progress.push(p),
      fetchImpl: async () => {
        throw new Error('no network in tests')
      }
    })
    return { s, progress }
  }

  it('Google AI: Connect = Antigravity\'s own "Log in with Google" (its link reaches the card); Connected with the plan name, live models; Disconnect = its own logout', async () => {
    const { s, progress } = svc()
    expect(await s.state('gemini', true)).toEqual({ installed: true, connected: false, version: '1.5.23' })
    const st = await s.connect('gemini')
    // agy names the plan, never the email (its real answer): "Connected · Google AI Pro · Trial".
    expect(st).toMatchObject({ connected: true, account: null, plan: 'Google AI Pro · Trial' })
    expect(progress.find((p) => p.url)?.url).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?client_id=fake-helm-test$/)
    // The live Model picker, "Auto" left out.
    expect(st.models?.map((m) => m.id)).toEqual(['gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon'])
    const off = await s.disconnect('gemini')
    expect(off).toMatchObject({ connected: false })
    expect(off.note).toBeUndefined()
    // Connect again: a fresh Google sign-in, then connected.
    expect(await s.connect('gemini')).toMatchObject({ connected: true })
  })

  it("Google AI: Google's own \"Resource has been exhausted\" at sign-in is one plain line: Google's limit, what to do", async () => {
    const { s, progress } = svc({ HELM_FAKE_ACP_LOGIN: 'quota' })
    const err = await s.connect('gemini').catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    const text = (err as Error).message
    expect(text).toMatch(/^Google says this Google account is over its Gemini limit right now\. That is Google's limit, not Tinihero's\./)
    expect(text).toMatch(/press Connect again/)
    expect(text).toMatch(/Gemini API key/)
    expect(text).not.toMatch(/Resource has been exhausted|did not finish/)
    expect(progress.at(-1)).toMatchObject({ step: 'error', text })
  })

  it('Google AI: a sign-in cancelled in the browser, and Gemini CLI\'s shutdown words, are plain lines', async () => {
    const cancelled = await svc({ HELM_FAKE_ACP_LOGIN: 'fail' }).s.connect('gemini').catch((e: Error) => e.message)
    expect(cancelled).toBe('The Google sign-in was cancelled in the browser. Press Connect to try again.')
    const legacy = await svc({ HELM_FAKE_ACP_LOGIN: 'legacy' }).s.connect('gemini').catch((e: Error) => e.message)
    expect(legacy).toMatch(/^Google stopped Gemini CLI for personal Google accounts and moved Google AI plans to its Antigravity CLI\./)
  })

  it('Google AI: a signed-in account Google blocked shows why on the card, not "connected"', async () => {
    mkdirSync(join(dir, '.gemini', 'antigravity-cli'), { recursive: true })
    writeFileSync(join(dir, '.gemini', 'antigravity-cli', 'fake-auth.json'), '{}')
    const st = await svc({ HELM_FAKE_ACP_SESSION: 'suspended' }).s.state('gemini', true)
    expect(st).toMatchObject({ installed: true, connected: false, problem: expect.stringMatching(/^Google has blocked this Google account from Antigravity\./) })
  })

  it('Copilot: Connect = `copilot login` (its link reaches the card); Disconnect = its own logout', async () => {
    const { s, progress } = svc()
    const st = await s.connect('copilot')
    expect(st).toMatchObject({ connected: true, account: 'amy-codes' })
    expect(progress.find((p) => p.url)?.url).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize/)
    expect(await s.disconnect('copilot')).toMatchObject({ connected: false })
    expect((await s.disconnect('copilot')).note).toBeUndefined()
  })

  it('Kimi: Log in = `kimi login` (its link and code reach the card); only the membership models count; Disconnect = its own logout', async () => {
    const log = join(dir, 'kimi.jsonl')
    const { s, progress } = svc({ HELM_FAKE_ACP_LOG: log })
    expect(await s.state('kimi', true)).toMatchObject({ installed: true, connected: false })
    const st = await s.connect('kimi')
    expect(st).toMatchObject({ connected: true, account: null, version: '2.11.0' })
    expect(st.models?.map((m) => [m.id, m.label])).toEqual([['kimi-code/k3.1-pro', 'K3.1 Pro'], ['kimi-code/k3.2-flash', 'K3.2 Flash']])
    expect(progress.find((p) => p.url)?.url).toBe('https://www.kimi.com/code/authorize_device?user_code=FAKE-7788')
    expect(progress.some((p) => p.text === 'Enter the code FAKE-7788 on the sign-in page in your browser…')).toBe(true)
    const logins = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { cmd?: string; args?: string[] }).filter((l) => l.cmd)
    expect(logins.map((l) => l.args)).toEqual([['login']])
    expect(await s.disconnect('kimi')).toMatchObject({ connected: false })
    expect(existsSync(join(dir, '.kimi-code', 'fake-auth.json'))).toBe(false)
  })

  it('Kimi: a login that expired is a plain line; its program on another API key alone is not the plan', async () => {
    await expect(svc({ HELM_FAKE_ACP_LOGIN: 'fail' }).s.connect('kimi')).rejects.toThrow('The sign-in did not finish: Login failed: the code expired')
    mkdirSync(join(dir, '.kimi-code'), { recursive: true })
    writeFileSync(join(dir, '.kimi-code', 'fake-auth.json'), '{}')
    expect(await svc({ HELM_FAKE_ACP_SESSION: 'key-only' }).s.state('kimi', true)).toMatchObject({ installed: true, connected: false })
  })

  it("Kimi not installed: Log in gets Kimi Code CLI from Kimi's release server (sha256 checked) into Tinihero's folder", async () => {
    const bytes = Buffer.from(`#!/bin/sh\nexec "${process.execPath}" "${join(LIB, 'fake-kimi.mjs')}" "$@"\n`)
    const good = createHash('sha256').update(bytes).digest('hex')
    let sha = 'f'.repeat(64)
    let version = '2.11.0\n'
    const base = 'https://fake.test/kimi-code'
    const seen: string[] = []
    const fetchImpl = (async (u: string | URL) => {
      const url = String(u)
      seen.push(url)
      if (url === `${base}/latest`) return new Response(version)
      const at = `${process.platform}-${process.arch}`
      if (url === `${base}/binaries/2.11.0/manifest.json`) return Response.json({ version: '2.11.0', platforms: { [at]: { filename: `kimi-code-${at}`, checksum: sha } } })
      if (url === `${base}/binaries/2.11.0/kimi-code-${at}`) return new Response(bytes, { headers: { 'content-length': String(bytes.length) } })
      return new Response('nope', { status: 404 })
    }) as typeof fetch
    const userData = join(dir, 'userData')
    const program = join(userData, 'clis', 'kimi', 'kimi')
    const s = new SubscriptionService({ userData, nodeRunner: process.execPath, env: { HOME: dir, PATH: '/usr/bin:/bin', HELM_KIMI_MANIFEST_URL: base, HELM_FAKE_ACP_LOGIN_MS: '50' }, progress: () => undefined, fetchImpl })
    expect(await s.state('kimi', true)).toEqual({ installed: false, connected: false })
    await expect(s.connect('kimi')).rejects.toThrow(/did not match Kimi's checksum/)
    expect(existsSync(program)).toBe(false)
    // Only a version may become part of the address.
    version = '../../elsewhere'
    seen.length = 0
    await expect(s.connect('kimi')).rejects.toThrow('The download server gave no usable Kimi Code CLI version.')
    expect(seen).toEqual([`${base}/latest`])
    version = '2.11.0'
    sha = good
    expect(await s.connect('kimi')).toMatchObject({ installed: true, connected: true })
    expect(existsSync(program)).toBe(true)
  })

  it("Google AI not installed: Connect gets Antigravity CLI from Google's release manifest (sha512 checked) into Tinihero's folder; the old Gemini CLI copy goes", async () => {
    // A tiny stand-in for Google's .tar.gz: `antigravity` = FakeAgy.
    const pack = join(dir, 'pack')
    mkdirSync(pack, { recursive: true })
    writeFileSync(join(pack, 'antigravity'), `#!/bin/sh\nexec "${process.execPath}" "${join(LIB, 'fake-agy.mjs')}" "$@"\n`)
    chmodSync(join(pack, 'antigravity'), 0o755)
    const tgz = join(dir, 'cli_mac_arm64.tar.gz')
    execFileSync('/usr/bin/tar', ['-czf', tgz, '-C', pack, 'antigravity'])
    const bytes = readFileSync(tgz)
    const good = createHash('sha512').update(bytes).digest('hex')
    let sha = good
    const seen: string[] = []
    const fetchImpl = (async (u: string | URL) => {
      const url = String(u)
      seen.push(url)
      if (url === 'https://fake.test/manifests/this.json') return Response.json({ version: '1.5.23', url: 'https://fake.test/cli_mac_arm64.tar.gz', sha512: sha })
      if (url === 'https://fake.test/cli_mac_arm64.tar.gz') return new Response(bytes, { headers: { 'content-length': String(bytes.length) } })
      return new Response('nope', { status: 404 })
    }) as typeof fetch
    const userData = join(dir, 'userData')
    mkdirSync(join(userData, 'clis', 'gemini', 'package'), { recursive: true })
    const progress: SubscriptionProgress[] = []
    const make = () =>
      new SubscriptionService({
        userData,
        nodeRunner: process.execPath,
        env: { HOME: dir, PATH: '/usr/bin:/bin', HELM_GEMINI_MANIFEST_URL: 'https://fake.test/manifests/this.json', HELM_FAKE_ACP_LOGIN_MS: '50' },
        progress: (p) => progress.push(p),
        fetchImpl
      })
    // A download that does not match Google's checksum is never used.
    sha = 'f'.repeat(128)
    await expect(make().connect('gemini')).rejects.toThrow(/did not match Google's checksum/)
    expect(existsSync(join(userData, 'clis', 'antigravity', 'agy'))).toBe(false)
    sha = good
    const s = make()
    expect(await s.state('gemini', true)).toEqual({ installed: false, connected: false })
    const st = await s.connect('gemini')
    expect(st).toMatchObject({ installed: true, connected: true, version: '1.5.23', plan: 'Google AI Pro · Trial' })
    expect(existsSync(join(userData, 'clis', 'antigravity', 'agy'))).toBe(true)
    expect(existsSync(join(userData, 'clis', 'gemini'))).toBe(false)
    expect(progress.map((p) => p.text)).toEqual(expect.arrayContaining(['Getting Antigravity CLI, the official program…', 'Downloading Antigravity CLI 1.5.23… 100%']))
    expect(seen.every((u) => u.startsWith('https://fake.test/'))).toBe(true)
  })

  it.each([
    ['chatgpt', '.codex/fake-auth.json'], ['gemini', undefined], ['copilot', undefined], ['kimi', '.kimi-code/fake-auth.json']
  ] as const)('%s: "stop using" never signs the program out, and using it again needs no new login', async (id, login) => {
    const { s, progress } = svc()
    await s.connect(id)
    s.stopUsing(id)
    expect((await s.known())[id]?.connected).toBe(false)
    expect(s.stopped()).toEqual([id])
    // A look at the program does not bring it back by itself.
    await s.scan(id)
    expect((await s.known())[id]?.connected).toBe(false)
    if (login) expect(existsSync(join(dir, login))).toBe(true)
    progress.length = 0
    expect(await s.connect(id)).toMatchObject({ connected: true })
    expect(progress.map((p) => p.step)).toEqual(['done'])
    expect(s.stopped()).toEqual([])
  })

  it('pressed again in another place while it waits: the same login, not an error', async () => {
    const { s, progress } = svc()
    const first = s.connect('kimi')
    await vi.waitFor(() => expect(progress.some((p) => p.url)).toBe(true))
    const second = s.connect('kimi')
    expect(await second).toEqual(await first)
  })

  it('every available subscription is in states()', async () => {
    const { s } = svc()
    expect(Object.keys(await s.states(true)).sort()).toEqual(['chatgpt', 'copilot', 'gemini', 'kimi'])
  })
})

describe('codex helpers', () => {
  it('account/read shapes', () => {
    expect(codexAccount({ account: null })).toEqual({ connected: false })
    expect(codexAccount({ account: { type: 'chatgpt', email: 'a@b.c', planType: 'pro' } })).toEqual({ connected: true, account: 'a@b.c', plan: 'pro' })
    expect(codexAccount({ account: { type: 'apiKey' } })).toMatchObject({ connected: false, problem: expect.stringMatching(/API key/) })
  })
  it('model/list: hidden ones out, Codex order with older ones last, friendly names', () => {
    const list = codexModels({
      data: [
        { id: 'gpt-5.5', displayName: 'GPT-5.5', description: 'Legacy coding model.', hidden: false },
        { id: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', description: 'Fast, go-to model for coding and everyday work.', hidden: false },
        { id: 'secret', displayName: 'X', hidden: true },
        { id: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', description: 'Previous generation model for coding and everyday work.', hidden: false },
        { id: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', description: 'Our most capable model', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'persistent' }] }
      ]
    })
    expect(list).toEqual([
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', older: false, hint: 'Strong everyday model' },
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', older: false, hint: 'Smartest', efforts: ['low', 'persistent'] },
      { id: 'gpt-5.5', label: 'GPT-5.5', older: true, hint: 'Older' },
      { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', older: true, hint: 'Older' }
    ])
  })
  it('model/list: a model Codex adds later (unknown to Tinihero) still comes first, under its own name', () => {
    const list = codexModels({
      data: [
        { id: 'gpt-7-nova', displayName: 'GPT-7-Nova', description: 'Our newest model for everything.', hidden: false },
        { id: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', description: 'Fast, go-to model', hidden: false },
        { id: 'gpt-6.2-astra', displayName: 'GPT-6.2-Astra', description: 'Previous generation model for complex work.', hidden: false }
      ]
    })
    expect(list.map((m) => [m.id, m.label, m.hint])).toEqual([
      ['gpt-7-nova', 'GPT-7 Nova', 'Our newest model for everything'],
      ['gpt-6.2-sol', 'GPT-6.2 Sol', 'Strong everyday model'],
      ['gpt-6.2-astra', 'GPT-6.2 Astra', 'Older']
    ])
  })
  it('model/list: the Fast speed comes from serviceTiers (Codex 0.171), else the old additionalSpeedTiers', () => {
    const list = codexModels({
      data: [
        { id: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed, increased usage' }], additionalSpeedTiers: ['fast'] },
        { id: 'gpt-6.1-terra', displayName: 'GPT-6.1 Terra', serviceTiers: [{ id: 'priority', name: 'Fast', description: '1.5x speed' }] },
        { id: 'gpt-6-luna', displayName: 'GPT-6-Luna', serviceTiers: [], additionalSpeedTiers: ['fast'] },
        { id: 'gpt-5.5', displayName: 'GPT-5.5', serviceTiers: [] }
      ]
    })
    expect(Object.fromEntries(list.map((m) => [m.id, m.fast]))).toEqual({
      'gpt-6.1-sol': { id: 'priority', speed: '2x', moreUsage: true },
      'gpt-6.1-terra': { id: 'priority', speed: '1.5x', moreUsage: false },
      'gpt-6-luna': { id: 'fast', moreUsage: true },
      'gpt-5.5': undefined
    })
  })
  it('targets and finding the program', () => {
    expect(codexTarget('darwin', 'arm64')).toEqual({ npm: 'darwin-arm64', triple: 'aarch64-apple-darwin' })
    expect(codexTarget('win32', 'x64')).toEqual({ npm: 'win32-x64', triple: 'x86_64-pc-windows-msvc' })
    const fs = { isFile: (p: string) => p === '/u/.local/bin/codex', read: () => null }
    expect(findCodex('/ud', { HOME: '/u', PATH: '', HELM_CHATGPT_APPS: '' }, 'darwin', fs as never)).toEqual({ launcher: { kind: 'exe', path: '/u/.local/bin/codex' }, helmOwned: false, where: WHERE_USER_COPY })
    const own = { isFile: (p: string) => p === '/ud/clis/codex/package/vendor/aarch64-apple-darwin/bin/codex', read: () => null }
    expect(findCodex('/ud', { HOME: '/u', PATH: '', HELM_CHATGPT_APPS: '' }, 'darwin', own as never, )).toMatchObject({ helmOwned: true, where: WHERE_HELM_COPY })
  })
})

/** A fake disk: executable files + readable text files. */
function fakeFs(exe: string[], text: Record<string, string> = {}) {
  return { isFile: (p: string) => exe.includes(p), read: (p: string) => text[p] }
}
const APP = '/Applications/ChatGPT.app/Contents/Resources/codex-cli'
const pkgJson = (version: string) => JSON.stringify({ layoutVersion: 1, version, target: 'aarch64-apple-darwin', entrypoint: 'bin/codex', pathDir: 'codex-path' })

describe('findCodex: the Codex inside the ChatGPT app', () => {
  const env = { HOME: '/u', PATH: '/usr/bin' }
  it('ChatGPT app present and new enough: used, not Tinihero-owned, nothing to download', () => {
    const fs = fakeFs([`${APP}/bin/codex`], { [`${APP}/codex-package.json`]: pkgJson('0.169.0-alpha.11.1') })
    expect(findCodex('/ud', env, 'darwin', fs)).toEqual({ launcher: { kind: 'exe', path: `${APP}/bin/codex` }, pathDir: `${APP}/codex-path`, helmOwned: false, where: WHERE_CHATGPT_APP })
  })
  it('it wins over a stale copy Tinihero downloaded earlier and over Homebrew', () => {
    const fs = fakeFs([`${APP}/bin/codex`, '/ud/clis/codex/package/vendor/aarch64-apple-darwin/bin/codex', '/opt/homebrew/bin/codex'], { [`${APP}/codex-package.json`]: pkgJson('0.170.1') })
    expect(findCodex('/ud', env, 'darwin', fs, )?.where).toBe(WHERE_CHATGPT_APP)
  })
  it('in ~/Applications too', () => {
    const home = '/u/Applications/ChatGPT.app/Contents/Resources/codex-cli'
    const fs = fakeFs([`${home}/bin/codex`], { [`${home}/codex-package.json`]: pkgJson('0.168.0') })
    expect(findCodex('/ud', env, 'darwin', fs)?.launcher).toEqual({ kind: 'exe', path: `${home}/bin/codex` })
  })
  it('ChatGPT app absent: nothing (Connect downloads)', () => {
    expect(findCodex('/ud', env, 'darwin', fakeFs([]))).toBeNull()
    expect(chatgptAppCodex(env, 'darwin', fakeFs([]))).toEqual({ found: null })
  })
  it('too old: skipped, Tinihero falls back to its own copy or the download, and says why', () => {
    const fs = fakeFs([`${APP}/bin/codex`], { [`${APP}/codex-package.json`]: pkgJson('0.150.3') })
    expect(findCodex('/ud', env, 'darwin', fs)).toBeNull()
    const r = chatgptAppCodex(env, 'darwin', fs)
    expect(r).toEqual({ found: null, tooOld: { version: '0.150.3', app: '/Applications/ChatGPT.app' } })
    expect(chatgptTooOldLine(r.tooOld)).toMatch(/0\.150\.3.*too old.*0\.167\.0/)
    const withOwn = fakeFs([`${APP}/bin/codex`, '/ud/clis/codex/package/vendor/aarch64-apple-darwin/bin/codex'], { [`${APP}/codex-package.json`]: pkgJson('0.150.3') })
    expect(findCodex('/ud', env, 'darwin', withOwn)?.helmOwned).toBe(true)
  })
  it('no package file (unknown layout version): still used; a missing binary is not', () => {
    expect(findCodex('/ud', env, 'darwin', fakeFs([`${APP}/bin/codex`]))?.where).toBe(WHERE_CHATGPT_APP)
    expect(findCodex('/ud', env, 'darwin', fakeFs([], { [`${APP}/codex-package.json`]: pkgJson('0.170.0') }))).toBeNull()
  })
  it('an entrypoint that climbs out of the folder is ignored', () => {
    const fs = fakeFs([`${APP}/bin/codex`], { [`${APP}/codex-package.json`]: JSON.stringify({ version: '0.170.0', entrypoint: '../../evil', pathDir: '../x' }) })
    expect(findCodex('/ud', env, 'darwin', fs)).toMatchObject({ launcher: { path: `${APP}/bin/codex` }, pathDir: `${APP}/codex-path` })
  })
  it('HELM_CODEX_PATH still wins; HELM_CHATGPT_APPS replaces the app list; Windows does not look', () => {
    const fs = fakeFs([`${APP}/bin/codex`], { [`${APP}/codex-package.json`]: pkgJson('0.170.0') })
    expect(findCodex('/ud', { ...env, HELM_CODEX_PATH: '/f.mjs' }, 'darwin', fs)?.launcher).toEqual({ kind: 'node', path: '/f.mjs' })
    expect(findCodex('/ud', { ...env, HELM_CHATGPT_APPS: '' }, 'darwin', fs)).toBeNull()
    expect(findCodex('/ud', { ...env, HELM_HIDDEN: '1' }, 'darwin', fs)).toBeNull()
    expect(chatgptAppCodex({ USERPROFILE: 'C:\\u' }, 'win32', fs)).toEqual({ found: null })
  })
  it('version check', () => {
    expect(codexAtLeast('0.169.0-alpha.11.1')).toBe(true)
    expect(codexAtLeast(MIN_CODEX)).toBe(true)
    expect(codexAtLeast('0.166.9')).toBe(false)
    expect(codexAtLeast('1.0.0')).toBe(true)
    expect(codexAtLeast('codex-cli 0.170.0')).toBe(false)
    expect(codexAtLeast('nonsense')).toBe(false)
  })
})

// The page waited for every provider's
// live check before it showed anything, so the slowest program held all three on "Checking accounts...".
describe('accounts page data: saved accounts at once, live checks in the background', () => {
  function slowPrograms() {
    // Answers `auth status` after 2.5 s; a program that is no ACP server simply ends then.
    const slow = join(dir, 'slow.mjs')
    writeFileSync(slow, "setTimeout(() => process.stdout.write(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'amy@example.com', subscriptionType: 'max' })), 2500)\n")
    const { s } = service({ HELM_CLAUDE_PATH: slow, HELM_GEMINI_PATH: slow })
    // What the user's profile holds: the three accounts Helm already found.
    s.pool.add('claude', 'local-claude', { connected: true, email: 'amy@example.com', plan: 'max' })
    s.pool.add('chatgpt', 'local-chatgpt', { connected: true, email: 'amy@example.com', plan: 'team' })
    s.pool.add('gemini', 'local-gemini', { connected: true, email: null, plan: 'Google AI Pro' })
    return s
  }
  const settled = async (s: SubscriptionService) => {
    for (let i = 0; i < 100; i++) {
      const view = await s.accountView()
      if (!view.checking) return view
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('the checks never finished')
  }

  it('the first view is the saved accounts, at once, marked while their checks run', async () => {
    const s = slowPrograms()
    const t0 = Date.now()
    const view = await s.accountView(false)
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(view.accounts.map((a) => a.provider)).toEqual(['claude', 'chatgpt', 'gemini'])
    expect(view.checking).toEqual(expect.arrayContaining(['claude', 'gemini']))
    expect(view.accounts.find((a) => a.provider === 'claude')).toMatchObject({ connected: true, plan: 'max', checking: true })
    // The checks land in the background; the page's next poll shows them.
    const after = await settled(s)
    expect(after.accounts.find((a) => a.provider === 'claude')).toMatchObject({ connected: true, email: 'amy@example.com' })
    expect(after.accounts.some((a) => a.checking)).toBe(false)
  }, 20_000)

  it('a program that gives no answer (timed out, killed) leaves the account as saved, not "Signed out"', async () => {
    const mute = join(dir, 'mute.mjs')
    writeFileSync(mute, 'process.exit(1)\n')
    const { s } = service({ HELM_CLAUDE_PATH: mute })
    s.pool.add('claude', 'local-claude', { connected: true, email: 'amy@example.com', plan: 'max' })
    await s.prepareAccounts('claude', true)
    expect(s.pool.find('local-claude')).toMatchObject({ connected: true, email: 'amy@example.com' })
  })

  it('Refresh waits for fresh results, but never past its cap for one slow provider', async () => {
    const s = new SubscriptionService({ ...(slowPrograms() as unknown as { o: ConstructorParameters<typeof SubscriptionService>[0] }).o, accountCheckMs: 300 })
    const t0 = Date.now()
    const view = await s.accountView(true)
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(view.checking).toEqual(expect.arrayContaining(['claude']))
    await settled(s)
  }, 20_000)
})

