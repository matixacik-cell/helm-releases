/**
 * The dot runner: Helm's dots without a window, as one Node program (data/helm-dots-ui/engine-plan.md:
 * "the same runner as a plain Node service"). Built by `npm run build:runner` into
 * out/runner/dots-runner.mjs; scripts/dots-vm/ installs it on the dots computer as a systemd
 * user service.
 *
 *   node dots-runner.mjs [serve]   run (the service)
 *   node dots-runner.mjs pair      a 6-digit code to pair Helm on the Mac or the iPhone (10 minutes)
 *   node dots-runner.mjs status    what runs, which devices are paired
 *   node dots-runner.mjs install-clis   Helm's own copies of Codex and Antigravity (agy), like Settings > Subscriptions does
 *   node dots-runner.mjs sign-in|key|signed-in   the person's own accounts here, asked for by the app (sign-in.ts)
 *   node dots-runner.mjs clis       where each AI program is and whether it is signed in (JSON)
 *
 * Where things live (HELM_DOTS_DATA, default ~/helm-dots):
 *   state/      dots.json, automations, chats.sqlite, link.json (paired devices: token hashes only), settings.json
 *   Dots/<name> each dot's folder (instructions.md = its job, notes/ = its memory)
 *   app/        this program and the tool scripts it hands the AIs (HELM_DOTS_APP)
 *   chromium    the browser each dot's own computer runs (HELM_DOTS_CHROMIUM overrides it)
 *
 * Each dot has its own computer (computer/): on Linux its own user and virtual screen (Xvfb) with its
 * own Chromium; HELM_DOTS_COMPUTERS=0 turns them off, HELM_DOTS_USERS=0 keeps one user for all.
 *
 * It listens only on this computer's Tailscale address, or on HELM_DOTS_HOST: 127.0.0.1 when the app set this
 * computer up itself and comes in through SSH (runner.env, docs/HANDOFF-hero-computer.md),
 * port 47861 (HELM_DOTS_PORT). Everything is started by the user's Mac or phone.
 * HELM_FAKE_ENGINE=1: the fake brain (tests; no AI usage).
 */
import { request } from 'node:http'
import { hostname, homedir, userInfo } from 'node:os'
import { appendFileSync, existsSync, mkdirSync, realpathSync, renameSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { DotsPairRequest } from '@shared/dots-pairing'
import { applyBrainSetup } from '@shared/models'
import { billsKey } from '@shared/providers'
import { currentAppName, renderStarterNote } from '@shared/starter-note'
import { PHONE_DEFAULT_PORT } from '@shared/phone-link'
import type { EngineEvent } from '@shared/engine'
import type { ConnectorSelection } from '@shared/connectors'
import { ChatManager } from '../main/chat-manager'
import { createEngineRegistry } from '../main/engines'
import { Brains } from '../main/brains'
import { SubscriptionService } from '../main/subscriptions/service'
import { loadSettings } from '../main/settings-store'
import { readInstructions, instructionsPath } from '../main/helm-home'
import { timingsFromEnv } from '../main/turn-watch'
import { beginTurn, endTurn, peekTurn, type TurnCheckpoint } from '../main/checkpoints'
import { ShellGuardServer } from '../main/shell-guard/server'
import { AutomationService } from '../main/automations/service'
import { AutomationStore } from '../main/automations/store'
import { automationBinDir } from '../main/automations/tool'
import { planBinDir } from '../main/plan'
import { createDots } from '../main/dots'
import { ConnectorService, programsOn } from '../main/connectors/service'
import { HelmConnectorStore } from '../main/connectors/store'
import { HeadersEndpoint, headersHelperCommand } from '../main/connectors/headers'
import { buildChildEnv } from '../main/engines/claude/launch'
import { tailscaleAddress } from '../main/phone/tailscale'
import { HeadlessHelm } from './headless'
import { RunnerDots } from './dots'
import { RunnerLink } from './link'
import { signIn, signedIn, storeKey } from './sign-in'
import { setAdopter } from './import'
import { GuardAsks } from '../main/dots/asks'
import { ControlServer } from '../main/browser/control-server'
import { browserBinDir } from '../main/browser/engine-glue'
import { parseCommand } from '../main/browser/commands'
import { DotTools } from '../main/dots/tools'
import { LocalDotComputers } from './computer/local-dots'
import { DotComputers, computerAbilities } from './computer/computers'
import { DOT_NAME } from '@shared/edition'

const env = process.env
const DATA = resolve(env.HELM_DOTS_DATA || join(homedir(), 'helm-dots'))
const STATE = join(DATA, 'state')
const ADMIN = join(STATE, 'admin.sock')
// The tool scripts (src/main/**/bin) sit next to this program: app/src/main/... (scripts/dots-vm/pack.mjs).
const APP = resolve(env.HELM_DOTS_APP || dirname(fileURLToPath(import.meta.url)))
const fake = env.HELM_FAKE_ENGINE === '1'
const NODE = process.execPath

function log(line: string): void {
  const text = `${new Date().toISOString()} ${line}`
  console.log(text)
  try {
    const file = join(STATE, 'runner.log')
    if (existsSync(file) && statSync(file).size > 2_000_000) renameSync(file, `${file}.1`)
    appendFileSync(file, `${text}\n`)
  } catch {
    // a log line is never worth an error
  }
}

/* ------------------------------------------------------------------ the small commands */

function admin(path: string, method = 'GET'): Promise<unknown> {
  return new Promise((ok, fail) => {
    const req = request({ socketPath: ADMIN, path, method }, (res) => {
      let body = ''
      res.on('data', (c: Buffer) => (body += c.toString()))
      res.on('end', () => {
        try {
          ok(JSON.parse(body))
        } catch (e) {
          fail(e)
        }
      })
    })
    req.on('error', () => fail(new Error(`The ${DOT_NAME.dot} runner is not running (systemctl --user status helm-dots).`)))
    req.end()
  })
}

/** Helm's own copies of the subscription programs, in state/clis (the same code as Settings > Subscriptions). */
async function installClis(): Promise<void> {
  const subs = new SubscriptionService({ userData: STATE, nodeRunner: NODE, appVersion: 'dots-runner', progress: () => undefined })
  for (const id of ['chatgpt', 'gemini'] as const) {
    try {
      const path = await subs.install(id, (p) => process.stdout.write(`\r${p.text.padEnd(60)}`))
      console.log(`\n${id}: ${path}`)
    } catch (e) {
      console.log(`\n${id}: not installed (${e instanceof Error ? e.message : String(e)})`)
      process.exitCode = 1
    }
  }
}

function accounts(): { brains: Brains; subs: SubscriptionService } {
  process.env.HELM_HOME = DATA
  const settings = loadSettings(join(STATE, 'settings.json'))
  const subs = new SubscriptionService({ userData: STATE, nodeRunner: NODE, appVersion: 'dots-runner', progress: () => undefined })
  return { subs, brains: new Brains({ envFiles: () => [join(STATE, '.env')], writeFile: join(STATE, '.env'), settings: () => settings, appPath: APP, nodePath: NODE, subscriptions: subs }) }
}

/** Where each AI program is and whether it is signed in (no model call). */
async function clis(): Promise<void> {
  const { brains, subs } = accounts()
  const setup = await brains.setup(true)
  console.log(
    JSON.stringify(
      {
        claude: setup.claude,
        pi: brains.pi()?.path ?? null,
        codex: subs.codex()?.launcher.path ?? null,
        agy: subs.acpLaunch('gemini')?.program.launcher.path ?? null,
        subscriptions: setup.subscriptions ?? null
      },
      null,
      2
    )
  )
}

async function command(cmd: string): Promise<void> {
  try {
    if (cmd === 'install-clis') return await installClis()
    if (cmd === 'clis') return await clis()
    if (cmd === 'signed-in') return console.log(JSON.stringify(await signedIn(accounts().brains)))
    if (cmd === 'sign-in' || cmd === 'key') {
      const id = process.argv[3] ?? ''
      if (cmd === 'key') await storeKey(id, STATE)
      else {
        const { brains, subs } = accounts()
        process.exitCode = await signIn(id, brains, subs, NODE)
      }
      // The running program looks again now, not in ten minutes. Not running = it reads this at its next start.
      await admin('/refresh', 'POST').catch(() => undefined)
      return
    }
    if (cmd === 'requests') {
      const requests = await admin('/requests') as DotsPairRequest[]
      if (!requests.length) console.log('No pairing requests waiting.')
      for (const r of requests) console.log(`${r.id}  ${r.name}  ${r.address}  expires ${new Date(r.expiresAt).toISOString()}`)
      return
    }
    if (cmd === 'approve') {
      const id = process.argv[3] ?? ''
      if (!/^[a-f0-9]{10}$/.test(id)) throw new Error('Usage: helm-dots approve <request>. Use helm-dots requests to see IDs.')
      const answer = await admin(`/approve/${id}`, 'POST') as { ok?: boolean; why?: string }
      if (!answer.ok) throw new Error(answer.why ?? 'Could not approve this request.')
      console.log(`Approved pairing request ${id}.`)
      return
    }
    if (cmd === 'pair') {
      const r = (await admin('/pair', 'POST')) as { code: string; expiresAt: number; host: string | null; port: number | null; name: string }
      console.log(`Pairing code: ${r.code} (works once, for 10 minutes)`)
      console.log(`Address: ${r.host ?? '(no Tailscale address yet)'}  Port: ${r.port ?? '-'}  Name: ${r.name}`)
    } else {
      console.log(JSON.stringify({ status: await admin('/status'), devices: await admin('/devices') }, null, 2))
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    process.exit(1)
  }
}

/* ------------------------------------------------------------------ the service */

function desktopSize(config: string | undefined): { size?: { width: number; height: number } } {
  const match = /^(\d{3,4})x(\d{3,4})$/.exec(config ?? '')
  if (!match) return {}
  const width = Number(match[1]), height = Number(match[2])
  return width >= 800 && width <= 2560 && height >= 600 && height <= 1600 ? { size: { width, height } } : {}
}

async function serve(): Promise<void> {
  mkdirSync(STATE, { recursive: true, mode: 0o700 })
  // ~/helm-dots stands in for ~/Helm: instructions.md, Dots/, commands.
  process.env.HELM_HOME = DATA
  const settingsFile = join(STATE, 'settings.json')
  const settings = loadSettings(settingsFile)
  const name = env.HELM_DOTS_NAME || `${hostname()} (${DOT_NAME.dots})`

  const subscriptions = new SubscriptionService({ userData: STATE, nodeRunner: NODE, appVersion: 'dots-runner', progress: () => undefined })
  const brains = new Brains({ envFiles: () => [join(STATE, '.env')], writeFile: join(STATE, '.env'), settings: () => settings, appPath: APP, nodePath: NODE, subscriptions })
  const refreshBrains = async () => {
    if (fake) {
      applyBrainSetup({ claude: { path: 'claude', loggedIn: true, authMethod: 'claude.ai', auth: 'login' }, keys: [], gate: false, custom: null, pi: true, gitBash: true })
      return
    }
    try {
      applyBrainSetup(await brains.setup(true))
    } catch (e) {
      log(`brains: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  await refreshBrains()
  setInterval(() => void refreshBrains(), 10 * 60_000).unref()

  // Each dot's own computer (made below, once the dots are known).
  let computers: DotComputers | null = null
  const getEngine = createEngineRegistry({
    useFake: fake,
    fakeBrowser: async (chatId, command, args) => {
      if (!computers) throw new Error(`No computers on this ${DOT_NAME.dots} computer.`)
      if (command === 'needs_you') return computers.handOff(chatId, String(args.what ?? ''))
      return computers.run(chatId, parseCommand(command, args))
    },
    piAgentDir: join(STATE, 'pi-agent'),
    claudeRuntime: () => ({
      launcher: brains.claudeLauncher(),
      nodePath: NODE,
      gitBash: null,
      promptDir: join(STATE, 'prompts'),
      automationTool: { binDir: automationBinDir(APP), nodePath: NODE }
    }),
    piProviders: {
      key: (p) => brains.key(p),
      custom: () => settings.brains.custom,
      launcher: () => {
        const l = brains.pi()
        return l ? { launcher: l, nodePath: NODE } : null
      },
      gitBash: () => null,
      openrouter: () => null
    },
    piPlanTool: { binDir: planBinDir(APP), nodePath: NODE, plansDir: join(STATE, 'pi-plans') },
    piAutomationTool: { binDir: automationBinDir(APP), nodePath: NODE },
    cli: {
      codex: () => subscriptions.codexLaunch(),
      acp: (id) => subscriptions.acpLaunch(id),
      state: (id, fresh) => subscriptions.state(id, fresh),
      appVersion: 'dots-runner',
      log
    }
  })

  // Late-bound parts (each needs the others).
  let dots: ReturnType<typeof createDots> | null = null
  let automations: AutomationService | null = null
  let link: RunnerLink | null = null
  const localComputers = new LocalDotComputers()

  const asks = new GuardAsks((e) => { if (!link?.forwardComputerEvent(e)) forward(e) })
  const helm = new HeadlessHelm({
    chats: {
      start: (req) => chats.start(req),
      send: (id, m) => chats.send(id, m),
      steer: (id, s, m) => chats.steer(id, s, m),
      respond: (id, r, a) => chats.respond(id, r, a),
      denyPending: (id, why) => chats.denyPending(id, why),
      cancel: (id) => chats.cancel(id),
      compact: (id) => chats.compact(id)
    },
    file: join(STATE, 'chats.json'),
    respondOwn: (_chat, request, allow) => asks.respond(request, allow),
    denyOwn: (chatId) => void asks.denyChat(chatId),
    changed: () => {
      runnerDots.tick()
      link?.changed()
    },
    log
  })
  // A new dot gets its computer at once; a removed dot's goes (with its logins).
  let knownDots = new Set<string>()
  const syncComputers = (): void => {
    if (!computers) return
    const ids = runnerDots.dots().map((d) => d.id)
    for (const id of knownDots) if (!ids.includes(id)) computers.forget(id)
    computers.sync(ids)
    knownDots = new Set(ids)
  }
  const runnerDots = new RunnerDots(helm, () => {
    syncComputers()
    link?.dotsChanged()
    link?.changed()
  })
  if (env.HELM_DOTS_COMPUTERS !== '0') {
    const can = computerAbilities()
    computers = new DotComputers({
      dataDir: STATE,
      chromium: () => {
        const p = env.HELM_DOTS_CHROMIUM || join(DATA, 'chromium')
        try {
          return realpathSync(p)
        } catch {
          return null
        }
      },
      screens: can.screens,
      desktop: can.screens && can.users && env.HELM_DOTS_USERS !== '0' && env.HELM_DOTS_DESKTOP !== '0' &&
        ['ffmpeg', 'openbox', 'tint2', 'xdotool', 'wmctrl', 'xclip', 'rsvg-convert', 'feh', 'dbus-daemon', 'xterm', 'pcmanfm', 'mousepad', 'ristretto']
          .every((program) => existsSync('/usr/bin/' + program)),
      ...desktopSize(env.HELM_DOTS_RESOLUTION),
      users: can.users && env.HELM_DOTS_USERS !== '0',
      ...(env.HELM_DOTS_DISPLAY_START ? { displayStart: Number(env.HELM_DOTS_DISPLAY_START) } : {}),
      dot: (id) => runnerDots.dot(id) ?? localComputers.get(id),
      asks,
      log
    })
    runnerDots.computers = true
    log(`computers: ${can.screens ? 'a virtual screen' : 'headless'} per ${DOT_NAME.dot}${can.users && env.HELM_DOTS_USERS !== '0' ? ', each its own user' : ''}`)
  }
  const dotTools = new DotTools({
    service: () => dots,
    computers: () => computers,
    resolve: (selection, dir) => connectors.resolvedServers(selection, dir),
    env: () => buildChildEnv(process.env),
    ask: (chatId, card, signal) => asks.ask(chatId, card, signal),
    emit: forward
  })
  // Each engine receives a token bound to its own chat, never the runner's master token.
  const browserServer = new ControlServer(dotTools, { scoped: true })
  const browserInfo = await browserServer.start()

  function forward(event: EngineEvent): void {
    automations?.record(event)
    dots?.record(event)
    helm.onEvent(event)
  }

  const headers = new HeadersEndpoint((n, url) => connectors.headersFor(n, url))
  const connectors = new ConnectorService({
    home: () => homedir(),
    env: () => buildChildEnv(process.env),
    settings: () => settings.connectors,
    runDir: join(STATE, 'connectors-run'),
    store: new HelmConnectorStore(join(STATE, 'connectors'), null),
    signInChanged: (name, signedIn) => {
      if (signedIn) dots?.appSignedIn(name)
      else dots?.appNeedsSignIn(name)
    },
    ghToken: async () => null,
    // No browser here: a sign-in link is only logged (sign-ins come from the user's Mac later).
    openUrl: (url) => log(`a connector asked to open a sign-in page: ${url.slice(0, 80)}…`),
    headersHelper: (servers) => {
      if (!headers.url) return null
      const { file, release } = headers.grant(servers, join(STATE, 'connectors-run'))
      return { command: headersHelperCommand(file, { node: NODE, script: join(APP, 'src', 'main', 'connectors', 'bin', 'helm-mcp-headers.mjs') }), release }
    },
    programs: () => programsOn(buildChildEnv(process.env).PATH ?? '')
  })
  if (!fake) void headers.start().catch(() => undefined)

  const turnLog = join(STATE, 'turns.log')
  const shellGuard: ShellGuardServer | null = fake ? null : new ShellGuardServer({
    workspaceOf: (chatId) => chats.requestOf(chatId)?.projectDir,
    accessOf: (chatId) => (chats.requestOf(chatId)?.access === 'ask' ? 'ask' : 'full'),
    ask: (chatId, card, gone) => asks.ask(chatId, card, gone),
    isDot: (chatId) => dots?.isDot(chatId) ?? false
  })
  const chats = new ChatManager(getEngine, forward, {
    turnWatch: { timings: timingsFromEnv(), log: (line) => appendFileSync(turnLog, `${line}\n`) },
    instructions: () => currentAppName(readInstructions(instructionsPath(), renderStarterNote(settings.profile.name)).text),
    ...(fake
      ? {}
      : {
          connectors: {
            selection: (dir: string) => connectors.selection(dir),
            launch: (selection: ConnectorSelection, dir: string) => connectors.launch(selection, dir)
          },
          saver: {
            begin: (chatId: string, dir: string) => beginTurn(chatId, dir),
            end: async (t: unknown) => {
              const cp = t as TurnCheckpoint
              return { turnId: cp.turnId, ...(await endTurn(cp)) }
            },
            peek: (t: unknown) => peekTurn(t as TurnCheckpoint)
          }
        }),
    dots: {
      isDot: (chatId) => dots?.isDot(chatId) ?? false,
      rememberSteer: (chatId, text) => dots?.rememberOwnerMessage(chatId, text),
      launch: (chatId, brain, capabilities) => dots?.launch(chatId, brain === 'deepseek' ? 'pi' : brain === 'cli' ? 'other' : 'claude', capabilities),
      capabilities: (chatId) => dotTools.capabilities(chatId),
      browser: (chatId, capabilities) => ({
        ...browserInfo, token: browserServer.tokenFor(chatId), binDir: browserBinDir(APP), nodePath: NODE,
        handoff: capabilities.computer, dot: { browser: capabilities.computer, terminal: capabilities.terminal, desktop: capabilities.desktop }
      })
    },
    guard: shellGuard ? () => shellGuard.access({
      node: NODE, script: join(APP, 'src', 'main', 'shell-guard', 'bin', 'helm-guard-hook.mjs')
    }) : undefined,
    hooks: {
      onTurnStart: (id, message) => { dotTools.start(id); dots?.onTurnStart(id, message.text) },
      onTurnEnd: (id) => { dotTools.end(id); asks.denyChat(id) },
      onCancel: (id) => { dotTools.end(id); asks.denyChat(id) }
    }
  })

  // Warm up for the first chat. After a failure, access() will try again before starting the engine.
  await shellGuard?.start().catch((err: Error) => log(err.message))

  automations = new AutomationService({
    store: new AutomationStore(STATE),
    chats: {
      start: (req) => chats.start(req),
      send: (id, m) => chats.send(id, m),
      cancel: (id) => chats.cancel(id),
      park: (id) => chats.park(id)
    },
    reserveFolder: (title) => join(DATA, 'Runs', `${Date.now()}-${title.replace(/[^\w-]+/g, '-').slice(0, 40)}`),
    push: () => link?.changed(),
    notify: () => undefined,
    notificationsOn: () => false,
    platform: process.platform,
    runDot: (a, trigger) => (dots ? dots.runDot(a, trigger) : Promise.resolve({ reason: 'error' as const, error: `${DOT_NAME.Dots} are not running.` })),
    log
  })
  automations.start()

  dots = createDots({
    dataDir: STATE,
    root: () => join(DATA, 'Dots'),
    owner: () => env.HELM_DOTS_OWNER || settings.profile.name || userInfo().username.replace(/^./, (c) => c.toUpperCase()),
    emit: forward,
    billsKey: (model) => billsKey({ keyTails: brains.keyTails() }, model),
    push: (channel, payload) => runnerDots.push(channel, payload),
    automations: () => automations,
    connectorNames: async () => {
      const list = await connectors.list(null)
      return [...list.helm, ...list.user].map((c) => c.name)
    },
    reconnect: (name, dot) => {
      const computer = computers?.get(dot)
      if (!computer) throw new Error(`The ${DOT_NAME.Dots} computer is unavailable for sign-in.`)
      return connectors.signIn(name, async (url) => { await computer.run({ name: 'navigate', url }) })
        .then((result) => { if (!result.ok && !result.cancelled) dots?.signInFailed(name, result.detail) })
    },
    resolve: (sel, dir) => connectors.resolvedServers(sel, dir),
    env: () => buildChildEnv(process.env),
    home: homedir(),
    log,
    ...(computers ? { computer: true } : {})
  })
  runnerDots.attach(dots)
  syncComputers()
  setAdopter((list, watchState) => dots!.adopt(list, watchState), (dot, ids) => dots!.relinkTimers(dot, ids))

  link = new RunnerLink({
    ...(fake && env.HELM_DOTS_TEST_PAIR_LOOPBACK === '1' ? { pairingPeer: async (address, local) => address === '127.0.0.1' && local === '127.0.0.1' } : {}),
    dataDir: STATE,
    dotsRoot: join(DATA, 'Dots'),
    name,
    helm,
    dots: runnerDots,
    runNow: async (id) => automations!.runNow(id),
    saveAutomation: (raw) => automations!.save(raw),
    log,
    reloadDots: () => {
      runnerDots.attach(dots!)
      syncComputers()
    },
    ...(computers ? { computers, localComputers, asks } : {})
  })
  const status = () => ({
    name,
    host: link?.host ?? null,
    port: link?.port ?? null,
    fake,
    dots: runnerDots.dots().map((d) => ({ id: d.id, name: d.name, brain: d.brain, model: d.model, running: helm.chat(`dot_${d.id}`)?.running ?? false })),
    brains: { claude: !!brains.claudeLauncher(), pi: !!brains.pi() }
  })
  await link.startAdmin(ADMIN, status, async () => {
    brains.reloadKeys()
    await refreshBrains()
  })

  // Listen on the Tailscale address only; it may come up after us, so look again every few seconds.
  const wanted = Number(env.HELM_DOTS_PORT) || link.devices.port || PHONE_DEFAULT_PORT
  const listen = async () => {
    const host = env.HELM_DOTS_HOST || tailscaleAddress()
    if (!host) return
    if (link!.host === host) return
    try {
      const port = await link!.listen(host, wanted)
      log(`listening on ${host}:${port}`)
    } catch (e) {
      log(`could not listen on ${host}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  await listen()
  setInterval(() => void listen(), 5_000).unref()
  log(`${DOT_NAME.dot} runner up: ${runnerDots.dots().length} ${DOT_NAME.dots}, data in ${DATA}${fake ? ' (fake brain)' : ''}`)

  let quitting = false
  const quit = async () => {
    if (quitting) return
    quitting = true
    log('stopping')
    dots?.stop()
    computers?.stopAll()
    await browserServer?.stop().catch(() => undefined)
    automations?.stop?.()
    helm.stop()
    await chats.disposeAll().catch(() => undefined)
    await link?.close().catch(() => undefined)
    await shellGuard?.stop?.()
    headers.stop()
    process.exit(0)
  }
  process.on('SIGTERM', () => void quit())
  process.on('SIGINT', () => void quit())
}

const cmd = process.argv[2] ?? 'serve'
if (cmd === 'serve') void serve().catch((e: unknown) => {
  log(`the ${DOT_NAME.dot} runner stopped: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
  process.exit(1)
})
else void command(cmd)
