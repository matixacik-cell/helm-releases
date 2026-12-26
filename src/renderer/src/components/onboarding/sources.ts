/** Every AI the welcome can connect, what is connected now, and the scan that finds what this computer already has. */
import { useEffect, useSyncExternalStore } from 'react'
import { API_KEY_PROVIDERS, apiKeyProvider, keyMakerName, planOfMaker, makerPlan, type ApiKeyProvider, type FoundApiKey } from '@shared/api-key-providers'
import { LOCAL_SERVERS, localReady, localServer, type LocalServerId, type ScanSource } from '@shared/local-servers'
import type { BrainId } from '@shared/engine'
import { claudeReady, piModelProvider, type BrainSetup } from '@shared/providers'
import { SUBSCRIPTIONS, parseSubscriptionModel, subscriptionReady, type LoginId } from '@shared/subscriptions'
import type { HostBridge } from '../../state/controller'
import { useController } from '../../state/controller'
import { providerMark } from '../ui/BrandIcon'
import type { BrandMark } from '../ui/brandMarkPaths'

type KeySource = `key:${ApiKeyProvider}`
/** A plan with a login, a maker's key, a model program on this computer, or a server of their own. */
export type SourceId = LoginId | KeySource | LocalServerId | 'server'

/** The page's own rows, and the ones behind More. */
export const MAIN: SourceId[] = ['chatgpt', 'claude', 'gemini', 'kimi', 'key:deepseek']
export const MORE: SourceId[] = ['key:minimax', 'key:qwen', 'key:zai', 'copilot', 'key:openrouter']
export const LOCALS: SourceId[] = LOCAL_SERVERS.map((s) => s.id)

const LOGINS: Record<LoginId, { name: string; mark: BrandMark }> = {
  chatgpt: { name: 'ChatGPT', mark: 'openai' },
  claude: { name: 'Claude', mark: 'claude' },
  gemini: { name: 'Google AI', mark: 'gemini' },
  kimi: { name: 'Kimi', mark: 'kimi' },
  copilot: { name: 'GitHub Copilot', mark: 'github' }
}
const isLogin = (id: string): id is LoginId => id in LOGINS
export const keyMaker = (id: SourceId): ApiKeyProvider | undefined => (id.startsWith('key:') ? apiKeyProvider(id.slice(4))?.id : undefined)
export const loginOf = (id: SourceId): LoginId | undefined => (isLogin(id) ? id : undefined)
export const localOf = (id: SourceId): LocalServerId | undefined => localServer(id)?.id
export const isSource = (v: unknown): v is SourceId => typeof v === 'string' && (isLogin(v) || v === 'server' || !!localServer(v) || !!keyMaker(v as SourceId))

/** Its name and mark. A key whose maker also has a login row says that it is a key. */
export function sourceLook(id: SourceId): { name: string; mark: BrandMark | null } {
  if (isLogin(id)) return LOGINS[id]
  const maker = keyMaker(id)
  if (maker) return { name: MAIN.includes(id) || MORE.includes(id) ? keyMakerName(maker) : `${keyMakerName(maker)} key`, mark: providerMark(maker) }
  const local = localServer(id)
  return local ? { name: local.label, mark: local.id === 'ollama' ? 'ollama' : null } : { name: 'Your server', mark: null }
}

export function isConnected(b: BrainSetup | null, id: SourceId): boolean {
  if (!b) return false
  if (id === 'claude') return claudeReady(b) && b.gitBash && (!b.claude.authMethod || b.claude.authMethod === 'claude.ai')
  if (isLogin(id)) return subscriptionReady(b.subscriptions, id as Exclude<LoginId, 'claude'>)
  const local = localOf(id)
  if (local) return localReady(b.local?.[local])
  const maker = keyMaker(id)
  if (maker) return b.keys.some((k) => (makerPlan(k)?.maker ?? k) === maker)
  return !!b.custom
}

export function connectedSources(b: BrainSetup | null): SourceId[] {
  const keys = (b?.keys ?? []).map((k) => makerPlan(k)?.maker ?? k).filter((k) => !!apiKeyProvider(k)).map((k) => `key:${k}` as SourceId)
  return [...new Set<SourceId>([...MAIN, ...MORE, ...keys, ...LOCALS, 'server'])].filter((id) => isConnected(b, id))
}

/** Which of them a model runs on. */
export function sourceOfModel(brain: BrainId, model: string): SourceId | undefined {
  if (brain === 'claude') return 'claude'
  if (brain === 'cli') return parseSubscriptionModel(model)?.sub
  const p = piModelProvider(model)
  if (p === 'custom') return 'server'
  const maker = p && (makerPlan(p)?.maker ?? p)
  return isSource(maker) ? maker : isSource(`key:${maker}`) ? (`key:${maker}` as SourceId) : undefined
}

/** Tinihero stops using it. Nothing is signed out; a found key is only offered again. */
export async function stopUsing(ctl: ReturnType<typeof useController>, id: SourceId): Promise<void> {
  const { host, brains, state } = ctl
  const maker = keyMaker(id)
  if (maker) {
    for (const slot of [planOfMaker(maker)?.id, maker]) if (slot && brains?.keys.includes(slot)) await host.removeApiKey?.(slot)
    // Its key may still lie on this computer.
    await lookForKeys(host)
  } else if (id === 'server') {
    const next = { ...state.settings, brains: { ...state.settings.brains, custom: null } }
    ctl.dispatch({ type: 'settings/set', settings: next })
    await host.saveSettings?.(next)
    await ctl.refreshBrains()
  } else await host.useAi?.(id as LoginId | LocalServerId, false)
}

/* ------------------------------------------------------------------ the scan */

/** No row waits longer than this for its program: then it offers its button, and a late answer still counts. */
export const SCAN_LIMIT_MS = 8000
const SCANS: ScanSource[] = ['claude', ...SUBSCRIPTIONS.filter((s) => s.available).map((s) => s.id), 'local']
/** Coming back to the window looks again, but not on every click between two windows. */
const AGAIN_MS = 1500

interface ScanState { looking: ReadonlySet<ScanSource | 'keys'>; keys: ReadonlySet<ApiKeyProvider> }
let scan: ScanState = { looking: new Set([...SCANS, 'keys']), keys: new Set() }
let last = 0
let running = 0
const listeners = new Set<() => void>()
const put = (next: Partial<ScanState>) => {
  scan = { ...scan, ...next }
  for (const l of listeners) l()
}
const answered = (what: ScanSource | 'keys') => {
  if (scan.looking.has(what)) put({ looking: new Set([...scan.looking].filter((x) => x !== what)) })
}
const within = (p: Promise<unknown>): Promise<unknown> => Promise.race([p.catch(() => undefined), new Promise((done) => setTimeout(done, SCAN_LIMIT_MS))])

async function lookForKeys(host: HostBridge): Promise<void> {
  const found: FoundApiKey[] = await host.foundApiKeys?.().catch(() => []) ?? []
  put({ keys: new Set(found.map((k) => k.provider)) })
}

/** Everything at the same time; each answers for itself. */
export async function runScan(host: HostBridge): Promise<void> {
  if (running || Date.now() - last < AGAIN_MS) return
  last = Date.now()
  running++
  try {
    await Promise.all([
      ...SCANS.map((what) => within(host.scanAi?.(what) ?? Promise.resolve()).then(() => answered(what))),
      within(lookForKeys(host)).then(() => answered('keys'))
    ])
  } finally {
    running--
  }
}

/** Tests: as on a fresh start. */
export function resetScan(): void {
  scan = { looking: new Set([...SCANS, 'keys']), keys: new Set() }
  last = running = 0
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

/** Looks now, and again whenever the window comes back to the front (somebody just logged in, or started Ollama). */
export function useScan(): ScanState {
  const { host } = useController()
  useEffect(() => {
    const look = () => void runScan(host)
    look()
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [host])
  return useSyncExternalStore(subscribe, () => scan)
}
export const useScanState = (): ScanState => useSyncExternalStore(subscribe, () => scan)

export const isLooking = (s: ScanState, id: SourceId): boolean => s.looking.has(loginOf(id) ?? (localOf(id) ? 'local' : 'keys'))
export const keyFound = (s: ScanState, id: SourceId): boolean => { const m = keyMaker(id); return !!m && s.keys.has(m) }
/** Keys already on this computer: offered, never used by themselves. */
export const foundKeys = (s: ScanState): SourceId[] => API_KEY_PROVIDERS.filter((p) => s.keys.has(p.id)).map((p) => `key:${p.id}` as SourceId)

const WORDS: [SourceId, RegExp][] = [
  ['chatgpt', /\bchat ?gpt\b|\bopen ?ai\b|\bcodex\b/i], ['claude', /\bclaude\b|\banthropic\b/i], ['gemini', /\bgemini\b|\bgoogle ai\b/i],
  ['kimi', /\bkimi\b|\bmoonshot\b/i], ['key:deepseek', /\bdeep ?seek\b/i], ['key:minimax', /\bmini ?max\b/i], ['key:qwen', /\bqwen\b/i],
  ['key:zai', /\bglm\b|\bz\.ai\b/i], ['copilot', /\bcopilot\b/i], ['key:openrouter', /\bopen ?router\b/i], ['ollama', /\bollama\b/i], ['lmstudio', /\blm ?studio\b/i]
]
/** The AIs a text names. */
export const namedIn = (text: string): SourceId[] => WORDS.filter(([, re]) => re.test(text)).map(([id]) => id)
