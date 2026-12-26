import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { devCommand, frameworkArgs, runScript, stripAnsi, urlInLog } from './command'
import { detectSite, findSites, siteForCwd } from './detect'
import { isPortFree, lanAddress, pickPort } from './ports'
import { resolveInRoot } from './static-server'
import { SitesManager, probe } from './manager'
import { SitesControlServer, runSitesCommand } from './control-server'
import { CLAUDE_SITE_TOOLS, SITE_TOOL_NAMES, pathWithSitesTools, sitesEnv } from './engine-glue'
import { TOOLS, parseCli } from './bin/lib.mjs'

const root = mkdtempSync(join(tmpdir(), 'helm-sites-test-'))
// Site ids are real paths (/var -> /private/var on a Mac).
const real = (p: string) => realpathSync(p)
afterAll(() => rmSync(root, { recursive: true, force: true }))

function project(name: string, files: Record<string, string>): string {
  const dir = join(root, name)
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  return dir
}
const pkg = (o: object) => JSON.stringify(o)

describe('site detection (fixture projects)', () => {
  const next = project('client-next', {
    'package.json': pkg({ name: 'harbor-next', scripts: { dev: 'next dev --turbopack', build: 'next build' }, dependencies: { next: '16.0.0', react: '19.0.0' } }),
    'app/icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'pnpm-lock.yaml': ''
  })
  const vite = project('client-vite', {
    'package.json': pkg({ name: 'bakery', scripts: { dev: 'vite', build: 'vite build' }, devDependencies: { vite: '7.0.0' } }),
    'index.html': '<!doctype html>',
    'node_modules/.keep': ''
  })
  const html = project('plain-html', { 'index.html': '<h1>Hi</h1>', 'favicon.png': 'png' })
  const electron = project('desktop-app', { 'package.json': pkg({ scripts: { dev: 'electron-vite dev' }, devDependencies: { electron: '44', 'electron-vite': '6', vite: '7' } }) })
  const lib = project('a-library', { 'package.json': pkg({ name: 'lib', scripts: { test: 'vitest' } }) })
  const express = project('api-server', { 'package.json': pkg({ name: 'api', scripts: { start: 'node server.js' }, dependencies: { express: '5' } }) })
  // A chat folder that holds the site one level down.
  const chat = join(root, 'chat-2026-11-07')
  project('chat-2026-11-07/my-site', { 'package.json': pkg({ name: 'my-site', scripts: { dev: 'astro dev' }, dependencies: { astro: '5' } }) })

  it('finds Next.js, Vite and plain HTML, with framework, script, package manager and favicon', async () => {
    const n = await detectSite(next)
    expect(n).toMatchObject({ name: 'harbor-next', framework: 'next', script: 'dev', packageManager: 'pnpm', needsInstall: true })
    expect(n?.favicon).toMatch(/^data:image\/svg\+xml;base64,/)
    expect(await detectSite(vite)).toMatchObject({ name: 'bakery', framework: 'vite', packageManager: 'npm' })
    expect((await detectSite(vite))?.needsInstall).toBeUndefined()
    expect(await detectSite(html)).toMatchObject({ name: 'plain-html', framework: 'static', favicon: expect.stringMatching(/^data:image\/png/) })
    expect(await detectSite(express)).toMatchObject({ framework: 'node', script: 'start' })
  })

  it('skips desktop apps and libraries', async () => {
    expect(await detectSite(electron)).toBeNull()
    expect(await detectSite(lib)).toBeNull()
  })

  it('looks one level down (chat folders) and never twice', async () => {
    const found = await findSites([chat, html, html])
    expect(found.map((s) => s.name)).toEqual(['my-site', 'plain-html'])
    expect(found[0]).toMatchObject({ framework: 'astro', root: chat })
    expect((await findSites([root])).map((s) => s.name).sort()).toEqual(['api', 'bakery', 'harbor-next', 'plain-html'])
  })

  it('the AI\'s folder: the site at cwd, above it, or the only one inside', async () => {
    expect((await siteForCwd(join(next, 'app'))).site?.dir).toBe(next)
    expect((await siteForCwd(chat)).site?.name).toBe('my-site')
    expect((await siteForCwd(root)).site).toBeNull()
    expect((await siteForCwd(root)).candidates.length).toBeGreaterThan(1)
  })
})

describe('dev commands', () => {
  const site = (framework: string, pm = 'npm') => ({ id: 'x', dir: '/x', name: 'x', framework, script: 'dev', packageManager: pm, favicon: null, root: '/x' }) as never
  it('each framework gets its own port flag, and the Wi-Fi flag for the phone', () => {
    expect(frameworkArgs({ framework: 'next' }, 3001, false)).toEqual(['-p', '3001'])
    expect(frameworkArgs({ framework: 'next' }, 3001, true)).toEqual(['-p', '3001', '-H', '0.0.0.0'])
    expect(frameworkArgs({ framework: 'vite' }, 5174, true)).toEqual(['--port', '5174', '--strictPort', '--host', '0.0.0.0'])
    expect(frameworkArgs({ framework: 'cra' }, 3000, true)).toEqual([])
  })
  it('npm needs "--", pnpm/yarn/bun do not; Windows runs the .cmd shims', () => {
    expect(runScript('npm', 'dev', ['-p', '1'], false)).toEqual({ command: 'npm', args: ['run', 'dev', '--', '-p', '1'] })
    expect(runScript('pnpm', 'dev', ['-p', '1'], false)).toEqual({ command: 'pnpm', args: ['run', 'dev', '-p', '1'] })
    expect(runScript('npm', 'dev', [], true).command).toBe('npm.cmd')
    const c = devCommand(site('cra'), 3005, true, false)
    expect(c.env).toMatchObject({ PORT: '3005', HOST: '0.0.0.0', BROWSER: 'none' })
  })
  it('reads the port a server printed, and strips colours', () => {
    expect(urlInLog('  ➜  Local:   http://localhost:5175/')).toEqual({ port: 5175 })
    expect(urlInLog('ready on http://127.0.0.1:3000')).toEqual({ port: 3000 })
    expect(urlInLog('nothing here')).toBeNull()
    expect(stripAnsi('\u001b[32mready\u001b[39m in 300ms\r')).toBe('ready in 300ms')
  })
  it('the static server never leaves its folder', () => {
    expect(resolveInRoot('/site', '/a/b.html')).toBe('/site/a/b.html')
    expect(resolveInRoot('/site', '/../../etc/passwd')).toBe('/site/etc/passwd')
    expect(resolveInRoot('/site', '/%2e%2e/%2e%2e/etc/passwd')).toBe('/site/etc/passwd')
    expect(resolveInRoot('/site', '/x%00y')).toBeNull()
  })
})

describe('what a plain HTML preview serves', () => {
  const MARK = 'PRIVATE-MARKER'
  const outside = project('serving/outside', { 'index.html': MARK, 'secret.html': MARK, 'notes.txt': MARK })
  const dir = project('serving/public-site', {
    'index.html': '<h1>home</h1>',
    'about.html': 'about',
    'css/style.css': 'body{}',
    'docs/index.html': 'docs',
    'node_modules/.pnpm/three/index.js': 'three',
    '.well-known/security.txt': 'contact',
    '.env': MARK,
    '.git/config': MARK,
    'docs/.hidden/page.html': MARK,
    'server.key': MARK,
    'credentials.json': MARK
  })
  // A junction needs no rights on Windows; file links do, so there the folder links are what is checked.
  const link = (to: string, at: string, type: 'junction' | 'file') => {
    try {
      symlinkSync(to, join(dir, at), type)
    } catch (e) {
      if (process.platform !== 'win32') throw e
    }
  }
  link(outside, 'linked', 'junction')
  mkdirSync(join(dir, 'gallery'))
  link(join(outside, 'index.html'), 'gallery/index.html', 'file')
  link(join(outside, 'secret.html'), 'pretty.html', 'file')
  link(join(dir, '.git'), 'repo', 'junction')
  link(join(dir, 'about.html'), 'team.html', 'file')
  link(join(dir, 'node_modules', '.pnpm', 'three'), 'node_modules/three', 'junction')

  it('serves the site and refuses hidden files, key files and links that lead out, for GET and HEAD', async () => {
    const m = new SitesManager({ basePort: 47500 })
    const { port } = await m.startDir(dir)
    const ask = async (path: string, method: string) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method })
      return { status: res.status, text: await res.text() }
    }
    for (const [path, text] of [['/', '<h1>home</h1>'], ['/about', 'about'], ['/css/style.css', 'body{}'], ['/docs/', 'docs'], ['/team', 'about'], ['/node_modules/three/index.js', 'three'], ['/.well-known/security.txt', 'contact']]) {
      expect(await ask(path!, 'GET'), path).toEqual({ status: 200, text })
      expect(await ask(path!, 'HEAD'), path).toEqual({ status: 200, text: '' })
    }
    for (const path of ['/.env', '/%2eenv', '/.git/config', '/docs/.hidden/page', '/server.key', '/credentials.json', '/linked/', '/linked/notes.txt', '/gallery/', '/gallery/index.html', '/pretty', '/pretty.html', '/repo/config']) {
      for (const method of ['GET', 'HEAD']) {
        const res = await ask(path, method)
        expect(res.status, `${method} ${path}`).toBe(404)
        expect(res.text).not.toContain(MARK)
      }
    }
    await m.stopAll()
  })
})

describe('ports', () => {
  it('a port in use is not free; pickPort skips it and ports Tinihero handed out', async () => {
    const s = createServer()
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
    const used = (s.address() as { port: number }).port
    expect(await isPortFree(used)).toBe(false)
    const picked = await pickPort(used, new Set([used + 1]))
    expect(picked).not.toBe(used)
    expect(picked).not.toBe(used + 1)
    s.close()
  })
  it('the Wi-Fi address prefers en0 and skips Tailscale / loopback', () => {
    const iface = (address: string, internal = false) => [{ address, family: 'IPv4', internal, netmask: '', mac: '', cidr: null }] as never
    expect(lanAddress({ lo0: iface('127.0.0.1', true), utun4: iface('100.97.1.2'), en5: iface('10.0.0.9'), en0: iface('192.168.1.23') })).toBe('192.168.1.23')
    expect(lanAddress({ 'Wi-Fi': iface('192.168.0.5'), 'vEthernet (WSL)': iface('172.20.0.1') })).toBe('192.168.0.5')
    expect(lanAddress({ lo0: iface('127.0.0.1', true) })).toBeNull()
  })
})

describe('SitesManager (real processes)', () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  it('serves a plain HTML site on a free port, then stops it', async () => {
    const dir = project('static-run', { 'index.html': '<title>Static</title><h1>hello static</h1>', 'about.html': 'about' })
    const events: string[] = []
    const down: string[] = []
    const m = new SitesManager({ emit: (r) => events.push(r.status), basePort: 47100, onDown: (id) => down.push(id) })
    const run = await m.startDir(dir)
    expect(run.status).toBe('running')
    expect(run.url).toMatch(/^http:\/\/localhost:\d+\/$/)
    const res = await fetch(`http://127.0.0.1:${run.port}/about`)
    expect(await res.text()).toBe('about')
    expect(events).toContain('running')
    // Same site again = the same server.
    expect((await m.startDir(dir)).port).toBe(run.port)
    // What is open through it hears the stop first, and the port is nobody's site from then on.
    expect(m.siteOn(run.port!)).toBe(run.id)
    down.length = 0
    const stopping = m.stop(dir)
    expect(down).toEqual([run.id])
    expect(m.siteOn(run.port!)).toBeNull()
    await stopping
    expect(m.run(dir)?.status).toBe('stopped')
    expect(await probe(run.port!)).toBe(false)
  })

  it('runs a package.json dev server on the port it picked, logs it, and kills the whole tree on stopAll (no orphans)', async () => {
    // "dev" starts a shell that starts node (a grandchild), like npm -> next.
    const server = `require('http').createServer((q, s) => s.end('dev ok')).listen(Number(process.env.PORT), () => console.log('ready on http://localhost:' + process.env.PORT)); require('child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })`
    const dir = project('dev-run', {
      'package.json': pkg({ name: 'dev-run', scripts: { dev: 'node server.js' }, dependencies: { express: '5' } }),
      'server.js': server,
      'node_modules/.keep': ''
    })
    const m = new SitesManager({ basePort: 47200 })
    const run = await m.startDir(dir, { by: 'ai' })
    expect(run).toMatchObject({ status: 'running', by: 'ai' })
    expect(await (await fetch(run.url!)).text()).toBe('dev ok')
    expect(m.logs(dir).map((l) => l.text).join('\n')).toMatch(/ready on http:\/\/localhost:\d+/)
    const pids = m.pids()
    expect(pids.length).toBe(1)
    await m.stopAll()
    await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 10_000 })
    expect(await probe(run.port!)).toBe(false)
    expect(m.pids()).toEqual([])
  }, 120_000)

  it('a dev server that crashes is reported as failed with its log', async () => {
    const dir = project('crash-run', {
      'package.json': pkg({ name: 'crash', scripts: { dev: 'node -e "console.error(\'Boom: missing module\'); process.exit(3)"' }, dependencies: { express: '5' } }),
      'node_modules/.keep': ''
    })
    const m = new SitesManager({ basePort: 47300, startTimeoutMs: 10_000 })
    const run = await m.startDir(dir)
    expect(run.status).toBe('failed')
    expect(run.error).toMatch(/stopped by itself/)
    expect(m.logs(dir).map((l) => l.text).join('\n')).toContain('Boom: missing module')
  }, 20_000)
})

describe('the AI tools (helm-sites)', () => {
  it('start / status / logs / stop from the AI\'s folder, through the authenticated local API', async () => {
    const dir = project('ai-site', { 'index.html': '<h1>ai</h1>' })
    const m = new SitesManager({ basePort: 47400 })
    const srv = new SitesControlServer(m)
    const info = await srv.start()
    const call = (command: string, args: object = {}, token = info.token) =>
      fetch(`${info.url}/v1/command`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ command, args, cwd: dir }) })
    expect((await call('status', {}, 'wrong')).status).toBe(401)
    const started = (await (await call('start')).json()) as { ok: boolean; result: { status: string; url: string; name: string } }
    expect(started.ok).toBe(true)
    expect(started.result).toMatchObject({ status: 'running', name: 'ai-site' })
    expect(m.run(dir)?.by).toBe('ai')
    const list = (await runSitesCommand(m, 'list', {}, dir)) as { status: string }[]
    expect(list[0]?.status).toBe('running')
    const logs = (await runSitesCommand(m, 'logs', { lines: 5 }, dir)) as { log: string[] }
    expect(logs.log.join('\n')).toMatch(/Running on/)
    await runSitesCommand(m, 'stop', {}, dir)
    expect(m.run(dir)?.status).toBe('stopped')
    await expect(runSitesCommand(m, 'start', {}, root)).rejects.toThrow(/Several sites here/)
    await expect(runSitesCommand(m, 'nope', {}, dir)).rejects.toThrow(/Unknown command/)
    await srv.stop()
  })

  it('MCP tool names match, env + PATH carry the tools', () => {
    expect(TOOLS.map((t) => t.name)).toEqual([...SITE_TOOL_NAMES])
    expect(CLAUDE_SITE_TOOLS[0]).toBe('mcp__helm-sites__site_start')
    expect(sitesEnv({ url: 'http://127.0.0.1:1', token: 't', binDir: '/b', nodePath: '/n' })).toEqual({ HELM_SITES_URL: 'http://127.0.0.1:1', HELM_SITES_TOKEN: 't', HELM_SITES_NODE: '/n' })
    expect(pathWithSitesTools('/usr/bin:/b', '/b')).toBe('/b:/usr/bin')
  })

  it('the CLI parses start/stop/logs', () => {
    expect(parseCli(['start', '--phone'])).toEqual({ command: 'start', args: { phone: true } })
    expect(parseCli(['start', 'web'])).toEqual({ command: 'start', args: { path: 'web' } })
    expect(parseCli(['stop', '--all'])).toEqual({ command: 'stop', args: { all: true } })
    expect(parseCli(['logs', 'web', '20'])).toEqual({ command: 'logs', args: { path: 'web', lines: 20 } })
    expect(parseCli([])).toEqual({ help: true })
  })
})

describe('one folder = one site', () => {
  it('a symlinked path and the real path are the same site (id = real path)', async () => {
    const dir = project('linked-real', { 'index.html': 'x' })
    const link = join(root, 'linked-alias')
    symlinkSync(dir, link, 'dir')
    expect((await detectSite(link))?.id).toBe(real(dir))
    expect((await findSites([dir, link])).length).toBe(1)
    const m = new SitesManager({ basePort: 47500 })
    await m.startDir(link)
    expect(m.run(dir)?.status).toBe('running')
    await m.stop(dir)
    expect(m.run(link)?.status).toBe('stopped')
  })
})

describe('both brains get the sites tools', () => {
  it('Claude: helm-sites MCP server, read tools unasked on "Ask for approval", HELM_SITES_* env + note; Pi: PATH + env', async () => {
    const { buildClaudeArgs, buildChildEnv } = await import('../engines/claude/launch')
    const { buildPiEnv } = await import('../engines/pi/config')
    const access = { url: 'http://127.0.0.1:9', token: 'tok', binDir: '/helm/sites/bin', nodePath: '/helm/node' }
    const args = buildClaudeArgs({ access: 'ask', systemPrompt: 'x', sitesBinDir: access.binDir })
    const mcp = JSON.parse(args[args.indexOf('--mcp-config') + 1] ?? '{}') as { mcpServers: Record<string, { command: string }> }
    expect(mcp.mcpServers['helm-sites']?.command).toBe('/helm/sites/bin/helm-sites-mcp')
    const allowed = args[args.indexOf('--allowedTools') + 1] ?? ''
    expect(allowed).toContain('mcp__helm-sites__site_status')
    expect(allowed).not.toContain('mcp__helm-sites__site_start')
    const env = buildChildEnv({ HOME: '/h' }, undefined, { sites: access, windows: false })
    expect(env.HELM_SITES_TOKEN).toBe('tok')
    expect(env.PATH?.startsWith('/helm/sites/bin:')).toBe(true)
    const pi = buildPiEnv({ source: { HOME: '/h' }, agentDir: '/a', token: 't', chatId: 'c1', sites: access } as never)
    expect(pi.HELM_SITES_URL).toBe('http://127.0.0.1:9')
    expect(pi.PATH?.startsWith('/helm/sites/bin')).toBe(true)
  })
})
