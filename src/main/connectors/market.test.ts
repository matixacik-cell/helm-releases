import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { DEFAULT_CONNECTORS, markedBrand } from '@shared/connectors'
import { FEATURED } from '@shared/mcp-featured'
import { freeName, fromRegistry, isExactVersion, programLaunch, reachLine, serverNameOf } from '@shared/mcp-market'
import { startFakeRemoteMcp } from '../../../scripts/lib/fake-remote-mcp.mjs'
import { findGitBash, IS_WIN } from '../platform'
import { HeadersEndpoint, headersHelperCommand } from './headers'
import { discover, probe, signIn } from './oauth'
import { RegistryCache } from './registry'
import { ConnectorService, programsOn, shieldConnectorEnv } from './service'
import { HelmConnectorStore } from './store'

const scratch = mkdtempSync(join(tmpdir(), 'helm-mcp-market-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 10 }))
const dir = (name: string) => mkdtempSync(join(scratch, `${name}-`))
/** A hidden run's "browser": follow the sign-in page (the fake approves with a 302 to the loopback). */
const follow = (url: string) => void fetch(url).catch(() => undefined)

describe('the Featured list', () => {
  it('has unique ids and names, a sentence each, and only exact versions', () => {
    expect(new Set(FEATURED.map((e) => e.id)).size).toBe(FEATURED.length)
    expect(new Set(FEATURED.map((e) => e.name)).size).toBe(FEATURED.length)
    for (const e of FEATURED) {
      expect(e.description.endsWith('.')).toBe(true)
      expect(!!e.remote !== !!e.program).toBe(true)
      if (e.program) expect(programLaunch(e.program, e.keys)).not.toBeNull()
      if (e.remote) expect(e.remote.url.startsWith('https://')).toBe(true)
    }
  })
  it('pins program servers', () => {
    const pw = FEATURED.find((e) => e.id === 'playwright')!
    expect(programLaunch(pw.program!)).toEqual({ command: 'npx', args: ['-y', '@playwright/mcp@0.0.85'] })
  })
  it('says what each can reach in plain words', () => {
    expect(reachLine(FEATURED.find((e) => e.id === 'notion')!)).toContain('You sign in on Notion’s own page')
    expect(reachLine(FEATURED.find((e) => e.id === 'github')!)).toContain('gh program')
    expect(reachLine(FEATURED.find((e) => e.id === 'playwright')!)).toContain('Runs a program on this computer with Node.js')
  })
})

describe('reading GitHub’s registry', () => {
  const item = (server: Record<string, unknown>, status = 'active') => ({ server: { name: 'io.github.acme/thing', description: 'Does a thing.', repository: { url: 'https://github.com/acme/thing' }, ...server }, _meta: { 'io.modelcontextprotocol.registry/official': { status } } })
  it('prefers a streamable HTTP remote, with a key header when one is required', () => {
    const e = fromRegistry(item({ remotes: [{ type: 'streamable-http', url: 'https://mcp.acme.dev/mcp', headers: [{ name: 'Authorization', value: 'Bearer {ACME_KEY}', isRequired: true, isSecret: true, description: 'Acme key' }] }] }))
    expect(e).toMatchObject({ id: 'registry:io.github.acme/thing', name: 'thing', publisher: 'acme', remote: { url: 'https://mcp.acme.dev/mcp', auth: 'key' }, keys: [{ name: 'Authorization', prefix: 'Bearer ', label: 'Acme key' }] })
  })
  it('lets Tinihero find out about a remote with no required header', () => {
    expect(fromRegistry(item({ remotes: [{ type: 'streamable-http', url: 'https://mcp.acme.dev/mcp' }] }))?.remote?.auth).toBe('auto')
  })
  it('skips SSE, floating versions, unfillable arguments and inactive entries', () => {
    expect(fromRegistry(item({ remotes: [{ type: 'sse', url: 'https://x.dev/sse' }] }))).toBeNull()
    expect(fromRegistry(item({ packages: [{ registryType: 'npm', identifier: 'thing', version: 'latest', transport: { type: 'stdio' } }] }))).toBeNull()
    expect(fromRegistry(item({ packages: [{ registryType: 'npm', identifier: 'thing', version: '1.0.0', transport: { type: 'stdio' }, packageArguments: [{ type: 'positional', isRequired: true }] }] }))).toBeNull()
    expect(fromRegistry(item({ remotes: [{ type: 'streamable-http', url: 'https://x.dev/mcp' }] }, 'deprecated'))).toBeNull()
  })
  it('turns packages into pinned commands with their keys', () => {
    const npm = fromRegistry(item({ packages: [{ registryType: 'npm', identifier: '@acme/thing-mcp', version: '2.3.4', transport: { type: 'stdio' }, environmentVariables: [{ name: 'ACME_KEY', isSecret: true, description: 'Your key' }] }] }))
    expect(npm?.program).toEqual({ runner: 'npx', package: '@acme/thing-mcp', version: '2.3.4' })
    expect(npm?.keys).toEqual([{ name: 'ACME_KEY', label: 'Your key', secret: true, required: false }])
    const py = fromRegistry(item({ packages: [{ registryType: 'pypi', identifier: 'thing-mcp', version: '0.0.1a4', transport: { type: 'stdio' } }] }))
    expect(programLaunch(py!.program!)).toEqual({ command: 'uvx', args: ['thing-mcp==0.0.1a4'] })
    const oci = fromRegistry(item({ packages: [{ registryType: 'oci', identifier: 'docker.io/acme/thing:1.2.0', transport: { type: 'stdio' }, version: '1.2.0', environmentVariables: [{ name: 'K', isRequired: true }] }] }))
    expect(programLaunch(oci!.program!, oci!.keys)).toEqual({ command: 'docker', args: ['run', '-i', '--rm', '-e', 'K', 'acme/thing:1.2.0'] })
  })
  it('knows an exact version', () => {
    expect(['1.2.3', '0.0.85', 'v2.0.0', '0.0.1a4'.replace('a', '-a')].every(isExactVersion)).toBe(true)
    expect(['latest', '^1.0.0', '1.x', '>=2', ''].some(isExactVersion)).toBe(false)
  })
  it('names servers safely and never twice', () => {
    expect(serverNameOf('io.github.Acme/My Thing!')).toBe('my-thing')
    expect(freeName('notion', new Set(['notion', 'notion-2']))).toBe('notion-3')
  })
  it('fetches at most once a day and keeps the old list when GitHub says no', async () => {
    let calls = 0
    let now = 1_000_000
    let busy = false
    const fake = (async () => {
      calls++
      if (busy) return new Response('{}', { status: 429 })
      const servers = [item({ remotes: [{ type: 'streamable-http', url: 'https://a.dev/mcp' }] }), item({ name: 'x/sse', remotes: [{ type: 'sse', url: 'https://b.dev/sse' }] })]
      return Response.json({ servers, metadata: { count: 2 } })
    }) as unknown as typeof fetch
    const cache = new RegistryCache(join(dir('reg'), 'registry.json'), { url: 'https://registry.test/v0.1/servers', fetch: fake, now: () => now })
    const first = await cache.refresh()
    expect(first.entries.length).toBe(1)
    expect(first.skipped).toBe(1)
    await cache.refresh()
    expect(calls).toBe(1)
    now += 25 * 60 * 60 * 1000
    busy = true
    const later = await cache.refresh()
    expect(calls).toBe(2)
    expect(later.entries.length).toBe(1)
    expect(later.problem).toMatch(/busy/)
  })
})

describe('signing in (fake sign-in server, loopback on 127.0.0.1)', () => {
  it('finds the sign-in server and refuses one without PKCE', async () => {
    const s = await startFakeRemoteMcp()
    const p = await probe(fetch, s.url)
    expect(p.open).toBe(false)
    const as = await discover(fetch, s.url, p.open ? { resourceMetadata: null, scope: null } : p)
    expect(as).toMatchObject({ resource: s.url, issuer: s.origin, registrationEndpoint: `${s.origin}/register` })
    await s.close()
    const weak = await startFakeRemoteMcp({ noPkce: true })
    await expect(signIn(weak.url, { open: follow })).rejects.toMatchObject({ detail: expect.stringContaining('no PKCE') })
    await weak.close()
  })
  it('signs in with PKCE S256 and a fresh registration, then the token works', async () => {
    const s = await startFakeRemoteMcp({ tools: ['search', 'create_page'] })
    const opened: string[] = []
    const t = await signIn(s.url, { open: (u) => (opened.push(u), follow(u)) })
    expect(t?.accessToken).toBe(s.issued[0])
    const auth = new URL(opened[0]!)
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256')
    expect(auth.searchParams.get('resource')).toBe(s.url)
    expect(auth.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    await s.close()
  })
  it('says nothing is needed for an open server', async () => {
    const s = await startFakeRemoteMcp({ auth: 'none' })
    expect(await signIn(s.url, { open: follow })).toBeNull()
    await s.close()
  })
  it('can be stopped while it waits', async () => {
    const s = await startFakeRemoteMcp({ approve: false })
    const ctl = new AbortController()
    const run = signIn(s.url, { open: follow, signal: ctl.signal })
    await new Promise((r) => setTimeout(r, 300))
    ctl.abort()
    await expect(run).rejects.toMatchObject({ cancelled: true })
    await s.close()
  })
})

describe('the store', () => {
  const mode = (path: string) => (process.platform === 'win32' ? 'none on Windows' : statSync(path).mode & 0o777)
  const only = (bits: number) => (process.platform === 'win32' ? 'none on Windows' : bits)
  it('keeps definitions and secrets in separate 0600 files, in a 0700 folder', async () => {
    const d = join(dir('store'), 'connectors')
    const store = new HelmConnectorStore(d)
    store.saveServer({ name: 'a', title: 'A', marketId: null, version: null, transport: 'http', url: 'https://a.dev/mcp', headerNames: ['X-Key'], auth: 'key', addedAt: 1 })
    await store.updateSecrets('a', { headers: { 'X-Key': 'sekrit-123' } })
    expect(mode(d)).toBe(only(0o700))
    expect(mode(join(d, 'servers.json'))).toBe(only(0o600))
    expect(mode(join(d, 'secrets.json'))).toBe(only(0o600))
    expect(readFileSync(join(d, 'servers.json'), 'utf8')).not.toContain('sekrit')
    await store.removeServer('a')
    expect(readFileSync(join(d, 'secrets.json'), 'utf8')).not.toContain('sekrit')
  })
})

const make = (o: Partial<ConstructorParameters<typeof ConnectorService>[0]> = {}) => {
  const home = dir('home')
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { figma: { command: 'figma-mcp' } } }))
  const store = new HelmConnectorStore(join(home, 'helm-connectors'))
  const opts = { home: () => home, env: () => ({ PATH: '/usr/bin' }), settings: () => DEFAULT_CONNECTORS, runDir: join(home, 'run'), store, programs: () => ({ npx: true, uvx: false, docker: false }), ...o }
  return { svc: new ConnectorService(opts), store, home, opts }
}

describe('the service', () => {
  it('says what is missing instead of installing Node, uv or Docker', async () => {
    const { svc } = make({ programs: () => ({ npx: false, uvx: false, docker: false }) })
    expect(await svc.install({ id: 'playwright' })).toEqual({ ok: false, reason: 'missing-program', runner: 'npx' })
  })
  it('asks for a key first, then keeps it out of the definition and the list', async () => {
    const { svc, store } = make()
    expect(await svc.install({ id: 'firecrawl' })).toMatchObject({ ok: false, reason: 'needs-keys' })
    expect(await svc.install({ id: 'firecrawl', keys: { FIRECRAWL_API_KEY: 'fc-secret-999' } })).toEqual({ ok: true, name: 'firecrawl', signIn: false })
    expect(store.server('firecrawl')).toMatchObject({ command: 'npx', args: ['-y', 'firecrawl-mcp@3.38.0'], envNames: ['FIRECRAWL_API_KEY'] })
    expect(JSON.stringify(await svc.list(null))).not.toContain('fc-secret-999')
    const set = await svc.resolvedServers({ helm: ['firecrawl'], user: [], project: [] }, '/tmp')
    expect(set).toEqual([{ name: 'firecrawl', scope: 'helm', type: 'stdio', command: 'npx', args: ['-y', 'firecrawl-mcp@3.38.0'], env: { FIRECRAWL_API_KEY: 'fc-secret-999' } }])
  })
  it('never takes a name the user\'s Claude Code already uses', async () => {
    const { svc } = make()
    expect(await svc.install({ id: 'figma' })).toMatchObject({ ok: true, name: 'figma-2' })
  })
  it('GitHub uses the gh sign-in, never stored, else a pasted token', async () => {
    const { svc, store, opts } = make({ ghToken: async () => 'gho_fromGhProgram123456789012345' })
    expect(await svc.install({ id: 'github' })).toEqual({ ok: true, name: 'github', signIn: false })
    expect(await svc.headersFor('github')).toEqual({ Authorization: 'Bearer gho_fromGhProgram123456789012345' })
    expect(JSON.stringify(store.secrets('github'))).not.toContain('gho_')
    const svc2 = new ConnectorService({ ...opts, ghToken: async () => null })
    expect(await svc2.headersFor('github')).toBeNull()
    await svc2.setKeys('github', { Authorization: 'github_pat_pasted0000000000' })
    expect(await svc2.headersFor('github')).toEqual({ Authorization: 'Bearer github_pat_pasted0000000000' })
    expect((await svc2.list(null)).helm[0]?.helm).toMatchObject({ signedIn: true, via: 'token' })
  })
  it('signs in, gives Claude a headersHelper (no token in its config) and Pi fresh headers, and refreshes', async () => {
    const s = await startFakeRemoteMcp({ expiresIn: 30 })
    const { svc, store } = make({ openUrl: follow, headersHelper: () => ({ command: 'helm-mcp-headers', release: () => {} }) })
    // A registry entry with no required header: Helm finds out it needs a sign-in.
    const entry = fromRegistry({ server: { name: 'io.github.acme/notes', description: 'Notes.', remotes: [{ type: 'streamable-http', url: s.url.replace('http:', 'https:') }] } })!
    expect(entry.remote?.auth).toBe('auto')
    store.saveServer({ name: 'notes', title: 'Notes', marketId: null, version: null, transport: 'http', url: s.url, auth: 'oauth', addedAt: 1 })
    expect((await svc.list(null)).helm[0]?.helm?.signedIn).toBe(false)
    expect(await svc.signIn('notes')).toEqual({ ok: true, detail: 'Signed in to Notes.' })
    expect((await svc.list(null)).helm[0]?.helm?.signedIn).toBe(true)
    const claude = await svc.launch({ helm: ['notes'], user: [], project: [] }, '/tmp').servers()
    expect(claude.notes).toEqual({ type: 'http', url: s.url, headersHelper: 'helm-mcp-headers' })
    // expires in 30 s, which is inside the refresh minute: every ask refreshes.
    const pi = await svc.resolvedServers({ helm: ['notes'], user: [], project: [] }, '/tmp')
    expect(pi[0]).toMatchObject({ type: 'http', url: s.url, headers: { Authorization: `Bearer ${s.issued[1]}` } })
    expect(s.issued.length).toBe(2)
    expect(await svc.check({ scope: 'helm', name: 'notes' })).toMatchObject({ state: 'ready', tools: 2 })
    await s.close()
  })
  it('adds custom servers from the form and from pasted JSON, secrets kept apart', async () => {
    const { svc, store } = make()
    const preview = svc.parseJson(JSON.stringify({ mcpServers: { 'My Tool': { command: 'node', args: ['tool.js', '--api-key', 'sk-paste-abcdefghijk'], env: { TOKEN: 'tok-777' } }, old: { type: 'sse', url: 'https://x.dev/sse' } } }))
    expect(preview.servers).toEqual([expect.objectContaining({ name: 'my-tool', kind: 'local', hiddenValues: 1 })])
    expect(JSON.stringify(preview.servers)).not.toContain('sk-paste')
    expect(preview.problem).toMatch(/1 could not be used/)
    const r = await svc.addCustom({ json: JSON.stringify({ mcpServers: { 'My Tool': { command: 'node', args: ['tool.js'], env: { TOKEN: 'tok-777' } } } }) })
    expect(r.added).toEqual(['my-tool'])
    expect(readFileSync(join(store.dir, 'servers.json'), 'utf8')).not.toContain('tok-777')
    expect(store.secrets('my-tool').env).toEqual({ TOKEN: 'tok-777' })
    const form = await svc.addCustom([{ name: 'local', url: 'ftp://nope' }])
    expect(form.added).toEqual([])
    expect(form.problem).toMatch(/https/)
  })
  it('removes a connector and everything private it held', async () => {
    const { svc, store } = make()
    await svc.install({ id: 'brave-search', keys: { BRAVE_API_KEY: 'brave-key-1' } })
    expect(await svc.remove('brave-search')).toBe(true)
    expect(store.server('brave-search')).toBeUndefined()
    expect(store.secrets('brave-search')).toEqual({})
  })
})

describe('headers for Claude', () => {
  // The shells Claude may use: on Windows cmd or Git Bash, and Helm's folder can have a space in it there.
  const shells: [string, string, string[]][] = IS_WIN ? [['cmd', '', []], ['Git Bash', findGitBash() ?? 'no Git Bash', ['-c']]] : [['sh', '/bin/sh', ['-c']]]
  it.each(shells)('the helper script prints what main hands it, and fails closed (%s)', async (_name, shell, flags) => {
    const ep = new HeadersEndpoint(async (name) => (name === 'notes' ? { Authorization: 'Bearer abc' } : null))
    await ep.start()
    const { file, release } = ep.grant({ notes: 'https://n.dev/mcp' }, dir('Ann Lee run'))
    const bin = join(dir('helper'), 'Ann Lee')
    cpSync(join(__dirname, 'bin'), bin, { recursive: true })
    const command = headersHelperCommand(file, { node: process.execPath, script: join(bin, 'helm-mcp-headers.mjs') })
    // Async: the endpoint lives in this process and must keep answering while the script runs.
    const run = (name: string) =>
      new Promise<{ status: number | null; stdout: string }>((resolve) => {
        const env = { ...process.env, CLAUDE_CODE_MCP_SERVER_NAME: name }
        const c = shell ? spawn(shell, [...flags, command], { env }) : spawn(command, { env, shell: true })
        let stdout = ''
        c.stdout.on('data', (d) => (stdout += d))
        c.on('exit', (status) => resolve({ status, stdout }))
      })
    const ok = await run('notes')
    expect(ok.status).toBe(0)
    expect(JSON.parse(ok.stdout)).toEqual({ Authorization: 'Bearer abc' })
    const no = await run('other')
    expect(no.status).toBe(1)
    expect(no.stdout).toBe('')
    // Nothing on the command line opens the endpoint, and an ended chat's helper gets nothing.
    expect(command).not.toContain(JSON.parse(readFileSync(file, 'utf8')).ticket)
    expect((await fetch(`${ep.url}?server=notes`)).status).toBe(404)
    release()
    expect((await run('notes')).status).toBe(1)
    ep.stop()
  })

  it('gives a chat headers only for its own connectors, at the address they had, while it runs', async () => {
    const { svc, store } = make({ headersHelper: (servers) => {
      const g = ep.grant(servers, runDir)
      return { command: headersHelperCommand(g.file, { node: 'node', script: 'helper.mjs' }), release: g.release }
    } })
    const runDir = dir('tickets')
    const ep = new HeadersEndpoint((name, url) => svc.headersFor(name, url))
    await ep.start()
    const at = (name: string) => ({ name, title: name, marketId: null, version: null, transport: 'http' as const, url: `https://${name}.dev/mcp`, auth: 'oauth' as const, addedAt: 1 })
    for (const name of ['one', 'two']) {
      store.saveServer(at(name))
      await store.updateSecrets(name, { oauth: { clientId: 'c', accessToken: `ZZ-TEST-${name}`, tokenEndpoint: 'https://n.dev/t', resource: at(name).url, issuer: 'https://n.dev' } })
    }
    const start = async (name: string) => {
      const chat = svc.launch({ helm: [name], user: [], project: [] }, '/tmp')
      const servers = await chat.servers()
      const command = String(servers[name]!.headersHelper)
      const { url, ticket } = JSON.parse(readFileSync(/['"]([^'"]+\.json)['"]$/.exec(command)![1]!, 'utf8')) as { url: string; ticket: string }
      expect(command).not.toContain(ticket)
      const ask = (server: string) => fetch(`${url}?server=${server}`, { headers: { authorization: `Bearer ${ticket}` } })
      return { ask, end: () => chat.release!(servers) }
    }
    const [one, two] = [await start('one'), await start('two')]
    expect(await (await one.ask('one')).json()).toEqual({ Authorization: 'Bearer ZZ-TEST-one' })
    expect(await (await two.ask('two')).json()).toEqual({ Authorization: 'Bearer ZZ-TEST-two' })
    const lookups: string[] = []
    const secrets = store.secrets.bind(store)
    store.secrets = (name) => (lookups.push(name), secrets(name))
    expect((await one.ask('two')).ok).toBe(false)
    store.saveServer({ ...at('two'), url: 'https://elsewhere.dev/mcp' })
    expect((await two.ask('two')).ok).toBe(false)
    one.end()
    expect((await one.ask('one')).ok).toBe(false)
    expect(lookups).toEqual([])
    expect(readdirSync(runDir)).toHaveLength(1)
    ep.stop()
  })
})

describe('which programs this computer has', () => {
  it('reads the test knob, else the PATH', () => {
    expect(programsOn('', { HELM_MCP_FAKE_PROGRAMS: 'uvx' })).toEqual({ npx: false, uvx: true, docker: false })
    const bin = dir('bin')
    writeFileSync(join(bin, 'npx'), '')
    expect(programsOn(bin, {})).toEqual({ npx: true, uvx: false, docker: false })
  })
})

describe('connector programs never inherit Tinihero’s private names', () => {
  it('blanks HELM_* and keys for program servers, keeps their own values, leaves remote ones alone', () => {
    const out = shieldConnectorEnv(
      { a: { command: 'x', env: { HELM_SITES_TOKEN: 'mine', OWN: '1' } }, b: { command: 'y' }, r: { type: 'http', url: 'https://r.dev/mcp' } },
      { PATH: '/bin', HOME: '/h', HELM_BROWSER_TOKEN: 't', HELM_SITES_TOKEN: 's', ANTHROPIC_API_KEY: 'k' }
    )
    expect(out.a?.env).toEqual({ HELM_BROWSER_TOKEN: '', HELM_SITES_TOKEN: 'mine', ANTHROPIC_API_KEY: '', OWN: '1' })
    expect(out.b?.env).toEqual({ HELM_BROWSER_TOKEN: '', HELM_SITES_TOKEN: '', ANTHROPIC_API_KEY: '' })
    expect(out.r).toEqual({ type: 'http', url: 'https://r.dev/mcp' })
  })
})

describe('review fixes', () => {
  it('an offline refresh keeps the sign-in; a refused one signs out', async () => {
    const home = dir('home')
    const store = new HelmConnectorStore(join(home, 'c'))
    store.saveServer({ name: 'n', title: 'N', marketId: null, version: null, transport: 'http', url: 'https://n.dev/mcp', auth: 'oauth', addedAt: 1 })
    const old = { clientId: 'c', accessToken: 'at-old', refreshToken: 'rt', expiresAt: 1, tokenEndpoint: 'https://n.dev/token', resource: 'https://n.dev/mcp', issuer: 'https://n.dev' }
    await store.updateSecrets('n', { oauth: old })
    const make = (f: typeof fetch) => new ConnectorService({ home: () => home, env: () => ({}), settings: () => DEFAULT_CONNECTORS, runDir: join(home, 'run'), store, fetch: f })
    const offline = (async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    expect(await make(offline).headersFor('n')).toBeNull()
    expect(store.secrets('n').oauth?.refreshToken).toBe('rt')
    const refused = (async () => Response.json({ error: 'invalid_grant' }, { status: 400 })) as unknown as typeof fetch
    expect(await make(refused).headersFor('n')).toBeNull()
    expect(store.secrets('n').oauth).toBeUndefined()
  })
  it('never writes over a secrets file it cannot read', async () => {
    const d = join(dir('store'), 'c')
    const store = new HelmConnectorStore(d)
    await store.updateSecrets('a', { env: { K: 'v' } })
    writeFileSync(join(d, 'secrets.json'), 'not json {')
    await store.updateSecrets('b', { env: { K: 'w' } })
    const kept = readdirSync(d).find((f) => f.startsWith('secrets.json.unreadable-'))
    expect(kept && readFileSync(join(d, kept), 'utf8')).toBe('not json {')
    expect(store.secrets('b').env).toEqual({ K: 'w' })
  })
  it('leaves out packages that require arguments, and brands Tinihero has no mark for', () => {
    const e = fromRegistry({ server: { name: 'x/y', description: 'd', packages: [{ registryType: 'npm', identifier: 'y', version: '1.0.0', transport: { type: 'stdio' }, packageArguments: [{ type: 'positional', isRequired: true, value: 'stdio' }] }] } })
    expect(e).toBeNull()
    expect(markedBrand('notion')).toBe('notion')
    expect(markedBrand('exa')).toBeNull()
  })
})
