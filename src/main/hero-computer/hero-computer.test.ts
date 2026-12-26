/** The Heroes' own computer end to end, on a fake SSH server and a fake DigitalOcean (testing.ts). */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { connect as dial } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { HeroComputerState } from '@shared/hero-computer'
import { readArchive, writeArchive } from '../../../scripts/dots-vm/archive.mjs'
import { installProgress, judge, lastWords, prepareScript, readLook, runnerEnv } from './scripts'
import { HeroComputer, type HeroComputerDeps } from './service'
import { allowedPage, cleanCode, readSignIn } from './signin'
import { CHANGED, commandLine, fingerprintOf, makeKey, parseTarget, ssh2 } from './ssh'
import { fakeBox, fakeOcean, type FakeBox } from './testing'

const stops: (() => unknown)[] = []
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s()
})
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'hero-computer-'))
  stops.push(() => rmSync(d, { recursive: true, force: true, maxRetries: 5 }))
  return d
}
const until = async (ok: () => boolean, what: () => unknown = () => ''): Promise<void> => {
  const t0 = Date.now()
  while (!ok()) {
    if (Date.now() - t0 > 6_000) throw new Error(`timed out: ${JSON.stringify(what())}`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

const SETUP = `#!/bin/bash
echo run >> "$HOME/runs"
echo; echo "== System packages"; echo ok; sleep 0.15
echo "== Chromium"; sleep 0.15
[ -f "$HOME/fail" ] && { echo "E: no space left on device"; exit 1; }
echo "== Done. What is signed in:"
`

function archive(dir: string, version = '1'): string {
  const app = join(dir, `app-${version}`)
  mkdirSync(join(app, 'sub'), { recursive: true })
  writeFileSync(join(app, 'setup.sh'), SETUP.replace(/\n/g, '\r\n'))
  writeFileSync(join(app, 'VERSION'), version)
  // Big enough to be cut in the middle, and it does not pack well.
  writeFileSync(join(app, 'sub', 'big.bin'), randomBytes(600_000))
  const file = join(dir, `heroes-${version}.tgz`)
  writeArchive(app, file)
  return file
}

function make(dir: string, box: FakeBox | null, over: Partial<HeroComputerDeps> = {}) {
  const pushed: HeroComputerState[] = []
  const logs: string[] = []
  const opened: string[] = []
  const paired: string[] = []
  const vault = join(dir, 'vault.json')
  const hero = new HeroComputer({
    file: join(dir, 'hero-computer.json'),
    storage: async () => ({ available: () => true, read: () => (existsSync(vault) ? JSON.parse(readFileSync(vault, 'utf8')) : {}), write: (d: object) => writeFileSync(vault, JSON.stringify(d)) }),
    archive: () => join(dir, 'heroes-1.tgz'),
    owner: () => 'Alex "$(id)" O’Neil',
    openUrl: (u) => { opened.push(u) },
    push: (s) => pushed.push(s),
    log: (l) => logs.push(l),
    clientId: '',
    subscriptions: async () => [{ id: 'claude', label: 'Claude' }, { id: 'chatgpt', label: 'ChatGPT' }],
    keys: () => [{ id: 'deepseek', label: 'DeepSeek', tail: '4f2a' }, { id: 'openai', label: 'OpenAI', tail: '91bc' }],
    keyValue: (id) => (id === 'deepseek' ? 'sk-deepseek-secret-4f2a' : 'sk-openai-secret-91bc'),
    remote: { pairThrough: async (a, c) => { paired.push(`${a} ${c}`) }, pairedThrough: (a) => paired.some((p) => p.startsWith(`${a} `)) },
    waits: { poll: 20, retry: 20, offline: 3_000, lookup: 150 },
    ...(box ? { sshPort: box.port } : {}),
    ...over
  })
  stops.push(() => hero.stop())
  return { hero, pushed, logs, opened, paired, vault, saved: () => readFileSync(join(dir, 'hero-computer.json'), 'utf8') }
}

const reach = (t: ReturnType<typeof make>, phase: HeroComputerState['phase']) => until(() => t.hero.state().phase === phase, () => t.hero.state())

// The fake server runs the real scripts with bash, like the Linux computer they are for.
const noBash = process.platform === 'win32'

describe.skipIf(noBash)('I already have one', () => {
  it('signs in with a password once, installs, pairs, and signs in to subscriptions there', async () => {
    const dir = tmp()
    const home = tmp()
    archive(dir)
    const box = await fakeBox(home)
    stops.push(() => box.close())
    box.look = 'os=debian\nversion=12\narch=aarch64\nmemory=4000000\ndisk=60000000\nuid=1000\nsystemd=yes\nsudo=yes\nheroes=\nend=yes\n'
    const t = make(dir, box)
    expect(t.hero.state()).toEqual({ phase: 'start', canRent: false })

    let s = await t.hero.act({ do: 'own-find', address: `127.0.0.1:${box.port}`, user: 'alex' })
    expect(s.phase).toBe('own')
    expect(s.own?.fingerprint).toBe(fingerprintOf(box.hostKey))
    expect(s.own?.publicKey).toMatch(/^ssh-ed25519 \S+ tinihero$/)
    expect(box.logins).toBe(0)

    s = await t.hero.act({ do: 'own-connect', password: 'wrong one' })
    expect(s).toMatchObject({ phase: 'own', problem: 'The computer did not accept that user name and password.' })

    await t.hero.act({ do: 'own-connect', password: box.password })
    await reach(t, 'subscriptions')
    expect(t.paired).toEqual(['127.0.0.1 123456'])
    // sudo got the password on its input, never in a command.
    expect(box.stdin.prepare).toBe(`${box.password}\n`)
    expect(box.commands.find((c) => c.script.includes('useradd'))!.line).toMatch(/^sudo -k -S -p '' bash -c "\$\(printf %s [A-Za-z0-9+/=]+ \| base64 -d\)"$/)
    // Everything after that is our own account.
    expect(new Set(box.commands.slice(2).map((c) => c.user))).toEqual(new Set(['heroes']))
    // The real scripts ran: unpacked whole, line endings made right, private file modes.
    expect(readFileSync(join(home, 'helm-dots/app/sub/big.bin')).length).toBe(600_000)
    expect(readFileSync(join(home, 'helm-dots/app/setup.sh'), 'utf8')).toBe(SETUP)
    expect(readFileSync(join(home, 'helm-dots/runner.env'), 'utf8')).toBe('HELM_DOTS_HOST=127.0.0.1\nHELM_DOTS_NAME="Heroes computer"\nHELM_DOTS_OWNER="Alex id ONeil"\n')
    expect(statSync(join(home, 'helm-dots/runner.env')).mode & 0o777).toBe(0o600)
    expect(readFileSync(join(home, 'runs'), 'utf8')).toBe('run\n')
    // Progress only ever went forward.
    const percents = t.pushed.flatMap((p) => (p.phase === 'working' && p.percent !== undefined ? [p.percent] : []))
    expect(percents).toEqual([...percents].sort((a, b) => a - b))

    await t.hero.act({ do: 'subscription', id: 'claude' })
    const sub = (id: string) => t.hero.state().subscriptions?.find((x) => x.id === id)
    await until(() => sub('claude')?.state === 'waiting', () => sub('claude'))
    expect(t.opened).toEqual(['https://claude.ai/oauth/authorize?code=true&client_id=x'])
    await t.hero.act({ do: 'subscription-code', id: 'claude', code: 'bad code; rm -rf /\n' })
    expect(sub('claude')?.problem).toContain('does not look like')
    await t.hero.act({ do: 'subscription-code', id: 'claude', code: 'abc123#state-9' })
    await until(() => sub('claude')?.state === 'on', () => sub('claude'))
    expect(box.stdin['sign-in claude']).toBe('abc123#state-9\r')
    await t.hero.act({ do: 'subscription', id: 'chatgpt' })
    await until(() => sub('chatgpt')?.state === 'on', () => sub('chatgpt'))
    expect(t.pushed.some((p) => p.subscriptions?.some((x) => x.code === 'QXJ4-7P2MD'))).toBe(true)

    // Only the ticked key went over, on stdin.
    await t.hero.act({ do: 'key', id: 'deepseek' })
    expect(box.stdin['key deepseek']).toBe('sk-deepseek-secret-4f2a')
    expect(t.hero.state().keys).toMatchObject([{ id: 'deepseek', saved: true }, { id: 'openai', saved: false }])

    await t.hero.act({ do: 'finish' })
    expect(t.hero.state()).toEqual({ phase: 'done', canRent: false, how: 'own' })
    // No secret in the window, the logs, the file or any command line.
    const everywhere = JSON.stringify([t.pushed, t.logs, t.saved(), box.commands])
    for (const secret of [box.password, 'wrong one', 'sk-deepseek-secret', 'sk-openai-secret', 'PRIVATE KEY']) expect(everywhere).not.toContain(secret)
    expect(readFileSync(t.vault, 'utf8')).not.toContain(box.password)
    expect(statSync(join(dir, 'hero-computer.json')).mode & 0o777).toBe(0o600)
  }, 30_000)

  it('carries on after dropped lines: the copy from where it was, the installer without a second run', async () => {
    const dir = tmp()
    const home = tmp()
    archive(dir)
    const box = await fakeBox(home)
    stops.push(() => box.close())
    box.dropCopyAt = 200_000
    const t = make(dir, box)
    const { own } = await t.hero.act({ do: 'own-find', address: `127.0.0.1:${box.port}`, user: 'root' })
    // With the app's own key pasted there instead of a password.
    box.keys.set('root', [own!.publicKey])
    await t.hero.act({ do: 'own-connect' })
    await until(() => t.hero.state().line === 'Installing the basics', () => t.hero.state())
    box.drop()
    await reach(t, 'subscriptions')
    expect(t.pushed.some((p) => p.line === 'Waiting for the connection')).toBe(true)
    const from = box.commands.flatMap((c) => /truncate -s (\d+)/.exec(c.script)?.[1] ?? [])
    expect(from[0]).toBe('0')
    expect(Number(from[1])).toBeGreaterThan(100_000)
    expect(readFileSync(join(home, 'runs'), 'utf8')).toBe('run\n')
  }, 30_000)

  it('goes on by itself after the app was closed in the middle', async () => {
    const dir = tmp()
    const home = tmp()
    archive(dir)
    const box = await fakeBox(home)
    stops.push(() => box.close())
    const first = make(dir, box)
    await first.hero.act({ do: 'own-find', address: `127.0.0.1:${box.port}`, user: 'root' })
    await first.hero.act({ do: 'own-connect', password: box.password })
    await until(() => first.hero.state().step === 'install', () => [first.hero.state(), first.pushed.map((p) => p.step)])
    first.hero.stop()
    const second = make(dir, box)
    expect(second.hero.state().phase).toBe('working')
    await second.hero.resume()
    await reach(second, 'subscriptions')
    expect(readFileSync(join(home, 'runs'), 'utf8')).toBe('run\n')
  }, 30_000)

  it('pairs again with a reinstalled computer at the same address', async () => {
    const dir = tmp()
    archive(dir)
    const box = await fakeBox(tmp())
    const t = make(dir, box)
    const setUp = async (password: string) => {
      await t.hero.act({ do: 'own-find', address: `127.0.0.1:${box.port}`, user: 'root' })
      await t.hero.act({ do: 'own-connect', password })
      await reach(t, 'subscriptions')
      await t.hero.act({ do: 'finish' })
      await t.hero.act({ do: 'start-over' })
    }
    await setUp(box.password)
    await setUp(box.password)
    expect(t.paired).toHaveLength(1)
    await box.close()
    const again = await fakeBox(tmp(), { port: box.port })
    stops.push(() => again.close())
    await setUp(again.password)
    expect(t.paired).toHaveLength(2)
  }, 30_000)

  it('says what the installer said, and Continue runs it again', async () => {
    const dir = tmp()
    const home = tmp()
    archive(dir)
    writeFileSync(join(home, 'fail'), '')
    const box = await fakeBox(home)
    stops.push(() => box.close())
    const t = make(dir, box)
    await t.hero.act({ do: 'own-find', address: `127.0.0.1:${box.port}`, user: 'root' })
    await t.hero.act({ do: 'own-connect', password: box.password })
    await reach(t, 'problem')
    expect(t.hero.state()).toMatchObject({ step: 'install', problem: 'Installing stopped at “Installing the browser”. The computer said: E: no space left on device' })
    rmSync(join(home, 'fail'))
    await t.hero.act({ do: 'continue' })
    await reach(t, 'subscriptions')
  }, 30_000)

  it('turns down a computer that does not fit and goes back to the sign-in', async () => {
    const dir = tmp()
    archive(dir)
    const box = await fakeBox(tmp())
    stops.push(() => box.close())
    box.look = box.look.replace('memory=4000000', 'memory=900000')
    const t = make(dir, box)
    await t.hero.act({ do: 'own-find', address: `127.0.0.1:${box.port}`, user: 'root' })
    await t.hero.act({ do: 'own-connect', password: box.password })
    await until(() => !!t.hero.state().problem)
    expect(t.hero.state()).toMatchObject({ phase: 'own', problem: 'This computer has 0.9 GB of memory. Heroes need at least 2 GB, 4 GB is better.' })
    expect(box.commands).toHaveLength(1)
  })

  it('stops at a changed fingerprint before it says anything, in the setup and in the tunnel', async () => {
    const dir = tmp()
    const home = tmp()
    archive(dir)
    const box = await fakeBox(home)
    const t = make(dir, box)
    await t.hero.act({ do: 'own-find', address: `127.0.0.1:${box.port}`, user: 'root' })
    await t.hero.act({ do: 'own-connect', password: box.password })
    await reach(t, 'subscriptions')

    // The tunnel carries bytes to the program's port on the server itself.
    const echo = createServer((c) => c.pipe(c))
    await new Promise<void>((ok) => echo.listen(0, '127.0.0.1', ok))
    stops.push(() => new Promise((ok) => echo.close(ok)))
    box.program = (echo.address() as AddressInfo).port
    const say = (port: number): Promise<string> => new Promise((ok) => {
      const c = dial(port, '127.0.0.1', () => c.write('hello'))
      let got = ''
      c.on('data', (d) => { got += d.toString(); c.end() })
      c.on('error', () => undefined)
      c.on('close', () => ok(got))
    })
    const port = await t.hero.tunnel.local()
    expect(await say(port)).toBe('hello')
    expect(box.forwards).toEqual([{ ip: '127.0.0.1', port: 47861 }])

    // Someone else answers at that address now.
    const { port: at } = box
    await box.close()
    const other = await fakeBox(tmp(), { port: at })
    stops.push(() => other.close())
    expect(await say(port)).toBe('')
    expect(t.hero.tunnel.why).toBe(CHANGED)
    expect(await say(port)).toBe('')
    expect(other.logins).toBe(0)

    const again = make(tmp(), other)
    await again.hero.act({ do: 'own-find', address: `127.0.0.1:${at}`, user: 'root' })
    await other.close()
    const third = await fakeBox(tmp(), { port: at })
    stops.push(() => third.close())
    const s = await again.hero.act({ do: 'own-connect', password: third.password })
    expect(s.problem).toBe(CHANGED)
    expect(third.logins).toBe(0)
  }, 30_000)
})

describe.skipIf(noBash)('Get one for me', () => {
  const rent = async (over: Partial<HeroComputerDeps> = {}) => {
    const dir = tmp()
    const home = tmp()
    archive(dir)
    const box = await fakeBox(home)
    const ocean = await fakeOcean()
    stops.push(() => box.close(), () => ocean.close())
    const pages: string[] = []
    const deps: Partial<HeroComputerDeps> = {
      clientId: 'fake-client', digitalocean: { api: ocean.url, oauth: ocean.url },
      // The person's browser: DigitalOcean's page sends it back to the app.
      openUrl: (u) => { pages.push(u); void fetch(u).then((r) => r.text()).then((x) => pages.push(x)) }, ...over
    }
    const t = make(dir, box, deps)
    // A rented computer knows the key it was ordered with.
    const sync = setInterval(() => { if (ocean.droplets.length) box.keys.set('root', ocean.sshKeys.map((k) => k.public_key)) }, 5)
    stops.push(() => clearInterval(sync))
    return { ...t, t, box, ocean, pages, dir, home, deps }
  }
  const buy = { do: 'rent-buy', size: 's-2vcpu-4gb', place: 'fra1', monthly: 24 }

  it('signs in with PKCE, shows live prices, rents exactly one, and drops the access at the end', async () => {
    const r = await rent()
    let s = await r.hero.act({ do: 'rent-signin' })
    expect(s.phase).toBe('offer')
    const asked = r.ocean.authorize[0]!
    expect(asked.get('code_challenge_method')).toBe('S256')
    expect(asked.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(asked.get('scope')).not.toMatch(/account|database|\*/)
    expect(s.offer).toMatchObject({ size: 's-2vcpu-4gb', sizes: [{ id: 's-1vcpu-2gb', monthly: 12 }, { id: 's-2vcpu-4gb', monthly: 24, places: ['fra1', 'nyc3'] }], places: [{ id: 'fra1' }, { id: 'nyc3' }] })
    expect(r.ocean.droplets).toHaveLength(0)

    // The price went up between looking and pressing: nothing is ordered.
    r.ocean.price = 28
    s = await r.hero.act(buy)
    expect(s).toMatchObject({ phase: 'offer', problem: expect.stringContaining('changed the price') as string })
    expect(s.offer?.sizes[1]?.monthly).toBe(28)
    expect(r.ocean.droplets).toHaveLength(0)

    // Its access ran out meanwhile: refreshed once, with the rotated token.
    r.ocean.valid.clear()
    await r.hero.act({ ...buy, monthly: 28 })
    void r.hero.act({ ...buy, monthly: 28 })
    await reach(r.t, 'subscriptions')
    expect(r.ocean.droplets).toHaveLength(1)
    expect(r.ocean.droplets[0]!.body).toMatchObject({ size: 's-2vcpu-4gb', region: 'fra1', image: 'ubuntu-24-04-x64', ssh_keys: [7] })
    expect(r.hero.state().machine).toMatchObject({ address: '127.0.0.1', monthly: 28 })
    await r.hero.act({ do: 'start-over' })
    expect(r.hero.state().phase).toBe('subscriptions')
    await r.hero.act({ do: 'finish' })
    expect(r.ocean.revoked).toHaveLength(1)
    expect(readFileSync(r.vault, 'utf8')).not.toMatch(/access-|refresh-/)
    expect(JSON.stringify([r.pushed, r.logs, r.saved()])).not.toMatch(/access-\d|refresh-\d|the-code/)
    expect(r.hero.state().machine).toMatchObject({ monthly: 28 })
  }, 30_000)

  it('never makes a second one when the answer got lost', async () => {
    const r = await rent()
    await r.hero.act({ do: 'rent-signin' })
    r.ocean.loseAnswer = true
    await r.hero.act(buy)
    await reach(r.t, 'subscriptions')
    expect(r.ocean.droplets).toHaveLength(1)
    expect(r.ocean.requests.filter((x) => x === 'POST /v2/droplets')).toHaveLength(1)
  }, 30_000)

  it('never makes a second one after a crash right behind the order', async () => {
    const r = await rent()
    await r.hero.act({ do: 'rent-signin' })
    await r.hero.act(buy)
    await until(() => r.ocean.droplets.length === 1)
    r.hero.stop()
    // As the disk looked before the answer was written down.
    const file = join(r.dir, 'hero-computer.json')
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    delete saved.droplet
    writeFileSync(file, JSON.stringify({ ...saved, phase: 'working' }))
    const again = make(r.dir, r.box, r.deps)
    expect(again.hero.state().machine).toMatchObject({ unsure: true })
    await again.hero.resume()
    await reach(again, 'subscriptions')
    expect(r.ocean.droplets).toHaveLength(1)
    expect(r.ocean.requests.filter((x) => x === 'POST /v2/droplets')).toHaveLength(1)
  }, 30_000)

  it('says when a computer exists, and deletes it', async () => {
    const r = await rent()
    writeFileSync(join(r.home, 'fail'), '')
    await r.hero.act({ do: 'rent-signin' })
    await r.hero.act(buy)
    await reach(r.t, 'problem')
    expect(r.hero.state().machine).toMatchObject({ name: expect.stringMatching(/^tinihero-heroes-[0-9a-f]{10}$/) as string, monthly: 24 })
    await r.hero.act({ do: 'start-over' })
    expect(r.hero.state().phase).toBe('problem')
    await r.hero.act({ do: 'delete-machine' })
    expect(r.hero.state()).toEqual({ phase: 'start', canRent: true })
    expect(r.ocean.droplets).toHaveLength(0)
  }, 30_000)

  it('passes on a clear no, with nothing made', async () => {
    const r = await rent()
    await r.hero.act({ do: 'rent-signin' })
    r.ocean.refuse = 'You must add a payment method first.'
    await r.hero.act(buy)
    await reach(r.t, 'problem')
    expect(r.hero.state()).toMatchObject({ problem: 'DigitalOcean said no: You must add a payment method first.' })
    expect(r.hero.state().machine).toBeUndefined()
    await r.hero.act({ do: 'start-over' })
    expect(r.hero.state().phase).toBe('start')
  }, 30_000)

  it('ignores a sign-in answer that is not its own, and can be cancelled', async () => {
    const r = await rent({ openUrl: () => undefined })
    const going = r.hero.act({ do: 'rent-signin' })
    await until(() => !!r.hero.state().signInUrl)
    const u = new URL(r.hero.state().signInUrl!)
    const res = await fetch(`${u.searchParams.get('redirect_uri')}?code=stolen&state=guess`)
    expect(res.status).toBe(400)
    expect(r.hero.state().phase).toBe('signin')
    await r.hero.act({ do: 'start-over' })
    await going
    expect(r.hero.state()).toEqual({ phase: 'start', canRent: true })
  })
})

describe('the small parts', () => {
  it('takes only real addresses and user names', () => {
    expect(parseTarget(' ssh://me@box.example.com:2222/ ', '')).toEqual({ host: 'box.example.com', port: 2222, user: 'me' })
    expect(parseTarget('2001:db8::1', 'root')).toEqual({ host: '2001:db8::1', port: 22, user: 'root' })
    expect(parseTarget('[2001:db8::1]:23', 'root')).toMatchObject({ port: 23 })
    for (const bad of ['-oProxyCommand=id', 'a b', '$(id)', 'x;id', 'http://x/y', '', 'a..b', '1.2.3.4:0']) expect(() => parseTarget(bad, 'root'), bad).toThrow()
    for (const bad of ['', '-l', 'a b', '$(id)', "x'y", 'root;id']) expect(() => parseTarget('1.2.3.4', bad), bad).toThrow()
  })

  it('never hands out a key the library itself cannot read', async () => {
    const { utils } = await ssh2()
    const real = utils.generateKeyPairSync
    let asked = 0
    utils.generateKeyPairSync = ((...a: Parameters<typeof real>) => {
      const k = real(...a)
      return ++asked === 1 ? { ...k, private: k.private.replace(/\n.{8}/, '\nAAAAAAAA') } : k
    }) as typeof real
    try {
      expect(utils.parseKey((await makeKey()).private)).not.toBeInstanceOf(Error)
      expect(asked).toBeGreaterThan(1)
    } finally {
      utils.generateKeyPairSync = real
    }
  })

  it('lets no script and no key break out of its command', () => {
    expect(commandLine('echo "; rm -rf / $(id) `id` \'')).toMatch(/^bash -c "\$\(printf %s [A-Za-z0-9+/=]+ \| base64 -d\)"$/)
    expect(() => prepareScript("ssh-ed25519 AAAA' ; id")).toThrow()
    expect(runnerEnv('a"\nHELM_DOTS_HOST=0.0.0.0\\')).toBe('HELM_DOTS_HOST=127.0.0.1\nHELM_DOTS_NAME="Heroes computer"\nHELM_DOTS_OWNER="aHELMDOTSHOST0.0.0.0"\n')
  })

  it('opens only the maker’s own pages', () => {
    expect(allowedPage('claude', 'https://claude.ai/oauth')).toBe(true)
    for (const bad of ['http://claude.ai/', 'https://claude.ai.evil.example/', 'https://evil.example/claude.ai', 'https://claude.ai@evil.example/', 'https://notclaude.ai/', 'https://claude.ai:8443/', 'file:///etc/passwd']) expect(allowedPage('claude', bad), bad).toBe(false)
    expect(readSignIn('kimi', 'Visit https://www.kimi.com/device?code=1\nenter code: ABCD-1234 \n')).toEqual({ url: 'https://www.kimi.com/device?code=1', code: 'ABCD-1234' })
    expect(cleanCode('abc\x03def')).toBeNull()
  })

  it('judges a computer in plain words', () => {
    const look = (p: object) => ({ ...readLook('os=ubuntu\nversion=24.04\narch=x86_64\nmemory=4000000\ndisk=60000000\nuid=0\nsystemd=yes\nend=yes\n')!, ...p })
    expect(judge(look({}), false)).toBeNull()
    expect(judge(null, false)).toContain('could not read')
    expect(judge(look({ os: 'fedora' }), false)).toContain('runs fedora')
    expect(judge(look({ version: '20.04' }), false)).toContain('old Ubuntu')
    expect(judge(look({ arch: 'i686' }), false)).toContain('64 bit')
    expect(judge(look({ diskGb: 4 }), false)).toContain('4 GB of free disk')
    expect(judge(look({ systemd: false }), false)).toContain('container')
    expect(judge(look({ root: false, sudo: false }), false)).toContain('may not install')
    expect(judge(look({ root: false, sudo: true, free: false }), false)).toContain('needs a password')
    expect(judge(look({ heroes: '/home/you/helm-dots/app/helm-dots' }), false)).toContain('already live')
    expect(judge(look({ heroes: '/home/heroes/helm-dots/app/helm-dots', diskGb: 3 }), false)).toBeNull()
  })

  it('reads the installer’s own headings and its last words', () => {
    expect(installProgress('x\n== Node (LTS)\nnode v24\n== Chromium\n')).toEqual({ line: 'Installing the browser', part: 0.7 })
    const real = readFileSync(join(__dirname, '../../../scripts/dots-vm/setup.sh'), 'utf8')
    const parts = [...real.matchAll(/^say "(.+)"$/gm)].map((m) => installProgress(`== ${m[1]}\n`))
    expect(parts).toHaveLength(9)
    expect(parts.every((p) => p.part > 0)).toBe(true)
    expect(lastWords('== Chromium\n\x1b[31mE: broken\x1b[0m\n\n')).toBe('E: broken')
  })

  it('packs the program with its own modes and line endings', () => {
    const dir = tmp()
    const files = readArchive(archive(dir))
    expect(files.map((f) => [f.name, f.mode])).toEqual([['VERSION', 0o644], ['setup.sh', 0o755], ['sub/big.bin', 0o644]])
    expect(files[1]!.data.toString()).toBe(SETUP)
  })
})
