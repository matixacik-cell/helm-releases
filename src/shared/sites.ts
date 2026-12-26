/**
 * Sites: the web projects Helm finds in the user's workspaces and chat folders, and the
 * dev servers it runs for them. Shared by main (src/main/sites), the preload and
 * the Sites page (src/renderer/src/features/sites).
 */

export type SiteFramework =
  | 'next'
  | 'vite'
  | 'astro'
  | 'nuxt'
  | 'sveltekit'
  | 'remix'
  | 'gatsby'
  | 'cra'
  | 'angular'
  | 'vue-cli'
  | 'parcel'
  | 'node'
  | 'static'

/** The small tag on a card. */
export const FRAMEWORK_LABEL: Record<SiteFramework, string> = {
  next: 'Next.js',
  vite: 'Vite',
  astro: 'Astro',
  nuxt: 'Nuxt',
  sveltekit: 'SvelteKit',
  remix: 'Remix',
  gatsby: 'Gatsby',
  cra: 'Create React App',
  angular: 'Angular',
  'vue-cli': 'Vue CLI',
  parcel: 'Parcel',
  node: 'Node',
  static: 'HTML'
}

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun'

/** A web project found on disk. `id` is stable for a folder (its path). */
export interface SiteInfo {
  id: string
  /** Absolute folder path. */
  dir: string
  /** package.json "name", else the folder name. */
  name: string
  framework: SiteFramework
  /** The package.json script Helm runs ("dev" or "start"); none for plain HTML. */
  script?: string
  packageManager?: PackageManager
  /** node_modules is missing: Start installs first. */
  needsInstall?: boolean
  /** A small data: URL (favicon / app icon), or null. */
  favicon: string | null
  /** The workspace or chat folder it was found in (for "Found in ..."). */
  root: string
  /** When a file of the project last changed (ms). */
  updatedAt?: number
}

/** A small picture of a site's own page, as a data: URL. */
export interface SitePicture {
  id: string
  src: string
}

export type SiteStatus = 'stopped' | 'installing' | 'starting' | 'running' | 'failed'

/** A dev server's live state. One per site id. */
export interface SiteRun {
  id: string
  status: SiteStatus
  port?: number
  /** http://localhost:PORT/ */
  url?: string
  /** http://<wifi address>:PORT/ when it runs for the phone (0.0.0.0). */
  lanUrl?: string
  /** Serving on the Wi-Fi (phone preview) as well as this Mac. */
  phone: boolean
  /** Plain-English reason when it failed. */
  error?: string
  /** Who started it. */
  by: 'user' | 'ai'
  startedAt?: number
}

export interface SiteLogLine {
  /** Monotonic per site, so the log sheet can append only what is new. */
  seq: number
  stream: 'out' | 'err' | 'helm'
  text: string
}

export interface SitesListRequest {
  /** Workspace folders and chat folders to look in. */
  dirs: string[]
}

export interface SiteStartRequest {
  dir: string
  /** Serve on the Wi-Fi address too (phone preview). */
  phone?: boolean
}

/** IPC channels (helm:sites:*). invoke = renderer asks; push = main -> renderer. */
export const SITES_IPC = {
  /** invoke(SitesListRequest) -> SiteInfo[] */
  list: 'helm:sites:list',
  /** invoke() -> SiteRun[] (every site Helm knows a run for) */
  runs: 'helm:sites:runs',
  /** invoke(SiteStartRequest) -> SiteRun */
  start: 'helm:sites:start',
  /** invoke(dir: string) -> void */
  stop: 'helm:sites:stop',
  /** invoke({ dir, since }) -> SiteLogLine[] */
  logs: 'helm:sites:logs',
  /** invoke(dir) -> void (Finder / Explorer) */
  reveal: 'helm:sites:reveal',
  /** invoke(url) -> void (the user's default browser) */
  openExternal: 'helm:sites:open-external',
  /** invoke(dir) -> SitePicture | null (the saved one, at once; a newer one follows as a push) */
  picture: 'helm:sites:picture',
  /** push: SitePicture (just taken) */
  pictureReady: 'helm:sites:picture-ready',
  /** push: SiteRun (any change) */
  event: 'helm:sites:event',
  /** push: { id, lines } new log lines */
  log: 'helm:sites:log'
} as const

/** `window.helm.sites` */
export interface HelmSitesApi {
  list(req: SitesListRequest): Promise<SiteInfo[]>
  runs(): Promise<SiteRun[]>
  start(req: SiteStartRequest): Promise<SiteRun>
  stop(dir: string): Promise<void>
  logs(dir: string, since?: number): Promise<SiteLogLine[]>
  reveal(dir: string): Promise<void>
  openExternal(url: string): Promise<void>
  picture(dir: string): Promise<SitePicture | null>
  onPicture(listener: (picture: SitePicture) => void): () => void
  onRun(listener: (run: SiteRun) => void): () => void
  onLog(listener: (e: { id: string; lines: SiteLogLine[] }) => void): () => void
}

/**
 * What an engine needs to give its AI the sites tools (like BrowserAccess).
 * The token is secret: never log it.
 */
export interface SitesAccess {
  url: string
  token: string
  /** Folder holding helm-sites and helm-sites-mcp. */
  binDir: string
  /** Node runtime for the tools (Helm's Electron as Node). */
  nodePath: string
}

/** Site ids are their folder path: same folder = same site everywhere. */
export function siteId(dir: string): string {
  return dir
}
