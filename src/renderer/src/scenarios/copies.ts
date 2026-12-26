/**
 * Screenshot scenarios for Own copy: FakeEngine chats plus a made-up copy, through
 * the `setCopiesApi` seam. Nothing real is created or merged.
 */
import type { BringBackPreview, CopyInfo, HelmCopiesApi } from '@shared/copies'
import type { FileChange } from '@shared/engine'
import { setCopiesApi, setDraftCopy } from '../features/copies/api'
import type { Scenario } from './index'

export const COPIES_SCENARIOS = ['copies-chip', 'copies-menu', 'copies-waiting', 'copies-preview', 'copies-conflict', 'copies-dirty', 'copies-unresolved', 'copies-done', 'copies-settings', 'copies-settings-empty'] as const

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const DAY = 86_400_000
const NOW = Date.now()
const COPY = { id: 'c_demo', cwd: '/Users/you/Helm/worktrees/acme-site-1a2b3c4d/chat-add-a-dark-mode-toggle', branch: 'helm/chat/add-a-dark-mode-toggle' }

const FILES: FileChange[] = [
  { path: 'components/ThemeToggle.tsx', name: 'components/ThemeToggle.tsx', status: 'added', adds: 42, dels: 0 },
  { path: 'app/globals.css', name: 'app/globals.css', status: 'modified', adds: 18, dels: 4 },
  { path: 'app/layout.tsx', name: 'app/layout.tsx', status: 'modified', adds: 6, dels: 1 }
]
const preview = (over: Partial<BringBackPreview>): BringBackPreview => ({ state: 'ready', target: 'main', files: FILES, adds: 66, dels: 5, conflicts: [], dirty: [], ...over })

const info = (over: Partial<CopyInfo>): CopyInfo => ({
  ...COPY,
  chatId: 'c_x',
  chatTitle: 'Add a dark mode toggle to the site',
  repoRoot: '/Users/you/Projects/acme-site',
  repoName: 'acme-site',
  createdAt: NOW - 3 * 3_600_000,
  status: 'not-yet',
  files: 3,
  adds: 66,
  dels: 5,
  target: 'main',
  ...over
})

const LIST: CopyInfo[] = [
  info({ chatId: 'c_x' }),
  info({ id: 'c_b', cwd: '/x/b', branch: 'helm/chat/fix-the-pricing-table', chatTitle: 'Fix the pricing table on phones', chatId: 'c_b', status: 'brought-back', files: 0, adds: 0, dels: 0, createdAt: NOW - 2 * DAY }),
  info({ id: 'c_c', cwd: '/x/c', branch: 'helm/chat/try-a-new-hero', chatTitle: 'Try a new hero section', chatId: 'c_c', status: 'no-changes', files: 0, adds: 0, dels: 0, createdAt: NOW - 6 * DAY }),
  info({ id: 'c_d', cwd: '/x/d', branch: 'helm/chat/import-the-csv-leads', chatTitle: 'Import the CSV leads', chatId: 'c_d', repoRoot: '/Users/you/Projects/lead-engine', repoName: 'lead-engine', createdAt: NOW - 45 * 60_000 })
]

function fakeApi(one: CopyInfo | null, p: BringBackPreview, list: CopyInfo[] = LIST): HelmCopiesApi {
  return {
    list: async () => list,
    get: async () => one,
    size: async (id) => (id === 'c_demo' ? 184_320_000 : id === 'c_b' ? 92_160_000 : 12_400_000),
    create: async () => COPY,
    ensure: async () => ({ ...COPY, recreated: false }),
    preview: async () => p,
    diff: async () => '',
    bringBack: async () => ({ ok: false, ...p }),
    saveEdits: async () => ({ ok: false, ...p }),
    startFix: async () => ({ message: '', files: [] }),
    remove: async () => undefined,
    release: async () => ({ kept: false }),
    onEvent: () => () => undefined
  }
}

type Finished = (ui?: object, flags?: object, backend?: undefined, after?: () => Promise<void>) => () => Promise<Scenario>

export async function buildCopies(name: string, h: { finishedChat: Finished; fullSidebar: () => Promise<Scenario['initialState']> }): Promise<Scenario | null> {
  if (!(COPIES_SCENARIOS as readonly string[]).includes(name)) return null
  if (name === 'copies-settings' || name === 'copies-settings-empty') {
    setCopiesApi(fakeApi(null, preview({}), name === 'copies-settings' ? LIST : []))
    const { localFakeBackend } = await import('../lib/backend')
    return { backend: localFakeBackend(), initialState: { ...(await h.fullSidebar()), settingsPage: 'copies' } }
  }
  if (name === 'copies-chip' || name === 'copies-menu') {
    setCopiesApi(fakeApi(null, preview({}), []))
    setDraftCopy('p_site', name === 'copies-chip')
    const { localFakeBackend } = await import('../lib/backend')
    return {
      backend: localFakeBackend(),
      initialState: { ...(await h.fullSidebar()), activeProjectId: 'p_site' },
      run: async () => {
        await wait(200)
        if (name === 'copies-menu') document.querySelector<HTMLElement>('[data-copy-chip]')?.click()
      }
    }
  }
  const one =
    name === 'copies-done'
      ? info({ status: 'brought-back', files: 0, adds: 0, dels: 0 })
      : name === 'copies-unresolved'
        ? info({ fix: { files: ['app/globals.css'], unresolved: ['app/globals.css'] } })
        : info({})
  const p =
    name === 'copies-conflict'
      ? preview({ state: 'conflict', conflicts: ['app/globals.css'] })
      : name === 'copies-dirty'
        ? preview({ state: 'dirty', dirty: ['app/layout.tsx'] })
        : preview({})
  setCopiesApi(fakeApi(one, p))
  const scenario = await h.finishedChat({}, {}, undefined, async () => {
    await wait(500)
    if (name === 'copies-preview' || name === 'copies-conflict' || name === 'copies-dirty') {
      document.querySelector<HTMLElement>('[data-copy-bring]')?.click()
      await wait(250)
    }
  })()
  const run = scenario.run
  return {
    ...scenario,
    run: async (ctl, latest) => {
      // The chat exists once the first message went out: it is in its own copy from then on.
      const sent = run?.(ctl, latest)
      await wait(50)
      const id = latest().state.selectedChatId
      if (id) ctl.dispatch({ type: 'chat/set-copy', id, copy: COPY })
      await sent
      await wait(50)
    }
  }
}
