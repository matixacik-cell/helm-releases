/**
 * The Codex layout (Settings > Appearance > Layout = Codex), moment by moment
 * (1020x820, `--scale=2`):
 *   codex-layout-home   the new-chat screen: rail, sidebar with dots, projects, Recents
 *   codex-layout-chat   an open chat, its row selected in Recents
 *   codex-layout-hover  the Recents hover card
 * `npm run shots -- codex-layout-home codex-layout-home--light --sizes=1020x820 --scale=2`
 */
import { localFakeBackend } from '../lib/backend'
import type { AppState } from '../state/store'
import type { Chat } from '../types'
import type { Scenario } from './index'
import { DARK_MODE_ASK, DARK_MODE_CHANGES, fixtureChat, RICH_SCRIPT } from './fixtures'

export const CODEX_LAYOUT_SCENARIOS = [
  'codex-layout-home',
  'codex-layout-chat',
  'codex-layout-hover',
  'codex-layout-search',
  'codex-layout-plus',
  'codex-layout-access',
  'codex-layout-model',
  'codex-layout-where',
  'codex-layout-project',
  'codex-layout-chat-menu',
  'codex-layout-review',
  'codex-layout-changes', // the side panel's Changes, with the turn's Undo (no card in the chat)
  'codex-layout-profile-menu',
  'codex-layout-usage-menu',
  'codex-layout-dots',
  'codex-layout-settings-general',
  'codex-layout-settings-appearance',
  'codex-layout-settings-profile' // 16 / 17
] as const

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Folder-less chats like the user's real Recents: a few unread answers among them. */
const RECENTS: { title: string; unread?: boolean }[] = [
  { title: 'Plan the egg game launch' },
  { title: 'Rename my holiday photos by date', unread: true },
  { title: 'Make a landing page for a bakery' },
  { title: 'Write a polite email to the landlord', unread: true },
  { title: 'Find a cheap flight to Vienna in March', unread: true },
  { title: 'Summarise this PDF in plain English' },
  { title: 'Fix the lead engine crash on empty rows' },
  { title: 'Draw a thumbnail for the snipe game', unread: true },
  { title: 'What is a webhook?' },
  { title: 'Check my GitHub access' },
  { title: 'Turn my notes into a to-do list', unread: true },
  { title: 'Hello.' }
]

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

async function recents(): Promise<Chat[]> {
  const now = Date.now()
  return Promise.all(
    RECENTS.map(async (r, i) => {
      const c = await fixtureChat(
        { id: `c_r${i}`, projectId: null, dir: `/Users/you/Helm/Chats/2026-12-0${(i % 4) + 1}/${slug(r.title)}`, title: r.title, needsYou: !!r.unread },
        r.title,
        { script: [{ do: 'text', text: `Sure. Here is what I found for “${r.title}”: three options, the first one is the cheapest and quickest to try.` }, { do: 'message-done' }] }
      )
      // Newest first, a few minutes apart.
      return { ...c, createdAt: now - (i + 2) * 9 * 60_000, updatedAt: now - (i + 1) * 9 * 60_000 }
    })
  )
}

export async function buildCodexLayout(name: string, o: { fullSidebar: () => Promise<AppState> }): Promise<Scenario | null> {
  if (!(CODEX_LAYOUT_SCENARIOS as readonly string[]).includes(name)) return null
  const base = await o.fullSidebar()
  const extra = await recents()
  const chats: Record<string, Chat> = { ...Object.fromEntries(extra.map((c) => [c.id, c])) }
  // The user's projects folded.
  const projects = base.projects.map((p) => ({ ...p, collapsed: true }))
  const initialState: AppState = {
    ...base,
    chats: { ...base.chats, ...chats },
    projects,
    activeProjectId: null,
    selectedChatId: null,
    settings: { ...base.settings, appearance: { ...base.settings.appearance, layout: 'codex' }, profile: { ...base.settings.profile, name: 'Morgan' } }
  }
  const click = async (sel: string) => {
    await wait(300)
    document.querySelector<HTMLElement>(sel)?.click()
    await wait(500)
  }
  if (name.startsWith('codex-layout-settings-')) {
    return { backend: localFakeBackend(), initialState: { ...initialState, settingsPage: name.slice('codex-layout-settings-'.length) as AppState['settingsPage'] } }
  }
  if (name === 'codex-layout-chat-menu') {
    return {
      backend: localFakeBackend({ script: RICH_SCRIPT, changes: DARK_MODE_CHANGES }),
      initialState,
      run: async (ctl) => {
        await ctl.send(DARK_MODE_ASK)
        await click('[data-codex-topbar] button[aria-label="Task options"]')
      }
    }
  }
  if (name === 'codex-layout-changes' || name === 'codex-layout-review') {
    return {
      backend: localFakeBackend({ script: RICH_SCRIPT, changes: DARK_MODE_CHANGES }),
      initialState,
      run: async (ctl, latest) => {
        await ctl.send(DARK_MODE_ASK)
        await wait(400)
        const chat = latest().selectedChat
        const turn = chat?.timeline.findLast((i) => i.kind === 'changes')
        latest().setUi({ panel: 'changes', changesTurn: name === 'codex-layout-review' ? null : turn?.id ?? null })
        await wait(600)
        if (name === 'codex-layout-changes') await click('[data-changes-diff] [data-undo-turn]')
      }
    }
  }
  if (name === 'codex-layout-dots') {
    return { backend: localFakeBackend(), initialState, run: async () => {
      await click('[data-mode-switch="code"]')
      await wait(500)
    } }
  }
  const home: Record<string, (ctl: import('../state/controller').Controller) => Promise<void>> = {
    'codex-layout-search': async (ctl) => {
      ctl.setUi({ sidebarMode: 'search', query: '' })
      await wait(500)
    },
    'codex-layout-plus': () => click('[data-composer] button[aria-label="Add"]'),
    'codex-layout-access': () => click('[data-composer] button[aria-label^="Access:"]'),
    'codex-layout-model': () => click('[data-composer] button[aria-label^="Brain:"]'),
    'codex-layout-where': () => click('[data-location-shelf] button[aria-haspopup]'),
    'codex-layout-project': () => click('[data-location-shelf] button[aria-label="Choose project"]'),
    'codex-layout-profile-menu': () => click('[data-rail] [data-sidebar-footer]'),
    'codex-layout-usage-menu': () => click('[data-rail] [data-rail-usage]')
  }
  if (home[name]) return { backend: localFakeBackend(), initialState, run: home[name] }
  if (name === 'codex-layout-chat') {
    return {
      backend: localFakeBackend({ script: RICH_SCRIPT, changes: DARK_MODE_CHANGES }),
      // A chat without a project, so its row is the selected one in Recents.
      initialState,
      run: async (ctl) => {
        await ctl.send(DARK_MODE_ASK)
        await wait(300)
      }
    }
  }
  return {
    backend: localFakeBackend(),
    initialState,
    run: async () => {
      await wait(400)
      if (name === 'codex-layout-hover') {
        const row = document.querySelector<HTMLElement>('[data-chat-row="c_r3"]')
        row?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
        // React's onMouseEnter listens for mouseover/mouseout pairs on the root.
        row?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
        await wait(1000)
      }
    }
  }
}
