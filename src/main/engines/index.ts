/**
 * Engine registry: picks the engine for each brain. Integration-owned.
 * - Real: Claude (official CLI on the user's Max login) + DeepSeek (Pi, Helm-owned agent dir).
 * - HELM_FAKE_ENGINE=1 (and `npm run shots`): FakeEngine for every brain.
 * - HELM_FAKE_OFFLINE=deepseek (comma list): those fake brains report offline (offline dot).
 */
import { BRAINS, type BrainId, type Engine } from '@shared/engine'
import { FakeEngine } from '@shared/fake-engine'
import { fakePicture } from './fake-picture'
import { createClaudeEngine } from './claude'
import { createPiEngine, type PiEngineOptions } from './pi'
import { createCliEngine, type CliEngineOptions } from './cli'
import type { ClaudeRuntime } from './claude/chat'
import type { TokenSpend } from '@shared/token-activity'

export interface EngineRegistryOptions {
  useFake: boolean
  /** Pi agent dir; the app passes join(app.getPath('userData'), 'pi-agent'). */
  piAgentDir?: string
  /** Fake mode only: brains whose FakeEngine reports offline. */
  fakeOffline?: readonly BrainId[]
  /** Fake mode only: "FAKE BROWSER: [...]" steps (the dot runner: a dot's own computer). */
  fakeBrowser?: (chatId: string, command: string, args: Record<string, unknown>) => Promise<unknown>
  /** Real app: where Claude is and how it signs in (login or the user's Anthropic key). */
  claudeRuntime?: () => ClaudeRuntime
  /** Real app: the user's provider keys, custom server, bundled Pi, Git Bash. */
  piProviders?: PiEngineOptions['providers']
  /** Real app: `helm-plan` for Pi chats (the task monitor's checklist). */
  piPlanTool?: PiEngineOptions['planTool']
  /** Real app: propose_automation for Pi chats (Claude gets it through claudeRuntime). */
  piAutomationTool?: PiEngineOptions['automationTool']
  /** Real app: one line per model reply for Profile's token grid (numbers only). */
  recordSpend?: (spend: TokenSpend) => void
  /** Real app: the subscriptions' official programs (brain 'cli'). */
  cli?: Omit<CliEngineOptions, 'recordSpend'>
  subscriptions?: CliEngineOptions['subscriptions']
}

/** "deepseek, claude" -> ['deepseek', 'claude'] (unknown names dropped). */
export function parseFakeOffline(value: string | undefined): BrainId[] {
  const known = new Set<string>(BRAINS.map((b) => b.id))
  return (value ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is BrainId => known.has(s))
}

export function createEngineRegistry(options: boolean | EngineRegistryOptions) {
  const opts: EngineRegistryOptions = typeof options === 'boolean' ? { useFake: options } : options
  const engines = new Map<BrainId, Engine>()
  const get = (brain: BrainId): Engine => {
    let engine = engines.get(brain)
    if (!engine) {
      engine = opts.useFake
        ? new FakeEngine({ brain, healthy: !opts.fakeOffline?.includes(brain), picture: fakePicture, ...(opts.fakeBrowser ? { browser: opts.fakeBrowser } : {}) })
        : brain === 'cli'
          ? createCliEngine({
              ...(opts.subscriptions ? { subscriptions: opts.subscriptions } : {}),
              codex: opts.cli?.codex ?? (() => null),
              ...(opts.cli?.acp ? { acp: opts.cli.acp } : {}),
              state: opts.cli?.state ?? (async () => ({ installed: false, connected: false })),
              ...(opts.cli?.appVersion ? { appVersion: opts.cli.appVersion } : {}),
              ...(opts.cli?.log ? { log: opts.cli.log } : {}),
              ...(opts.recordSpend ? { recordSpend: opts.recordSpend } : {})
            })
          : brain === 'claude'
            ? createClaudeEngine({ ...(opts.subscriptions ? { subscriptions: opts.subscriptions } : {}), ...(opts.claudeRuntime ? { runtime: opts.claudeRuntime } : {}), ...(opts.recordSpend ? { recordSpend: opts.recordSpend } : {}) })
            : createPiEngine({
                ...(opts.piAgentDir ? { agentDir: opts.piAgentDir } : {}),
                ...(opts.piProviders ? { providers: opts.piProviders } : {}),
                ...(opts.piPlanTool ? { planTool: opts.piPlanTool } : {}),
                ...(opts.piAutomationTool ? { automationTool: opts.piAutomationTool } : {}),
                ...(opts.recordSpend ? { recordSpend: opts.recordSpend } : {})
              })
      engines.set(brain, engine)
    }
    return engine
  }
  return Object.assign(get, {
    dispose: () => Promise.allSettled([...engines.values()].map((engine) => engine.dispose?.()))
  })
}
