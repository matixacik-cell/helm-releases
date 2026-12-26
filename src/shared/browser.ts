/**
 * Built-in browser: the contract between main, preload and the renderer.
 *
 * Pure types + constants, no imports, so the renderer, the preload and the main
 * process can all import it.
 */

/** IPC channel names. invoke = renderer asks, main answers. send = fire and forget. push = main -> renderer. */
export const BROWSER_IPC = {
  /** invoke({chatId, bounds}) -> BrowserState. Panel is open: create/attach this chat's view at these bounds. */
  show: 'helm:browser:show',
  /** send({chatId, bounds}). Panel moved or resized. Cheap; call as often as the rect changes. */
  bounds: 'helm:browser:bounds',
  /** invoke(chatId) -> void. Panel closed (or covered by a menu): hide the view, keep the page. */
  hide: 'helm:browser:hide',
  /** invoke({chatId, input}) -> BrowserState. Address bar submit ("localhost:3000", a URL or search words). */
  navigate: 'helm:browser:navigate',
  /** invoke({chatId, action}) -> BrowserState. Toolbar buttons. */
  action: 'helm:browser:action',
  /** invoke(chatId) -> BrowserState. Current state (e.g. when the panel mounts). */
  state: 'helm:browser:state',
  /** invoke(chatId) -> void. Chat deleted: destroy its view. */
  dispose: 'helm:browser:dispose',
  /** push: BrowserState, whenever anything about a chat's page changes. */
  event: 'helm:browser:event',
  /** invoke({chatId, on}) -> boolean. The panel's "Annotate" toggle (see src/main/browser/annotate.ts). */
  annotate: 'helm:browser:annotate',
  /** push: Annotation (src/shared/annotate.ts), when the user adds a comment on an element. */
  annotation: 'helm:browser:annotation',
  /** push: {chatId, on, forAi}. Annotate went on or off in main (forAi: Helm closed it because the AI starts using the page). */
  annotateState: 'helm:browser:annotate-state'
} as const

export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export type BrowserAction = 'back' | 'forward' | 'reload' | 'stop'

export interface BrowserPageError {
  /** Chromium net error code, e.g. -102 (connection refused). */
  code: number
  /** Chromium's short name, e.g. "ERR_CONNECTION_REFUSED". */
  description: string
  url: string
}

export interface BlockedDownload {
  filename: string
  url: string
  /** ms since epoch */
  at: number
}

export interface BrowserState {
  chatId: string
  /** '' before the first page. */
  url: string
  title: string
  /** data: URL (main fetches it, the renderer CSP only allows data: images). */
  favicon: string | null
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** true while the AI is driving this chat's browser (stays on ~3 s after its last command). */
  aiActive: boolean
  /** Set when the main page failed to load; the view is hidden so the panel can explain. */
  error: BrowserPageError | null
  /** Last download the browser refused (downloads are blocked). */
  blockedDownload: BlockedDownload | null
}

/** `window.helm.browser` (built by `createBrowserPreloadApi` in src/main/browser/preload-api.ts). */
export interface HelmBrowserApi {
  show(chatId: string, bounds: BrowserBounds): Promise<BrowserState>
  setBounds(chatId: string, bounds: BrowserBounds): void
  hide(chatId: string): Promise<void>
  navigate(chatId: string, input: string): Promise<BrowserState>
  action(chatId: string, action: BrowserAction): Promise<BrowserState>
  state(chatId: string): Promise<BrowserState>
  dispose(chatId: string): Promise<void>
  /** Subscribe to state changes of every chat's browser. Returns an unsubscribe function. */
  onState(listener: (state: BrowserState) => void): () => void
  /** Annotate mode on/off for a chat's page; resolves to the new state. (Optional: test doubles may leave it out.) */
  annotate?(chatId: string, on: boolean): Promise<boolean>
  /** Subscribe to annotations the user adds in any chat's page. */
  onAnnotation?(listener: (annotation: import('./annotate').Annotation) => void): () => void
  /** Subscribe to Annotate going on or off in main (so the toggle follows when Helm closed it for the AI). */
  onAnnotateState?(listener: (state: { chatId: string; on: boolean; forAi: boolean }) => void): () => void
}

export function emptyBrowserState(chatId: string): BrowserState {
  return {
    chatId,
    url: '',
    title: '',
    favicon: null,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    aiActive: false,
    error: null,
    blockedDownload: null
  }
}

/**
 * What an engine needs to give its AI the browser (built by startBrowser() in main,
 * handed to engines through StartChatOptions.browser). The token is secret: never log it.
 */
export interface BrowserAccess {
  /** From ControlServer.start(), e.g. http://127.0.0.1:52336 */
  url: string
  token: string
  /** Folder holding helm-browser and helm-browser-mcp. */
  binDir: string
  /** Absolute path of a Node runtime; Helm passes process.execPath (Electron runs as Node for the tools). */
  nodePath: string
  /** The dots computer: its AI may hand its computer to the user (browser_needs_you, src/runner/computer/). */
  handoff?: boolean
  /** Private tool server for a Dot. Keep the desktop browser out of its tool list. */
  dot?: { browser: boolean; terminal: boolean; desktop?: boolean }
  socket?: string
  /** "Control your Chrome" is on: the tools drive the user's own Chrome (src/main/chrome), not the panel. */
  chrome?: boolean
}
