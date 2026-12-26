import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { findHelmTools, helmToolsEnv, helmToolsName, setHelmTools, verifyHelmTools } from './native-tools'
import { findGitBash } from './platform'
import { CLI_HELP } from './browser/bin/lib.mjs'

const repo = process.cwd()
const binary = join(repo, 'native', 'helm-tools', 'target', 'release', helmToolsName())
const built = existsSync(binary)
const bin = (area: string, file: string) => join(repo, 'src', 'main', area, 'bin', file)

/** These run everywhere, also where the binary is not built: that is how it fell behind the .mjs unseen. */
describe('the native browser tool keeps up with the .mjs', () => {
  const rust = readFileSync(join(repo, 'native', 'helm-tools', 'src', 'browser.rs'), 'utf8')
  it('has the same help text', () => {
    expect(/const HELP: &str = r#"([\s\S]*?)"#;/.exec(rust)?.[1]).toBe(`${CLI_HELP}\n`)
  })
  it('both launchers send it the same commands, and it knows every one', () => {
    const sh = /^ {2}([a-z|_-]+)\)$/m.exec(readFileSync(bin('browser', 'helm-browser'), 'utf8'))![1]!.split('|')
    const cmd = /in \(([a-z _-]+)\) do/.exec(readFileSync(bin('browser', 'helm-browser.cmd'), 'utf8'))![1]!.split(' ')
    expect(cmd).toEqual(sh)
    expect(sh).toContain('page-text')
    const arms = new Set([...rust.matchAll(/^ {8}("[^=]+") =>/gm)].flatMap((m) => [...m[1]!.matchAll(/"([^"]+)"/g)].map((q) => q[1])))
    expect(sh.filter((c) => !arms.has(c))).toEqual([])
  })
})

describe('finding the native binary', () => {
  const only = (...paths: string[]) => (p: string) => paths.includes(p)
  const o = { resourcesPath: '/res', appPath: '/app', env: {}, platform: 'darwin' as const }
  it('the override, then the package, then a local build, then nothing', () => {
    const packaged = join('/res', 'native', 'tinihero-tools')
    const local = join('/app', 'native', 'helm-tools', 'target', 'release', 'helm-tools')
    expect(findHelmTools({ ...o, env: { HELM_TOOLS_BIN: '/x' } }, only('/x', packaged))).toBe('/x')
    expect(findHelmTools(o, only(packaged, local))).toBe(packaged)
    expect(findHelmTools(o, only(local))).toBe(local)
    expect(findHelmTools(o, only())).toBeUndefined()
  })
  it('an override that is not there is passed over', () => {
    expect(findHelmTools({ ...o, env: { HELM_TOOLS_BIN: '/gone' } }, only())).toBeUndefined()
  })
  it('Windows looks for the .exe', () => {
    expect(findHelmTools({ ...o, platform: 'win32' }, (p) => p.endsWith('helm-tools.exe'))).toMatch(/helm-tools\.exe$/)
  })
  it('a chat only gets the variable when there is a binary', () => {
    setHelmTools(undefined)
    expect(helmToolsEnv()).toEqual({})
    setHelmTools('/x/helm-tools')
    expect(helmToolsEnv()).toEqual({ HELM_TOOLS_BIN: '/x/helm-tools' })
    setHelmTools(undefined)
  })
})

describe('proving the binary runs before handing it out', () => {
  it('a file that cannot start is refused, so Tinihero stays on the TypeScript tools', async () => {
    expect(await verifyHelmTools(join(tmpdir(), 'helm-no-such-binary'))).toBe(false)
    expect(await verifyHelmTools(process.execPath, 1)).toBe(false)
  })
  it.skipIf(!built)('the real binary answers', async () => {
    expect(await verifyHelmTools(binary)).toBe(true)
  })
})

interface Answer {
  status?: number
  body: string
  chunked?: boolean
}
interface Run {
  code: number | null
  stdout: string
  stderr: string
  seen: unknown[]
}

describe.skipIf(!built)('the native binary behaves exactly like the .mjs tools', () => {
  let server: Server
  let url: string
  let answer: Answer
  let seen: unknown[]
  const dir = mkdtempSync(join(tmpdir(), 'helm-native-'))

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, host: req.headers.host, authorization: req.headers.authorization, type: req.headers['content-type'], origin: req.headers.origin, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
        if (answer.chunked) {
          res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' })
          res.write(answer.body.slice(0, 5))
          res.end(answer.body.slice(5))
        } else {
          res.writeHead(answer.status ?? 200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(answer.body) })
          res.end(answer.body)
        }
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  })
  afterAll(async () => {
    await new Promise((r) => server.close(r))
    rmSync(dir, { recursive: true, force: true })
  })

  const baseEnv = () => {
    const env: Record<string, string> = {}
    for (const k of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'HOME']) if (process.env[k]) env[k] = process.env[k]!
    return env
  }
  const connected = (u: string) => ({
    HELM_BROWSER_URL: `${u}/`,
    HELM_BROWSER_TOKEN: 'tok-browser',
    HELM_BROWSER_CHAT: 'chat-1',
    HELM_SITES_URL: u,
    HELM_SITES_TOKEN: 'tok-sites',
    HELM_KNOWLEDGE_URL: u,
    HELM_KNOWLEDGE_TOKEN: 'tok-knowledge',
    HELM_KNOWLEDGE_CHAT: 'chat-1'
  })

  function exec(cmd: string, args: string[], env: Record<string, string>, verbatim = false): Promise<Run> {
    seen = []
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { env, cwd: dir, windowsHide: true, windowsVerbatimArguments: verbatim })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d) => (stdout += d))
      child.stderr.on('data', (d) => (stderr += d))
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, stdout, stderr, seen }))
    })
  }
  async function both(tool: 'browser' | 'sites' | 'knowledge', args: string[], env: Record<string, string>) {
    const script = bin(tool, `helm-${tool}.mjs`)
    const viaNode = await exec(process.execPath, [script, ...args], env)
    const viaRust = await exec(binary, [tool, ...args], env)
    return { viaNode, viaRust }
  }
  const same = async (tool: 'browser' | 'sites' | 'knowledge', args: string[], a: Answer = { body: '{"ok":true,"result":{"text":"hi"}}' }) => {
    answer = a
    const { viaNode, viaRust } = await both(tool, args, { ...baseEnv(), ...connected(url) })
    expect(viaRust).toEqual(viaNode)
    return viaRust
  }

  const snapshot = '{"ok":true,"result":{"formatted":"Page\\n[e1] Go","title":"T","elements":[{"ref":"e1"}]}}'

  it.each([
    [['help']],
    [[]],
    [['--help']],
    [['-h', 'click', 'x']],
    [['navigate', 'localhost:3000']],
    [['OPEN', 'a', 'b']],
    [['goto', 'x.com']],
    [['snapshot', '--json']],
    [['click', 'e12']],
    [['click', 'e1234567']],
    [['click', 'Sign', 'in']],
    [['type', 'e5', 'hello', 'world', '--submit']],
    [['fill', 'Email', '']],
    [['press', 'Meta', '+A']],
    [['scroll', 'down']],
    [['scroll', 'down', '400']],
    [['scroll', 'down', '1e3']],
    [['scroll', 'down', '0x10']],
    [['scroll', 'down', '']],
    [['scroll', 'e9', '10']],
    [['back']],
    [['forward']],
    [['reload']],
    [['status']],
    [['page-text']],
    [['read', '0']],
    [['page_text', '40000']],
    [['text', '--json']],
    [['scroll', 'down', '--shot']],
    [['scroll', 'e9', '--shot']],
    [['scroll', 'up', '300', '--shot']],
    [['console', '10']],
    [['console']],
    [['network-errors', '2.5']],
    [['network_errors']],
    [['wait-for', 'Saved', '--timeout', '2000']],
    [['wait_for', '--selector', '#x']],
    [['wait-for', 'a', '--timeout', 'soon']],
    [['click', 'café \u{1F600}']]
  ])('browser %j', async (args) => {
    await same('browser', args)
  })
  it.each([
    [['fly']],
    [['navigate']],
    [['click']],
    [['type']],
    [['type', 'e1']],
    [['press']],
    [['scroll']],
    [['scroll', 'down', 'far']],
    [['page-text', 'soon']],
    [['scroll', 'down', 'Infinity']],
    [['console', 'x']],
    [['wait-for']],
    [['wait-for', '--selector', '']],
    [['wait-for', '--selector']],
    [['wait-for', 'x', '--timeout']]
  ])('browser refuses %j the same way', async (args) => {
    const r = await same('browser', args)
    expect(r.code).toBe(1)
  })
  it('browser snapshot prints the text; --json drops it', async () => {
    expect((await same('browser', ['snapshot'], { body: snapshot })).stdout).toBe('Page\n[e1] Go\n')
    expect((await same('browser', ['snapshot', '--json'], { body: snapshot })).stdout).not.toContain('formatted')
  })
  it('JSON is printed the way JavaScript prints it', async () => {
    const body = '{"ok":true,"result":{"z":1.50,"a":1e21,"n":1e-7,"big":12345678901234567890,"neg":-0.0,"int":1.0,"u":"caf\\u00e9 \\ud83d\\ude00 \\u2028 \\"q\\" \\\\ \\n \\u0001","e":[],"o":{},"nested":[{"x":null,"y":true},[1,[2]]]}}'
    await same('browser', ['status'], { body })
    await same('sites', ['list'], { body })
  })
  it('a chunked answer reads the same', async () => {
    await same('browser', ['status'], { body: '{"ok":true,"result":{"a":1}}', chunked: true })
  })
  it('answers that say no read the same', async () => {
    const answers: Answer[] = [
      { body: '{"ok":false,"error":"Bad ref"}', status: 400 },
      { body: '{"ok":false}', status: 200 },
      { body: '{"ok":true,"result":1}', status: 500 },
      { body: 'not json', status: 502 },
      { body: '', status: 200 },
      { body: '{"ok":"yes"}', status: 200 },
      { body: '{"ok":false,"error":""}', status: 403 }
    ]
    for (const a of answers) {
      await same('browser', ['status'], a)
      await same('sites', ['list'], a)
    }
    for (const a of answers.filter((x) => x.body !== '{"ok":"yes"}')) await same('knowledge', ['list'], a)
  }, 60_000)
  it('a screenshot is written byte for byte', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    answer = { body: JSON.stringify({ ok: true, result: { pngBase64: png, width: 1, height: 2, url: 'http://x/' } }) }
    const file = join('sub', '..', 'deep', 'shot.png')
    const { viaNode, viaRust } = await both('browser', ['screenshot', file], { ...baseEnv(), ...connected(url) })
    expect(viaRust).toEqual(viaNode)
    expect(readFileSync(join(dir, 'deep', 'shot.png')).toString('base64')).toBe(png)
    expect(JSON.parse(viaRust.stdout).path).toBe(join(realpathSync(dir), 'deep', 'shot.png'))
  })
  it('a phone screenshot asks for phone and prints it, the same way', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    answer = { body: JSON.stringify({ ok: true, result: { pngBase64: png, width: 390, height: 844, url: 'http://x/', phone: true } }) }
    const { viaNode, viaRust } = await both('browser', ['screenshot', '--phone', 'phone.png'], { ...baseEnv(), ...connected(url) })
    expect(viaRust).toEqual(viaNode)
    expect(JSON.parse(viaRust.stdout)).toMatchObject({ width: 390, phone: true })
  })
  it('a whole page reads the same, in one part and in several', async () => {
    const page = (o: object) => ({ body: JSON.stringify({ ok: true, result: { title: 'Menu', url: 'http://x/', text: 'Soup\ncafé', from: 0, to: 9, total: 9, next: null, ...o } }) })
    expect((await same('browser', ['page-text'], page({}))).stdout).toBe('Page: Menu\nURL: http://x/\n\nPage text:\nSoup\ncafé\n')
    expect((await same('browser', ['page-text'], page({ to: 4, next: 4 }))).stdout).toContain('More text follows: helm-browser page-text 4\n')
    expect((await same('browser', ['page-text', '4'], page({ from: 4 }))).stdout).toContain('(characters 4-9 of 9)')
    await same('browser', ['page-text'], page({ title: '', text: '' }))
    await same('browser', ['page-text', '--json'], page({ next: 4 }))
  })
  it('a JPEG from the user\u2019s Chrome and a scroll with a picture land in a file, the same way', async () => {
    const jpeg = { imageBase64: 'aGk=', mimeType: 'image/jpeg' }
    const body = (o: object) => JSON.stringify({ ok: true, result: o })
    answer = { body: body({ ...jpeg, width: 3, height: 4, url: 'u' }) }
    const named = await both('browser', ['screenshot', 'chrome.jpg'], { ...baseEnv(), ...connected(url) })
    expect(named.viaRust).toEqual(named.viaNode)
    expect(readFileSync(join(dir, 'chrome.jpg'), 'utf8')).toBe('hi')
    for (const picture of [jpeg, { pngBase64: 'aGk=' }]) {
      answer = { body: body({ y: 800, ...picture, atEnd: false }) }
      const { viaNode, viaRust } = await both('browser', ['scroll', 'down', '--shot'], { ...baseEnv(), ...connected(url) })
      const shot = (r: Run) => {
        const path = JSON.parse(r.stdout).path as string
        expect(readFileSync(path, 'utf8')).toBe('hi')
        rmSync(path)
        return r.stdout.replace(/shot-[\d-]+\./, 'shot.')
      }
      expect(shot(viaRust)).toBe(shot(viaNode))
      expect(viaRust.seen).toEqual(viaNode.seen)
    }
  })
  it('a screenshot with no file goes to the temp folder', async () => {
    answer = { body: JSON.stringify({ ok: true, result: { pngBase64: 'aGk=', width: 1, height: 2, url: 'u' } }) }
    const r = await exec(binary, ['browser', 'screenshot'], { ...baseEnv(), ...connected(url) })
    const path = JSON.parse(r.stdout).path as string
    expect(path).toMatch(/helm-browser[\\/]shot-\d+\.png$/)
    expect(readFileSync(path, 'utf8')).toBe('hi')
    rmSync(path)
  })
  it('half a surrogate pair does not break it: text prints the same, JSON carries U+FFFD', async () => {
    const half = '\\' + 'ud83d'
    const body = `{"ok":true,"result":{"formatted":"cut ${half}","text":"cut ${half}"}}`
    await same('browser', ['snapshot'], { body })
    await same('knowledge', ['list'], { body })
    answer = { body }
    const r = await exec(binary, ['browser', 'status'], { ...baseEnv(), ...connected(url) })
    expect(JSON.parse(r.stdout).text).toBe('cut �')
  })

  it.each([
    [['help']],
    [[]],
    [['start']],
    [['run', 'my', 'site', '--phone']],
    [['stop', '--all']],
    [['stop', 'x']],
    [['status', 'x']],
    [['url']],
    [['logs', 'x', '40']],
    [['log', '40']],
    [['logs', 'a', 'b']],
    [['list']],
    [['LS']],
    [['start', '-h']],
    [['start', '--unknown', 'x']]
  ])('sites %j', async (args) => {
    await same('sites', args)
  })
  it('sites refuses the same way', async () => {
    expect((await same('sites', ['fly'])).code).toBe(1)
  })

  it.each([
    [['help']],
    [[]],
    [['--help']],
    [['search', 'refund', 'policy']],
    [['find', '--base', 'Bakery', 'flour']],
    [['search', '--limit', '3', 'x']],
    [['search', '--limit', 'x', 'y']],
    [['search', '--base', '', 'y']],
    [['read', 'Bakery/files/a.pdf']],
    [['open', '--offset', '100', 'a']],
    [['read', '--offset', '0', 'a']],
    [['list']],
    [['ls']],
    [['add', '--base', 'B', 'a.pdf', 'https://x.y/z', 'WWW.Q.R']],
    [['add', '--base', 'B', '--create', '--title', 'T', '--note', 'hello there']],
    [['add', '--base', 'B', '--title', '', '--note', '']]
  ])('knowledge %j', async (args) => {
    await same('knowledge', args)
  })
  it.each([[['fly']], [['search']], [['search', '   ']], [['read']], [['search', '--base']], [['LIST']], [['add', 'a.pdf']], [['add', '--base']], [['add', '--title', 'x', 'a']]])('knowledge refuses %j the same way', async (args) => {
    expect((await same('knowledge', args)).code).toBe(1)
  })

  it.each(['browser', 'sites', 'knowledge'] as const)('%s outside a chat says so the same way', async (tool) => {
    const args = tool === 'browser' ? ['status'] : ['list']
    const { viaNode, viaRust } = await both(tool, args, baseEnv())
    expect(viaRust).toEqual(viaNode)
    expect(viaRust.code).toBe(1)
  })
  it.each(['browser', 'sites', 'knowledge'] as const)('%s with Tinihero gone says so the same way', async (tool) => {
    const dead = createServer()
    await new Promise<void>((r) => dead.listen(0, '127.0.0.1', r))
    const gone = `http://127.0.0.1:${(dead.address() as { port: number }).port}`
    await new Promise((r) => dead.close(r))
    const { viaNode, viaRust } = await both(tool, tool === 'browser' ? ['status'] : ['list'], { ...baseEnv(), ...connected(gone) })
    expect(viaRust).toEqual(viaNode)
    expect(viaRust.code).toBe(1)
  })

  describe('it can be run by name', () => {
    it('a copy named helm-browser acts as the browser tool', () => {
      const copy = join(dir, process.platform === 'win32' ? 'helm-browser.exe' : 'helm-browser')
      execFileSync(process.platform === 'win32' ? 'cmd.exe' : 'cp', process.platform === 'win32' ? ['/c', 'copy', binary, copy] : [binary, copy], { windowsHide: true, stdio: 'ignore' })
      expect(execFileSync(copy, ['help'], { encoding: 'utf8' })).toContain('helm-browser: drive')
    })
  })

  describe('the shims', () => {
    afterEach(() => {
      answer = { body: '{"ok":true,"result":{"a":1}}' }
    })
    const tools = [
      ['browser', 'HELM_BROWSER_NODE', ['status']],
      ['sites', 'HELM_SITES_NODE', ['list']]
    ] as const
    const knowledge = ['knowledge', 'HELM_KNOWLEDGE_NODE', ['list']] as const
    const bash = process.platform === 'win32' ? findGitBash(process.env) : '/bin/sh'
    const runCmd = (file: string, args: readonly string[], env: Record<string, string>) => exec(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${file}" ${args.join(' ')}"`], env, true)
    const runSh = (file: string, args: readonly string[], env: Record<string, string>) => exec(bash!, [file.replace(/\\/g, '/'), ...args], env)
    const noNode = join(dir, 'no-such-node.exe')

    describe.each([...tools, knowledge])('%s', (tool, nodeVar, args) => {
      answer = { body: '{"ok":true,"result":{"text":"hi"}}' }
      const env = () => ({ ...baseEnv(), ...connected(url) })

      it.runIf(process.platform === 'win32')('.cmd uses the binary when it is there', async () => {
        answer = { body: '{"ok":true,"result":{"text":"hi"}}' }
        const r = await runCmd(bin(tool, `helm-${tool}.cmd`), args, { ...env(), HELM_TOOLS_BIN: binary, [nodeVar]: noNode })
        expect(r.code).toBe(0)
        expect(r.seen).toHaveLength(1)
      })
      it.runIf(process.platform === 'win32')('.cmd falls back to the .mjs when it is not', async () => {
        answer = { body: '{"ok":true,"result":{"text":"hi"}}' }
        const r = await runCmd(bin(tool, `helm-${tool}.cmd`), args, { ...env(), HELM_TOOLS_BIN: join(dir, 'missing.exe'), [nodeVar]: process.execPath })
        expect(r.code).toBe(0)
        expect(r.seen).toHaveLength(1)
        const unset = await runCmd(bin(tool, `helm-${tool}.cmd`), args, { ...env(), [nodeVar]: process.execPath })
        expect(unset.code).toBe(0)
      })
      it.runIf(process.platform === 'win32')('.cmd passes on the exit code', async () => {
        // The browser's launcher gives the binary only commands it knows, so there: one it knows and refuses.
        expect((await runCmd(bin(tool, `helm-${tool}.cmd`), [tool === 'browser' ? 'click' : 'fly'], { ...env(), HELM_TOOLS_BIN: binary, [nodeVar]: noNode })).code).toBe(1)
      })
      it.skipIf(!bash)('the sh shim uses the binary when it is there', async () => {
        answer = { body: '{"ok":true,"result":{"text":"hi"}}' }
        const r = await runSh(bin(tool, `helm-${tool}`), args, { ...env(), HELM_TOOLS_BIN: binary, [nodeVar]: noNode })
        expect(r.code).toBe(0)
        expect(r.seen).toHaveLength(1)
      })
      it.skipIf(!bash || tool !== 'browser')('the sh shim runs what the binary does not know on the .mjs', async () => {
        answer = { body: '{"ok":true,"result":{"y":1}}' }
        const steps = JSON.stringify([{ tool: 'scroll', args: { direction: 'down' } }, { tool: 'reload' }])
        const r = await runSh(bin('browser', 'helm-browser'), ['batch', steps], { ...env(), HELM_TOOLS_BIN: binary, [nodeVar]: process.execPath })
        expect(r.stderr).toBe('')
        expect(r.seen).toHaveLength(2)
      })
      it.skipIf(!bash)('the sh shim falls back to the .mjs when it is not', async () => {
        answer = { body: '{"ok":true,"result":{"text":"hi"}}' }
        const r = await runSh(bin(tool, `helm-${tool}`), args, { ...env(), HELM_TOOLS_BIN: join(dir, 'missing'), [nodeVar]: process.execPath })
        expect(r.code).toBe(0)
        expect(r.seen).toHaveLength(1)
      })
    })
  })
})
