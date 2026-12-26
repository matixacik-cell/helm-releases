/**
 * Connectors (MCP servers), on Skills > MCP and the composer's + menu: the ones Helm
 * added (Browse, Add custom), and the ones the user already set up for Claude Code,
 * each switched on or off. Helm only ever READS Claude Code's config, and settings only
 * store enabled names and project fingerprints. The renderer never sees a definition or a secret: only
 * `ConnectorInfo`, whose text is masked in main. Pure data.
 */
import type { MarketAuth, MarketEntry, MarketKey, ProgramRunner, RegistrySnapshot } from './mcp-market'

/** helm = added in Helm (its own private store), user = ~/.claude.json, project = the open folder's .mcp.json. */
export type ConnectorScope = 'helm' | 'user' | 'project'
export type ConnectorKind = 'local' | 'remote'
export type ConnectorBrand =
  | 'figma' | 'roblox' | 'blender' | '21st' | 'github'
  | 'notion' | 'linear' | 'supabase' | 'vercel' | 'sentry' | 'stripe' | 'atlassian' | 'cloudflare' | 'brave' | 'context7'

/** A connector as main refers to it. `dir` is the folder of a project-scope one. */
export interface ConnectorRef {
  scope: ConnectorScope
  name: string
  dir?: string
  /** Project only. The definition shown when the user clicked Check or switched it on. */
  fingerprint?: string
}

export interface ConnectorCheck {
  /** ready = it answered and listed its tools; reachable = a remote server answered, tools unknown. */
  state: 'ready' | 'reachable' | 'failed'
  tools: number | null
  /** A fixed plain-English line, never text taken from the server or the config. */
  detail: string
  ms: number
}

export interface ConnectorInfo extends Pick<ConnectorRef, 'scope' | 'name' | 'fingerprint'> {
  kind: ConnectorKind
  /** Masked: what it runs, or the host it talks to. */
  detail: string
  /** How many env values and headers it carries (their values never leave main). */
  hiddenValues: number
  brand: ConnectorBrand | null
  /** `${VAR}` references Helm's clean environment cannot fill: it stays out of chats until they exist. */
  missingVars: string[]
  /** The last check this launch. null = not checked yet. */
  check: ConnectorCheck | null
  /** Helm-added ones only. */
  helm?: HelmConnectorInfo
}

/** What the screen may know about a connector Helm added. Never a value. */
export interface HelmConnectorInfo {
  title: string
  /** The market entry it came from (null = added by hand). */
  marketId: string | null
  version: string | null
  auth: Exclude<MarketAuth, 'auto'>
  /** oauth/gh/key: is there a way in right now? gh = the gh program answered, or a token was pasted. */
  signedIn: boolean
  /** gh: which way it gets in. */
  via?: 'gh' | 'token' | null
  /** A program it runs that is not on this computer (Helm never installs it). */
  missing: ProgramRunner | null
  /** Names of the private values it holds (never the values). */
  keyNames: string[]
}

export interface ConnectorList {
  helm: ConnectorInfo[]
  user: ConnectorInfo[]
  project: ConnectorInfo[]
  /** The folder `project` came from. */
  dir: string | null
  /** The file Helm could not read, if any (a fixed name, never its contents). */
  problem: '~/.claude.json' | '.mcp.json' | null
}

/** Definitions stay in the config. Only their fingerprints are saved with the project switches. */
export interface ConnectorSettings {
  /** Names of Helm-added connectors that are on. */
  helm: string[]
  /** Names on at user scope. */
  user: string[]
  /**
   * Names on per folder. Separate from `user` on purpose: a repo's .mcp.json must not
   * inherit a switch turned on for a user-scope server of the same name.
   */
  projects: Record<string, string[]>
  /** Folder -> enabled name -> fingerprint. Absent on older installations until first startup. */
  projectPins?: Record<string, Record<string, string>>
}

export const DEFAULT_CONNECTORS: ConnectorSettings = { helm: [], user: [], projects: {} }

/** What one chat runs with. */
export interface ConnectorSelection {
  /** Older saved selections have no `helm`: read it as `?? []`. */
  helm?: string[]
  user: string[]
  project: string[]
  /** Keep an already running chat on the definition it started with. */
  projectPins?: Record<string, string>
}

export const EMPTY_SELECTION: ConnectorSelection = { helm: [], user: [], project: [] }

const MAX_PROJECTS = 200

const names = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 200))] : [])
const isAbsolute = (p: string) => p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\')

export function normalizeConnectors(raw: unknown): ConnectorSettings {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const projects: Record<string, string[]> = {}
  const given = typeof r.projects === 'object' && r.projects !== null && !Array.isArray(r.projects) ? (r.projects as Record<string, unknown>) : {}
  for (const [dir, list] of Object.entries(given).slice(0, MAX_PROJECTS)) {
    const on = names(list)
    if (isAbsolute(dir) && dir.length < 1000 && on.length) projects[dir] = on
  }
  const settings = { helm: names(r.helm), user: names(r.user), projects }
  if (r.projectPins === undefined || !Object.keys(projects).length) return settings
  const pins = r.projectPins as Record<string, Record<string, unknown>> | null
  const projectPins: NonNullable<ConnectorSettings['projectPins']> = {}
  for (const [dir, on] of Object.entries(projects)) {
    projectPins[dir] = Object.fromEntries(on.flatMap((name) => {
      const pin = pins?.[dir]?.[name]
      return typeof pin === 'string' && /^[a-f0-9]{64}$/.test(pin) ? [[name, pin]] : []
    }))
  }
  return { ...settings, projectPins }
}

/** Which connectors a new chat in this folder gets. Pass the current folder rows to exclude changed definitions. */
export function connectorSelection(s: ConnectorSettings, dir?: string | null, rows?: readonly { name: string; fingerprint?: string }[]): ConnectorSelection {
  const selection: ConnectorSelection = { helm: [...s.helm], user: [...s.user], project: [] }
  if (!dir) return selection
  const pins = s.projectPins?.[dir]
  if (!pins) return selection
  const approved: [string, string][] = []
  for (const name of s.projects[dir] ?? []) {
    const pin = pins[name]
    if (typeof pin !== 'string' || (rows && !rows.some((c) => c.name === name && c.fingerprint === pin))) continue
    selection.project.push(name)
    approved.push([name, pin])
  }
  if (approved.length) selection.projectPins = Object.fromEntries(approved)
  return selection
}

export function selectionSize(sel: ConnectorSelection): number {
  return (sel.helm?.length ?? 0) + sel.user.length + sel.project.length
}

export function sameSelection(a: ConnectorSelection, b: ConnectorSelection): boolean {
  const key = (s: ConnectorSelection) => JSON.stringify([
    [...(s.helm ?? [])].sort(),
    [...s.user].sort(),
    [...s.project].sort().map((name) => [name, s.projectPins?.[name]])
  ])
  return key(a) === key(b)
}

type SwitchRef = Pick<ConnectorRef, 'scope' | 'name' | 'fingerprint'>

export function projectChanged(s: ConnectorSettings, c: SwitchRef, dir?: string | null): boolean {
  return c.scope === 'project' && !!dir && !!s.projects[dir]?.includes(c.name) &&
    (!c.fingerprint || s.projectPins?.[dir]?.[c.name] !== c.fingerprint)
}

export function isConnectorOn(s: ConnectorSettings, c: SwitchRef, dir?: string | null): boolean {
  if (c.scope === 'helm') return s.helm.includes(c.name)
  if (c.scope === 'user') return s.user.includes(c.name)
  return !!dir && !!s.projects[dir]?.includes(c.name) && !projectChanged(s, c, dir)
}

export function setConnectorOn(s: ConnectorSettings, c: SwitchRef, dir: string | null | undefined, on: boolean): ConnectorSettings {
  const flip = (list: readonly string[]) => (on ? [...new Set([...list, c.name])] : list.filter((n) => n !== c.name))
  if (c.scope === 'helm') return { ...s, helm: flip(s.helm) }
  if (c.scope === 'user') return { ...s, user: flip(s.user) }
  if (!dir || (on && !c.fingerprint)) return s
  const projects = { ...s.projects }
  const projectPins = { ...s.projectPins }
  const next = flip(projects[dir] ?? [])
  if (next.length) {
    projects[dir] = next
    const pins = { ...projectPins[dir] }
    if (!on) delete pins[c.name]
    projectPins[dir] = on && c.fingerprint ? { ...pins, [c.name]: c.fingerprint } : pins
  } else {
    delete projects[dir]
    delete projectPins[dir]
  }
  return { ...s, projects, projectPins }
}

const MARKED: readonly ConnectorBrand[] = ['figma', 'roblox', 'blender', '21st', 'github', 'notion', 'linear', 'supabase', 'vercel', 'sentry', 'stripe', 'atlassian', 'cloudflare', 'brave', 'context7']
/** A brand Helm has a mark for (features/connectors/marks.ts), else null. */
export function markedBrand(brand: string | null | undefined): ConnectorBrand | null {
  return MARKED.includes(brand as ConnectorBrand) ? (brand as ConnectorBrand) : null
}

/** A brand mark for the obvious ones (the word in its name or in what it runs). */
export function connectorBrand(name: string, detail: string): ConnectorBrand | null {
  const hay = `${name} ${detail}`.toLowerCase()
  if (hay.includes('figma')) return 'figma'
  if (hay.includes('roblox')) return 'roblox'
  if (hay.includes('blender')) return 'blender'
  if (hay.includes('21st')) return '21st'
  if (hay.includes('github')) return 'github'
  return null
}

/** The connectors that count as on for this list, and what they add to a chat's start. */
export function connectorTotals(list: Pick<ConnectorList, 'user' | 'project' | 'dir'> & { helm?: ConnectorInfo[] } | null, s: ConnectorSettings): { on: number; tools: number; unknown: number } {
  let on = 0
  let tools = 0
  let unknown = 0
  for (const c of [...(list?.helm ?? []), ...(list?.user ?? []), ...(list?.project ?? [])]) {
    if (!isConnectorOn(s, c, list?.dir)) continue
    on++
    if (c.check?.tools != null) tools += c.check.tools
    else unknown++
  }
  return { on, tools, unknown }
}

/** "+12 tools" (null = not known yet). */
export function toolsLabel(tools: number | null | undefined): string | null {
  return tools == null ? null : `+${tools} tool${tools === 1 ? '' : 's'}`
}

export const CONNECTORS_IPC = {
  /** invoke(dir | null) -> ConnectorList */
  list: 'helm:connectors:list',
  /** invoke(ConnectorRef) -> ConnectorCheck | null */
  check: 'helm:connectors:check',
  /** invoke(chatId) -> { started }: what this chat is running with (null = not started yet) */
  chatState: 'helm:connectors:chat-state',
  /** invoke(chatId) -> boolean: its next message runs with the connectors that are on now */
  restartChat: 'helm:connectors:restart-chat',
  /** invoke() -> MarketView: Featured + the cached registry list + which programs this computer has */
  market: 'helm:connectors:market',
  /** invoke() -> RegistrySnapshot: fetch GitHub's registry again (at most once a day unless the list is empty) */
  refreshRegistry: 'helm:connectors:refresh-registry',
  /** invoke(InstallRequest) -> InstallResult */
  install: 'helm:connectors:install',
  /** invoke(name) -> SignInResult: open the service's sign-in page and wait (minutes) */
  signIn: 'helm:connectors:sign-in',
  /** invoke(name) -> void: stop waiting for a sign-in */
  cancelSignIn: 'helm:connectors:cancel-sign-in',
  /** invoke(name, values) -> boolean: save keys (or a pasted token) for a Helm-added connector */
  setKeys: 'helm:connectors:set-keys',
  /** invoke(name) -> boolean: remove a Helm-added connector and everything private it held */
  remove: 'helm:connectors:remove',
  /** invoke(CustomServer[] | { json }) -> { added: string[], problem } */
  addCustom: 'helm:connectors:add-custom',
  /** invoke(entry id) -> data: URL | null: a registry card's logo, fetched by main */
  icon: 'helm:connectors:icon',
  /** invoke(text) -> ParsedJson: what Paste JSON would add (names and masked details only) */
  parseJson: 'helm:connectors:parse-json'
} as const

/** What the Browse tab shows. */
export interface MarketView {
  featured: MarketEntry[]
  /** Does the gh program answer with a GitHub sign-in (GitHub's card then needs no token)? */
  gh: boolean
  registry: RegistrySnapshot
  /** Which program runners this computer has (Node's npx, uv's uvx, docker). */
  programs: Record<ProgramRunner, boolean>
}

export interface InstallRequest {
  /** A Featured id or `registry:<name>`. Main looks the entry up itself: the screen never sends a definition. */
  id: string
  /** Keys typed on the card, by MarketKey name. */
  keys?: Record<string, string>
}

export type InstallResult =
  | { ok: true; name: string; signIn: boolean }
  | { ok: false; reason: 'missing-program'; runner: ProgramRunner }
  | { ok: false; reason: 'needs-keys'; keys: MarketKey[] }
  | { ok: false; reason: 'unknown' | 'failed'; detail: string }

export type SignInResult = { ok: true; detail: string } | { ok: false; detail: string; cancelled?: boolean }

/** One server from Add custom or Paste JSON. Values go straight to main's private file. */
export interface CustomServer {
  name: string
  /** stdio: a command and its arguments. */
  command?: string
  args?: string[]
  /** http: an address. */
  url?: string
  env?: Record<string, string>
  headers?: Record<string, string>
}

export interface ParsedJson {
  servers: { name: string; kind: ConnectorKind; detail: string; hiddenValues: number; taken: boolean }[]
  /** A fixed sentence when the text is not usable. */
  problem: string | null
}

export interface ConnectorsApi {
  list(dir?: string | null): Promise<ConnectorList>
  check(ref: ConnectorRef): Promise<ConnectorCheck | null>
  chatState(chatId: string): Promise<{ started: ConnectorSelection | null }>
  restartChat(chatId: string): Promise<boolean>
  market(): Promise<MarketView>
  refreshRegistry(): Promise<RegistrySnapshot>
  install(req: InstallRequest): Promise<InstallResult>
  signIn(name: string): Promise<SignInResult>
  cancelSignIn(name: string): Promise<void>
  setKeys(name: string, values: Record<string, string>): Promise<boolean>
  remove(name: string): Promise<boolean>
  addCustom(servers: CustomServer[] | { json: string }): Promise<{ added: string[]; problem: string | null }>
  parseJson(text: string): Promise<ParsedJson>
  icon(id: string): Promise<string | null>
}

/**
 * One server as a chat runs it, with every value filled in (fresh sign-in tokens included).
 * `ConnectorService.resolvedServers` returns these: the ONE list Claude's --mcp-config is built
 * from, and what Pi gets. Main only: holds secrets.
 */
export type ResolvedServer =
  | { name: string; scope: ConnectorScope; type: 'stdio'; command: string; args: string[]; env: Record<string, string> }
  | { name: string; scope: ConnectorScope; type: 'http'; url: string; headers: Record<string, string> }
