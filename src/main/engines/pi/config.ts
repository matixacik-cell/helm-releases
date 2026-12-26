
import { DEEPSEEK_DOT_EXTENSION_SOURCE } from './deepseek-dot'
/**
 * Pi setup for the DeepSeek brain: where things live, Helm's own Pi config
 * files, the command line and the child environment.
 *
 * Helm owns its own Pi "agent dir" (PI_CODING_AGENT_DIR). It never reads or
 * writes ~/.pi. No key is written to disk: models.json names an env variable
 * (`"apiKey": "$DEEPSEEK_GATE_TOKEN"`), and in the app that holds the key relay's ticket.
 */
import { planEnv, type PlanTool } from '../../plan'
import { automationEnv, type AutomationTool } from '../../automations/tool'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import type { AccessMode, StarterSkillsAccess } from '@shared/engine'
import type { BrowserAccess } from '@shared/browser'
import { piThinkingLevel } from '@shared/models'
import type { SitesAccess } from '@shared/sites'
import { pathWithSitesTools, sitesEnv } from '../../sites/engine-glue'
import { browserEnv, pathWithBrowserTools } from '../../browser/engine-glue'
import { READONLY_EXTENSION_FILE, READONLY_EXTENSION_SOURCE } from '../reader'
import type { KnowledgeAccess } from '@shared/knowledge'
import type { ComputerAccess } from '@shared/computer'
import { piComputerEnv } from '../../computer/engine-glue'
import { knowledgeEnv, pathWithKnowledgeTools } from '../../knowledge/engine-glue'
import { APPROVAL_EXTENSION_FILE, APPROVAL_EXTENSION_SOURCE } from './approval'
import { LOCKS_EXTENSION_FILE, LOCKS_EXTENSION_SOURCE } from '../../together/locks'
import { GUARD_EXTENSION_FILE, GUARD_EXTENSION_SOURCE } from '../../shell-guard/server'
import { SHELL_LIMIT_EXTENSION_FILE, SHELL_LIMIT_EXTENSION_SOURCE } from './shell-limit'
import { REPLY_LIMIT_EXTENSION_FILE, REPLY_LIMIT_EXTENSION_SOURCE } from './reply-limit'
import { READ_CONTEXT_EXTENSION_FILE, READ_CONTEXT_EXTENSION_SOURCE } from './read-context'
import { SAME_START_EXTENSION_FILE, SAME_START_EXTENSION_SOURCE } from './same-start'
import { TEXT_TOOLS_EXTENSION_FILE, TEXT_TOOLS_EXTENSION_SOURCE } from './text-tools'
import { MCP_EXTENSION_SOURCE, PI_MCP_BUILTINS, PI_MCP_RESOURCE_TOOLS, TOOL_SEARCH, mcpExtensionPath } from './mcp'
import { SUBAGENT_EXTENSION_FILE, SUBAGENT_TOOL, subagentExtensionSource } from './subagent'
import { withNativeTools } from '../../native-tools'
import { CAGE_SHELL_SOURCE } from '../../shell-guard/rules'
import { localReady, type LocalServers } from '@shared/local-servers'
import { CUSTOM_PI_PROVIDER, isOwnDeepSeek, isOwnServer, ownServerModels, type CustomProvider } from '@shared/providers'
import { API_KEY_PROVIDERS, MAKER_PLANS, type ApiKeyConnection } from '@shared/api-key-providers'
import { discoveredProviders } from './discovered-models'
import { PI_CATALOG_ADDITIONS, PI_PROVIDER_SETTINGS } from './catalog-additions'
import { OPENROUTER_PUBLIC_URL, openRouterEfforts, type OpenRouterModel } from '@shared/openrouter'
import { CHAT_ONLY_NOTE } from '@shared/text-tool-calls'
import { IS_WIN, appendPath, childPath, windowsBaseEnv } from '../../platform'

/** The real Pi binary. Never plain `pi`: the user's zsh has a pi() function wrapper. */
export const PI_BINARY = '/opt/homebrew/bin/pi'
/**
 * The private gate's address has NO built-in default: it comes only from
 * DEEPSEEK_GATE_URL in that machine's Helm .env (it must never ship in the app).
 */
export const DEFAULT_GATE_URL = ''
export const PROVIDER_ID = 'helm-deepseek'
export const MODEL_ID = 'DeepSeek-V4.1-Flash'
/** DeepSeek-V4.1-Flash context window (the gate reports max_model_len 1048576). */
export const CONTEXT_WINDOW = 1_048_576

/**
 * Tools per access mode. "Ask for approval" keeps every tool: Helm's approval
 * extension (approval.ts) makes edit/write/bash wait for the user's OK.
 */
export const TOOLS: Record<AccessMode, readonly string[]> = {
  full: ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'],
  ask: ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls']
}

/** A chat that only reads: reading/searching, plus bash only for `helm-browser` (its extension blocks the rest). */
export const READONLY_TOOLS: readonly string[] = ['read', 'grep', 'find', 'ls', 'bash']

/** Where Helm keeps its read-only extension. */
export function readonlyExtensionPath(agentDir: string): string {
  return join(agentDir, 'extensions', READONLY_EXTENSION_FILE)
}

/** Plan mode: look but do not touch (no edit, write or bash). */
export const PLAN_TOOLS: readonly string[] = ['read', 'grep', 'find', 'ls']

/** Where Helm keeps its approval extension (inside its own agent dir). */
export function approvalExtensionPath(agentDir: string): string {
  return join(agentDir, 'extensions', APPROVAL_EXTENSION_FILE)
}

/**
 * Lean flags: no context files, skills, templates, extensions or themes (2.1k tokens for "hi" vs 4.5k).
 * Since Pi 0.99 `--no-extensions` also turns off Pi's built-in extensions (MCP, tool search, codemode,
 * llama.cpp); a chat with connectors gets MCP and tool search back with `-e builtin:...` (mcp.ts).
 */
export const LEAN_FLAGS = [
  '--no-context-files',
  '--no-skills',
  '--no-prompt-templates',
  '--no-extensions',
  '--no-themes'
] as const

/** Default Helm data dir when the integrator passes none (Electron's userData is the intended value). */
export function defaultAgentDir(): string {
  return join(homedir(), 'Library', 'Application Support', 'Helm', 'pi-agent')
}

export function normalizeGateUrl(url: string | undefined): string {
  const u = (url ?? '').trim() || DEFAULT_GATE_URL
  return u.replace(/\/+$/, '')
}

/** DeepSeek Flash's own levels. The server thinks only when a level is sent: Off sends nothing. */
const DEEPSEEK_LEVELS = { minimal: null, low: 'low', medium: null, high: 'high', max: 'max' }
/** Any other model on the user's own server (`OWN_SERVER_LEVELS` in shared/models.ts). Off sends nothing here too. */
const OWN_SERVER_LEVELS = { minimal: null, low: 'low', medium: 'medium', high: 'high' }

/** Pi's map for an OpenRouter model: exactly the levels offered for it. None = nothing is sent and the model does as it likes. */
function openRouterLevels(m: OpenRouterModel): Record<string, string | null> {
  const on = openRouterEfforts(m)
  return Object.fromEntries(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((l) => [l, on.includes(l) ? (l === 'off' ? 'none' : l) : null]))
}

/**
 * Helm's models.json for Pi. No secret inside: keys and headers come from the child env.
 * The private gate is only written when this machine has its token; "Other
 * (OpenAI-compatible)" only when the user set one up. Built-in providers
 * (OpenAI, Google, DeepSeek, OpenRouter, Anthropic) need no address or key here: Pi reads
 * their key from OPENAI_API_KEY etc. Some makers get the newest models Pi's own catalog does not
 * know yet (`PI_CATALOG_ADDITIONS`), merged into Pi's built-in list, or another address (`PI_PROVIDER_SETTINGS`).
 */
export function buildModelsJson(gateUrl: string, opts: { gate?: boolean; custom?: CustomProvider | null; openrouter?: PiOpenRouter | null; apiKeys?: readonly ApiKeyConnection[]; apiKeyFixtureBase?: string; local?: LocalServers } = { gate: true }): object {
  const providers: Record<string, unknown> = {}
  {
    for (const [id, models] of Object.entries(PI_CATALOG_ADDITIONS)) providers[id] = { ...PI_PROVIDER_SETTINGS[id], models }
    for (const [id, { modelOverrides }] of Object.entries(PI_PROVIDER_SETTINGS)) if (modelOverrides && !providers[id]) providers[id] = { modelOverrides }
    // Pi does not know these two services at all, so it needs the key's name too.
    Object.assign(providers.qwen as object, { apiKey: '$DASHSCOPE_API_KEY' })
    Object.assign(providers.perplexity as object, { apiKey: '$PERPLEXITY_API_KEY' })
    Object.assign(providers, discoveredProviders(opts.apiKeys ?? [], opts.apiKeyFixtureBase))
  }
  const or = opts.openrouter
  if (or && (or.baseUrl || or.models.length)) {
    // Pi's built-in OpenRouter provider (key from OPENROUTER_API_KEY in the child env), plus
    // every model of OpenRouter's live list Pi's own catalog may not know (the `:free` ids).
    // Each entry names its address itself: Pi keeps its OWN address for an id it already knows, and
    // for OpenRouter's Claude models that is the Anthropic-format one (`/api`, no `/v1`), where an
    // OpenAI-format request is a 404. A test address (HELM_OPENROUTER_URL) also moves Pi's own entries.
    const base = (or.baseUrl || OPENROUTER_PUBLIC_URL).replace(/\/+$/, '')
    providers.openrouter = {
      ...(or.baseUrl ? { baseUrl: base } : {}),
      ...(or.models.length
        ? {
            // Capabilities from OpenRouter's own data: the effort levels each model takes ("none" only where
            // it can stop thinking), pictures only where it says so.
            // The reply cap stays at 16K: Pi asks for the whole cap on every request, and OpenRouter turns a
            // big one down on a small balance ("402 requires more credits, or fewer max_tokens").
            models: or.models.map((m) => ({
              id: m.id,
              name: m.name,
              api: 'openai-completions',
              baseUrl: base,
              reasoning: m.reasoning === true,
              ...(m.reasoning === true ? { thinkingLevelMap: openRouterLevels(m) } : {}),
              input: m.images === true ? ['text', 'image'] : ['text'],
              contextWindow: m.context || 128000,
              maxTokens: Math.min(16000, m.maxOutput || m.context || 16000)
            }))
          }
        : {})
    }
  }
  if (opts.custom) {
    const custom = opts.custom
    providers[CUSTOM_PI_PROVIDER] = {
      baseUrl: custom.baseUrl.replace(/\/+$/, ''),
      api: 'openai-completions',
      apiKey: '$HELM_CUSTOM_API_KEY',
      compat: { supportsDeveloperRole: false, ...({ supportsReasoningEffort: true }) },
      models: ownServerModels(custom).map((model) => {
        const id = `${CUSTOM_PI_PROVIDER}/${model}`
        const levels = isOwnDeepSeek(id) ? DEEPSEEK_LEVELS : isOwnServer(id) ? OWN_SERVER_LEVELS : undefined
        const typed = model === custom.model
        // The name and "can see pictures" were set for the model the user typed.
        return { id: model, name: typed && custom.label || model, reasoning: !!levels, ...(levels ? { thinkingLevelMap: levels } : {}), input: typed && custom.images === true ? ['text', 'image'] : ['text'], contextWindow: 128000, maxTokens: 16000 }
      })
    }
  }
  for (const [id, server] of Object.entries(opts.local ?? {})) {
    if (!localReady(server)) continue
    providers[id] = {
      baseUrl: `${server.address}/v1`,
      api: 'openai-completions',
      // They take any key; Pi wants one.
      apiKey: 'none',
      compat: { supportsDeveloperRole: false },
      models: server.models.map((m) => ({ id: m.id, name: m.id, reasoning: false, input: m.images ? ['text', 'image'] : ['text'], contextWindow: Math.min(m.context ?? 128000, 128000), maxTokens: 16000 }))
    }
  }
  if (opts.gate === false) return { providers }
  return {
    providers: {
      ...providers,
      [PROVIDER_ID]: {
        baseUrl: normalizeGateUrl(gateUrl),
        api: 'openai-completions',
        apiKey: '$DEEPSEEK_GATE_TOKEN',
        headers: { 'X-Session-Id': '$HELM_CHAT_ID' },
        compat: { supportsDeveloperRole: false, supportsReasoningEffort: true },
        models: [
          {
            id: MODEL_ID,
            name: 'DeepSeek V4.1 Flash',
            reasoning: true,
            thinkingLevelMap: DEEPSEEK_LEVELS,
            input: ['text', 'image'],
            contextWindow: CONTEXT_WINDOW,
            maxTokens: 32000
          }
        ]
      }
    }
  }
}

/** How long Pi waits for the next bytes of a reply before it gives up on that try (Pi's default: 5 minutes). */
export const PI_HTTP_IDLE_TIMEOUT_MS = 120_000

/**
 * Helm's settings.json for Pi. One retry so an offline gate fails in seconds, not ~15s.
 * `cacheWarming: "off"`: Pi 1.5 otherwise sends its own extra "keep the cache warm" requests, during
 * long tool runs and for up to 30 minutes between turns, on the user's key (0.85.1 never did).
 */
export const SETTINGS_JSON = {
  defaultProvider: PROVIDER_ID,
  defaultModel: MODEL_ID,
  defaultThinkingLevel: 'low',
  defaultProjectTrust: 'never',
  enableInstallTelemetry: false,
  quietStartup: true,
  cacheWarming: 'off',
  retry: { enabled: true, maxRetries: 1 },
  // A server that accepts a request and then sends nothing gives up after 2 minutes, not Pi's 5 (twice with the retry:
  // 10 minutes of "Working" before). Keep-alive lines still reset it; Helm's own silence clock covers those.
  httpIdleTimeoutMs: PI_HTTP_IDLE_TIMEOUT_MS
} as const

function writeIfChanged(file: string, content: string): void {
  try {
    if (readFileSync(file, 'utf8') === content) return
  } catch {
    // missing: write it
  }
  writeFileSync(file, content, { mode: 0o600 })
}

/**
 * Helm's settings.json. `keepRecentTokens` (test knob HELM_PI_KEEP_RECENT_TOKENS)
 * sets how much of the newest conversation /compact keeps word for word; Pi's
 * default is 20k, so a short chat has "nothing to compact".
 */
export function buildSettingsJson(keepRecentTokens?: number, opts: { dot?: boolean; gate?: boolean; shellPath?: string | null; protectApiKeys?: boolean } = {}): object {
  let out: Record<string, unknown> = { ...SETTINGS_JSON }
  if (opts.gate === false) {
    // No private gate: every chat passes --model provider/id.
    const { defaultProvider: _p, defaultModel: _m, ...rest } = out
    out = rest
  }
  // Pi retries the failed request, preserving completed tool calls and cancellation.
  if (opts.dot) out.retry = { enabled: true, maxRetries: 2, baseDelayMs: 3000 }
  if (opts.shellPath) out.shellPath = opts.shellPath
  if (opts.protectApiKeys) out.shellCommandPrefix = `unset HELM_CUSTOM_API_KEY DEEPSEEK_GATE_TOKEN ${[...API_KEY_PROVIDERS, ...MAKER_PLANS].map(({ envKey }) => envKey).join(' ')}\n`
  return keepRecentTokens && keepRecentTokens > 0 ? { ...out, compaction: { keepRecentTokens } } : out
}

/** What Pi's models.json gets for OpenRouter: the live list, and (tests only) another address. */
export interface PiOpenRouter {
  baseUrl?: string
  models: OpenRouterModel[]
}

export interface AgentConfigExtras {
  dot?: boolean
  apiKeys?: readonly ApiKeyConnection[]
  apiKeyFixtureBase?: string
  /** `gateway` = the private gate or the managed gateway: Pi compresses its chats on its own, as without the relay. */
  relay?: { provider: string; baseUrl: string; envName: string; gateway?: boolean }
  openrouter?: PiOpenRouter | null
  /** The private gate is configured (default true: the old behaviour). */
  gate?: boolean
  custom?: CustomProvider | null
  local?: LocalServers
  /** Windows: Git Bash for Pi's bash tool. */
  shellPath?: string | null
  /** A hidden test run of a real model: Pi's shell is the cage's (only helm-computer / helm-plan run). */
  cage?: boolean
}

/** Create the agent + session dirs and (re)write Helm's two Pi config files. */
export function writeAgentConfig(agentDir: string, sessionDir: string, gateUrl: string, keepRecentTokens?: number, extras: AgentConfigExtras = {}): void {
  mkdirSync(agentDir, { recursive: true, mode: 0o700 })
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 })
  const gate = extras.gate ?? true
  const config = buildModelsJson(gateUrl, { ...extras, gate }) as { providers: Record<string, { models?: object[]; baseUrl?: string; apiKey?: string }> }
  if (extras.relay) {
    const { provider, baseUrl, envName } = extras.relay
    const existing = config.providers[provider]
    // Override both the built-in provider and any individual catalog addresses.
    config.providers = { [provider]: {
      ...existing, baseUrl, apiKey: '$' + envName,
      ...(existing?.models ? { models: existing.models.map(model => ({ ...model, baseUrl })) } : {})
    } }
  }
  writeIfChanged(join(agentDir, 'models.json'), JSON.stringify(config, null, 2) + '\n')
  const cageShell = join(agentDir, 'cage-shell.sh')
  if (extras.cage) {
    writeIfChanged(cageShell, CAGE_SHELL_SOURCE)
    chmodSync(cageShell, 0o755)
  }
  const settings = buildSettingsJson(keepRecentTokens, {
    gate, dot: !!extras.dot, shellPath: extras.cage ? cageShell : (extras.shellPath ?? null),
    protectApiKeys: (!!extras.relay && !extras.relay.gateway) || (!extras.cage && (!!extras.relay || !!extras.apiKeys?.length))
  })
  if (extras.relay && !extras.relay.gateway) Object.assign(settings, { compaction: { enabled: false } })
  writeIfChanged(join(agentDir, 'settings.json'), JSON.stringify(settings, null, 2) + '\n')
  mkdirSync(join(agentDir, 'extensions'), { recursive: true, mode: 0o700 })
  writeIfChanged(approvalExtensionPath(agentDir), APPROVAL_EXTENSION_SOURCE)
  writeIfChanged(readonlyExtensionPath(agentDir), READONLY_EXTENSION_SOURCE)
  writeIfChanged(locksExtensionPath(agentDir), LOCKS_EXTENSION_SOURCE)
  writeIfChanged(guardExtensionPath(agentDir), GUARD_EXTENSION_SOURCE)
  writeIfChanged(shellLimitExtensionPath(agentDir), SHELL_LIMIT_EXTENSION_SOURCE)
  writeIfChanged(replyLimitExtensionPath(agentDir), REPLY_LIMIT_EXTENSION_SOURCE)
  writeIfChanged(deepSeekDotExtensionPath(agentDir), DEEPSEEK_DOT_EXTENSION_SOURCE)
  writeIfChanged(readContextExtensionPath(agentDir), READ_CONTEXT_EXTENSION_SOURCE)
  writeIfChanged(sameStartExtensionPath(agentDir), SAME_START_EXTENSION_SOURCE)
  writeIfChanged(textToolsExtensionPath(agentDir), TEXT_TOOLS_EXTENSION_SOURCE)
  writeIfChanged(mcpExtensionPath(agentDir), MCP_EXTENSION_SOURCE)
  writeIfChanged(subagentExtensionPath(agentDir), subagentExtensionSource(TOOLS.full))
}

/** The time limit on every shell command (inside Helm's own agent dir, never ~/.pi). */
export function shellLimitExtensionPath(agentDir: string): string {
  return join(agentDir, 'extensions', SHELL_LIMIT_EXTENSION_FILE)
}

/** The true answer for a tool call cut off by the reply-size cap (inside Helm's own agent dir, never ~/.pi). */
export function deepSeekDotExtensionPath(agentDir: string): string {
  return join(agentDir, 'helm-deepseek-dot.js')
}

export function replyLimitExtensionPath(agentDir: string): string {
  return join(agentDir, 'extensions', REPLY_LIMIT_EXTENSION_FILE)
}

export function readContextExtensionPath(agentDir: string): string {
  return join(agentDir, 'extensions', READ_CONTEXT_EXTENSION_FILE)
}

/** DeepSeek: chats start with the same text (same-start.ts; inside Helm's own agent dir). */
export function sameStartExtensionPath(agentDir: string): string {
  return join(agentDir, 'extensions', SAME_START_EXTENSION_FILE)
}

/** Tool calls a model wrote as text: run for real, or one correction (text-tools.ts; inside Helm's own agent dir). */
export function textToolsExtensionPath(agentDir: string): string {
  return join(agentDir, 'extensions', TEXT_TOOLS_EXTENSION_FILE)
}

/** The Agent tool (subagent.ts; inside Helm's own agent dir). */
export function subagentExtensionPath(agentDir: string): string {
  return join(agentDir, 'extensions', SUBAGENT_EXTENSION_FILE)
}

/** The shell guard's extension (inside Helm's own agent dir, never ~/.pi). */
export function guardExtensionPath(agentDir: string): string {
  return join(agentDir, 'extensions', GUARD_EXTENSION_FILE)
}

/** Work together's lock extension (inside Helm's own agent dir). */
export function locksExtensionPath(agentDir: string): string {
  return join(agentDir, 'extensions', LOCKS_EXTENSION_FILE)
}

export interface PiArgsInput {
  sessionDir: string
  access: AccessMode
  systemPrompt: string
  /** Absolute session file path to resume. */
  sessionFile?: string
  /** Edit-and-resend / branch: start as a NEW session copied from this session file (`--fork`). */
  forkFile?: string
  /** Plan mode: read-only tools, no approval extension needed. */
  plan?: boolean
  model?: string
  /** Thinking level (off, minimal, low, medium, high); anything else = low. */
  effort?: string
  /** "Ask for approval": Helm's approval extension (loaded even though discovery is off). */
  approvalExtension?: string
  /** A chat that only reads: Helm's read-only extension (blocks edits and non-browser commands). */
  readonlyExtension?: string
  /** Work together: Helm's lock extension (loaded first, so a locked edit never asks the user). */
  locksExtension?: string
  /** The shell guard's extension (loaded first of all). */
  guardExtension?: string
  /** The time limit on every shell command. */
  shellLimitExtension?: string
  /** Rewrites Pi's answer for a tool call cut off by the reply-size cap (reply-limit.ts). */
  replyLimitExtension?: string
  /** Omit duplicate long reads from the model's context. */
  readContextExtension?: string
  /** DeepSeek only: the chat's folder goes after the tool list (same-start.ts). */
  sameStartExtension?: string
  /** Tool calls written as text become real ones, or the model is asked once to call for real (text-tools.ts). */
  textToolsExtension?: string
  deepSeekDotExtension?: string
  dotToolsExtension?: string
  /** The Agent tool: subagents (subagent.ts). Never in plan mode, a chat that only reads or the cage. */
  subagentExtension?: string
  /** The model cannot call tools at all (OpenRouter says so): no tools, a note says why. */
  chatOnly?: boolean
  /** A hidden test run of a real model: the shell tool only, every call checked. */
  cage?: boolean
  /**
   * Connectors: Helm's MCP extension (registers this chat's servers from HELM_MCP_FILE). Adds Pi's
   * built-in MCP + tool search and the `tool_search` tool. Never in plan mode, a chat that only reads or the cage.
   */
  mcpExtension?: string
  /** Only Helm's own servers, no connector: every tool is declared already, so no `tool_search` (it could find nothing). */
  noToolSearch?: boolean
  /**
   * Helm's own browser / computer MCP servers are registered (Windows without Git Bash). Pi declares a
   * `direct` MCP tool only when `--tools` names it, and once one entry starts with `mcp__` it filters
   * every MCP tool, so all of them are named (a connector's stay behind tool search: its exposure says so).
   */
  ownMcp?: boolean
}

export function buildPiArgs(input: PiArgsInput): string[] {
  const allowExtensions = !input.cage && !input.plan && !input.readonlyExtension && !input.chatOnly
  const mcp = allowExtensions && !!input.mcpExtension
  const dots = allowExtensions && input.dotToolsExtension
  const agents = allowExtensions && input.subagentExtension
  const tools = input.readonlyExtension ? READONLY_TOOLS : input.plan ? PLAN_TOOLS : [...TOOLS[input.access], ...(agents ? [SUBAGENT_TOOL] : []), ...(dots ? ['dot_*'] : [])]
  const args = [
    '--mode',
    'rpc',
    '--session-dir',
    input.sessionDir,
    ...LEAN_FLAGS,
    ...(input.chatOnly && !input.cage
      ? ['--no-tools']
      : ['--tools', input.cage ? 'bash' : (mcp ? [...tools, ...(input.noToolSearch ? [] : [TOOL_SEARCH]), ...(input.ownMcp ? ['mcp__*', ...PI_MCP_RESOURCE_TOOLS] : [])] : tools).join(',')]),
    '--thinking',
    piThinkingLevel(input.effort, input.model)
  ]
  if (input.guardExtension) args.push('--extension', input.guardExtension)
  if (input.shellLimitExtension) args.push('--extension', input.shellLimitExtension)
  if (input.replyLimitExtension) args.push('--extension', input.replyLimitExtension)
  if (input.readContextExtension) args.push('--extension', input.readContextExtension)
  if (input.sameStartExtension) args.push('--extension', input.sameStartExtension)
  if (input.textToolsExtension) args.push('--extension', input.textToolsExtension)
  if (dots) args.push('--extension', dots)
  if (agents) args.push('--extension', agents)
  if (input.deepSeekDotExtension) args.push('--extension', input.deepSeekDotExtension)
  if (input.locksExtension && !input.readonlyExtension && !input.plan) args.push('--extension', input.locksExtension)
  if (input.readonlyExtension) args.push('--extension', input.readonlyExtension)
  else if (input.access === 'ask' && input.approvalExtension && !input.plan) args.push('--extension', input.approvalExtension)
  // After Helm's gates, so an MCP call meets the guard and "Ask for approval" like any other tool call.
  if (mcp) for (const ext of [...PI_MCP_BUILTINS.filter((b) => !input.noToolSearch || b !== 'builtin:tool-search'), input.mcpExtension!]) args.push('--extension', ext)
  if (input.model) args.push('--model', input.model)
  if (input.systemPrompt) args.push(input.deepSeekDotExtension ? '--system-prompt' : '--append-system-prompt', input.systemPrompt)
  if (input.chatOnly) args.push('--append-system-prompt', CHAT_ONLY_NOTE)
  // Resume by FILE PATH. `--session-id` is cwd-scoped and silently starts an empty chat elsewhere.
  if (input.forkFile) args.push('--fork', input.forkFile)
  else if (input.sessionFile) args.push('--session', input.sessionFile)
  return args
}

export interface PiEnvInput {
  /** Where HOME/USER/TMPDIR come from (normally process.env). Nothing else is inherited. */
  source: Record<string, string | undefined>
  agentDir: string
  /** Legacy: the private gate token (DEEPSEEK_GATE_TOKEN). */
  token: string
  /** The chat's provider key under the env name Pi reads (replaces `token` when set). */
  key?: { envName: string; value: string }
  /** Windows: Git Bash (its folders go on PATH so bash/git resolve). */
  gitBash?: string
  chatId: string
  /** Built-in browser: `helm-browser` on PATH + its HELM_BROWSER_* vars. */
  browser?: BrowserAccess
  /** Sites: `helm-sites` on PATH + its HELM_SITES_* vars. */
  sites?: SitesAccess
  /** Knowledge bases: `helm-knowledge` on PATH + its HELM_KNOWLEDGE_* vars. */
  knowledge?: KnowledgeAccess
  /** The plan tool: `helm-plan` on PATH + HELM_PLAN_FILE / HELM_PLAN_NODE. */
  plan?: PlanTool
  /** propose_automation: `helm-automation` on PATH + HELM_AUTOMATION_NODE. */
  automation?: AutomationTool
  /** Work together: the chat's lock URL for the helm-locks extension (HELM_LOCKS_URL). */
  locksUrl?: string
  /** The shell guard's URL for this chat (HELM_GUARD_URL), and whether the cage is on. */
  guardUrl?: string
  guardCage?: boolean
  /** Computer use (Mac): `helm-computer` on PATH + its HELM_COMPUTER_* vars. */
  computer?: ComputerAccess
  /** The model sees pictures: `helm-computer shot` hands it the screenshot file instead of text. */
  computerImages?: boolean
  /** Built-in taste skill: a `node` last on PATH, for a computer with none. */
  nodeFallback?: StarterSkillsAccess['nodeFallback']
  noPythonCache?: boolean
}

/**
 * A clean child env built from scratch: no ANTHROPIC_*, no CLAUDE_CODE_*, nothing
 * from Helm's own env except the basics.
 */
export function buildPiEnv(input: PiEnvInput): Record<string, string> {
  const { source } = input
  let fallbackUser = 'user'
  try {
    fallbackUser = userInfo().username
  } catch {
    // ignore
  }
  const user = source.USER || source.LOGNAME || fallbackUser
  const env: Record<string, string> = IS_WIN
    ? { ...windowsBaseEnv(source), PATH: childPath(source, 'win32', input.gitBash ?? null), LANG: 'en_US.UTF-8' }
    : {
        HOME: source.HOME || homedir(),
        USER: user,
        LOGNAME: user,
        PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
        SHELL: '/bin/zsh',
        LANG: 'en_US.UTF-8'
      }
  env.PI_CODING_AGENT_DIR = input.agentDir
  env.PI_OFFLINE = '1'
  if (input.key) {
    env[input.key.envName] = input.key.value
    // A key-less custom server still needs the variable set.
    if (input.key.envName === 'HELM_CUSTOM_API_KEY' && !input.key.value) env.HELM_CUSTOM_API_KEY = 'none'
  } else {
    env.DEEPSEEK_GATE_TOKEN = input.token
  }
  env.HELM_CHAT_ID = input.chatId
  if (Number(source.HELM_SHELL_LIMIT_S) > 0) env.HELM_SHELL_LIMIT_S = String(source.HELM_SHELL_LIMIT_S)
  if (Number(source.HELM_STALL_MS) > 0) env.HELM_STALL_MS = String(source.HELM_STALL_MS)
  if (!IS_WIN && source.TMPDIR) env.TMPDIR = source.TMPDIR
  if (input.browser) {
    Object.assign(env, browserEnv(input.browser, input.chatId))
    env.PATH = pathWithBrowserTools(env.PATH, input.browser.binDir)
  }
  if (input.sites) {
    Object.assign(env, sitesEnv(input.sites))
    env.PATH = pathWithSitesTools(env.PATH, input.sites.binDir)
  }
  if (input.knowledge) {
    Object.assign(env, knowledgeEnv(input.knowledge, input.chatId))
    env.PATH = pathWithKnowledgeTools(env.PATH, input.knowledge.binDir)
  }
  if (input.plan) {
    Object.assign(env, planEnv(input.plan, input.chatId))
    env.PATH = pathWithBrowserTools(env.PATH, input.plan.binDir)
  }
  if (input.automation) {
    Object.assign(env, automationEnv(input.automation))
    env.PATH = pathWithBrowserTools(env.PATH, input.automation.binDir)
  }
  if (input.locksUrl) env.HELM_LOCKS_URL = input.locksUrl
  if (input.guardUrl) env.HELM_GUARD_URL = input.guardUrl
  if (input.guardCage) env.HELM_GUARD_CAGE = '1'
  if (input.nodeFallback) {
    env.HELM_SKILLS_NODE = input.nodeFallback.nodePath
    env.PATH = appendPath(env.PATH, input.nodeFallback.binDir)
  }
  if (input.noPythonCache) env.PYTHONDONTWRITEBYTECODE = '1'
  env.PATH = withNativeTools(env.PATH)
  piComputerEnv(env, input.computer, input.chatId, input.computerImages === true)
  return env
}
