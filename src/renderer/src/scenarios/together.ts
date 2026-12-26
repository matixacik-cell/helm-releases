/**
 * Screenshot scenarios for Work together, on the renderer's fake bridge (features/together/fake.ts):
 *   npm run shots -- together-page-shared together-page-people-only older-chat [--light]
 */
import { localFakeBackend } from '../lib/backend'
import type { AppState } from '../state/store'
import type { Chat } from '../types'
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { AvatarHoverStage, AvatarMotionStage, AvatarShapesSheet } from '../features/together/AvatarShapesSheet'
import { setTogetherApi } from '../features/together/api'
import { fakeTogetherApi } from '../features/together/fake'
import { fakeSharedProjects, fakeTogetherPeople, FAKE_APP_DIR, FAKE_APP_REPO, FAKE_GIT_DIR } from '@shared/together-fake'
import { encodeShareCode } from '@shared/together-code'
import { heldSentence, type SharedProject } from '@shared/together'
import type { Scenario } from './index'

export const TOGETHER_SCENARIOS = [
  'together-empty',
  'together-conflict',
  'together-chat',
  'together-held',
  'together-held-sent',
  'together-stuck',
  'together-chat-held',
  'together-chat-held-sent',
  'together-chat-stuck',
  'together-page-empty',
  'together-page-shared',
  // What an older version saved: a share that never sent files, and a chat with its screenshot and console kinds.
  'together-page-people-only',
  'together-join-older-code',
  'older-chat',
  'older-chat-steps',
  'together-page-offline',
  'together-page-not-set-up',
  'together-profile',
  'together-avatars',
  'together-avatar-motion',
  'together-avatar-hover',
  // Your character with every bot shape: picks made in the dialog, then saved.
  'character-picker',
  'character-picker-flower',
  'character-picker-star',
  'character-saved'
] as const

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** A chat as an older version saved it: an intent, a screenshot and console lines this version no longer makes. */
function olderChat(now: number): Chat {
  const t = now - 6 * 60_000
  return {
    id: 'c_older',
    projectId: null,
    dir: '/Users/you/Helm/Chats/2026-11-07/boss-fight',
    title: 'Make the boss slower',
    brain: 'claude',
    access: 'full',
    running: false,
    needsYou: false,
    createdAt: t,
    updatedAt: now - 60_000,
    timeline: [
      { kind: 'user', id: 'u1', text: 'The volcano boss is way too fast, make it slower and check nothing breaks', intent: 'roblox' as never, at: t },
      {
        kind: 'tools',
        id: 't1',
        startedAt: t + 2000,
        endedAt: t + 58_000,
        steps: [
          { id: 's1', kind: 'read', title: 'Read the Boss script', status: 'ok' },
          { id: 's2', kind: 'edit', title: 'Lower the boss walk speed from 24 to 14', status: 'ok' },
          { id: 's3', kind: 'other', title: 'Took a screenshot', status: 'ok' }
        ]
      },
      { kind: 'roblox-console', id: 'k1', lines: [{ at: now - 90_000, kind: 'output', text: 'Boss spawned' }, { at: now - 89_000, kind: 'error', text: 'ServerScriptService.Server.Boss:42: attempt to index nil' }] },
      { kind: 'text', id: 'x1', text: 'The boss now walks at 14 instead of 24. The play-test found one error in `Boss:42` (the boss looked for a player before one joined); I fixed it and played again: no errors left.', done: true },
      { kind: 'roblox-shot', id: 'sh1', path: '/Users/you/Library/Application Support/Helm/roblox-shots/one.png', at: now - 70_000 },
      { kind: 'worked', id: 'w1', ms: 58_000 }
    ]
  }
}

export async function buildTogether(name: string, h: { fullSidebar: () => Promise<AppState> }): Promise<Scenario | null> {
  if (!(TOGETHER_SCENARIOS as readonly string[]).includes(name)) return null
  const now = Date.now()
  const state = await h.fullSidebar()
  // The site in the sidebar (acme-site) is the shared one.
  const gitDir = state.projects.find((p) => p.name === 'acme-site')?.path ?? FAKE_GIT_DIR
  const shared = (o: Parameters<typeof fakeSharedProjects>[1] = {}) => fakeSharedProjects(now, { gitDir, ...o })
  setTogetherApi(fakeTogetherApi(shared()))
  state.settings = { ...state.settings, profile: { ...state.settings.profile, avatarPrompted: true } }
  const page = { backend: localFakeBackend(), initialState: { ...state, selectedChatId: null }, initialUi: { page: 'together' as const } }
  // The Together page's rows, with one folder that is not on GitHub yet.
  const pageRows = { ...page, initialState: { ...page.initialState, projects: [...page.initialState.projects, { id: 'p_game', name: 'rescue-animals', path: FAKE_APP_DIR, color: '#6b84ff' }, { id: 'p_notes', name: 'class-notes', path: '/Users/you/Projects/class-notes', color: '#e7a74e' }] } }
  switch (name) {
    case 'together-empty':
      setTogetherApi(fakeTogetherApi([]))
      return { ...page, run: async () => wait(300) }
    case 'together-conflict':
      setTogetherApi(fakeTogetherApi(shared({ gitSync: 'conflict', gitMessage: 'Parker changed the same lines in Hero.tsx' }).reverse()))
      return { ...page, run: async () => wait(400) }
    case 'together-page-empty':
      setTogetherApi(fakeTogetherApi([]))
      return { ...pageRows, run: async () => wait(300) }
    case 'together-page-shared':
      setTogetherApi(fakeTogetherApi(shared().reverse()))
      return { ...pageRows, run: async () => wait(400) }
    case 'together-page-people-only':
      setTogetherApi(fakeTogetherApi(shared().map((p) => (p.workspace === FAKE_APP_DIR ? { ...p, peopleOnly: true as const } : p))))
      return { ...pageRows, run: async () => wait(400) }
    case 'together-join-older-code':
      return {
        ...pageRows,
        run: async () => {
          await wait(300)
          document.querySelector<HTMLElement>('[data-join-open]')?.click()
          await wait(300)
          const box = document.querySelector<HTMLTextAreaElement>('[data-join-sheet] textarea')
          if (!box) return
          const code = encodeShareCode({ repo: FAKE_APP_REPO, branch: 'main', older: { k: 'roblox', p: 1 } }, new Uint8Array(16).fill(7))
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, code)
          box.dispatchEvent(new Event('input', { bubbles: true }))
          await wait(400)
        }
      }
    case 'older-chat':
    case 'older-chat-steps': {
      const chat = olderChat(now)
      return {
        backend: localFakeBackend(),
        initialState: { ...state, chats: { ...state.chats, [chat.id]: chat }, selectedChatId: chat.id },
        run: async () => {
          await wait(400)
          if (name === 'older-chat') return
          document.querySelector<HTMLElement>('[data-worked-toggle]')?.click()
          await wait(400)
        }
      }
    }
    case 'together-page-offline':
      setTogetherApi(fakeTogetherApi([], { channel: 'offline' }))
      return { ...pageRows, run: async () => wait(300) }
    case 'together-page-not-set-up':
      setTogetherApi(fakeTogetherApi([], { channel: 'not-set-up' }))
      return { ...pageRows, run: async () => wait(300) }
    case 'together-profile':
      return {
        ...page,
        initialUi: {},
        initialState: { ...state, selectedChatId: null, settingsPage: 'profile', settings: { ...state.settings, profile: { ...state.settings.profile, name: 'Morgan', avatarColor: 'blue', avatarShape: 'triangle', avatarPrompted: true } } },
        run: async () => {
          await wait(200)
          document.querySelector<HTMLElement>('[data-avatar-edit]')?.click()
          await wait(300)
        }
      }
    case 'character-picker':
    case 'character-picker-flower':
    case 'character-picker-star':
    case 'character-saved': {
      const pick: Record<string, [string, string] | null> = {
        'character-picker': null,
        'character-picker-flower': ['flower', 'lavender'],
        'character-picker-star': ['star4', 'red'],
        'character-saved': ['flower', 'lavender']
      }
      return {
        ...page,
        initialUi: {},
        initialState: { ...state, selectedChatId: null, settingsPage: 'profile', settings: { ...state.settings, profile: { ...state.settings.profile, name: 'Morgan', avatarColor: 'white', avatarPrompted: true } } },
        run: async () => {
          await wait(200)
          document.querySelector<HTMLElement>('[data-avatar-edit]')?.click()
          await wait(250)
          const p = pick[name]
          if (p) {
            document.querySelector<HTMLElement>(`[data-shape-option="${p[0]}"]`)?.click()
            await wait(60)
            document.querySelector<HTMLElement>(`[data-color-option="${p[1]}"]`)?.click()
          }
          await wait(700)
          if (name === 'character-saved') {
            document.querySelector<HTMLElement>('[data-avatar-save]')?.click()
            await wait(600)
          }
        }
      }
    }
    case 'together-avatar-hover':
      return {
        ...page,
        run: async () => {
          await wait(200)
          const host = document.createElement('div')
          document.body.appendChild(host)
          createRoot(host).render(createElement(AvatarHoverStage))
          await wait(200)
        }
      }
    case 'together-avatar-motion':
      return {
        ...page,
        run: async () => {
          await wait(200)
          const host = document.createElement('div')
          document.body.appendChild(host)
          createRoot(host).render(createElement(AvatarMotionStage))
          await wait(150)
        }
      }
    case 'together-avatars':
      return {
        ...page,
        run: async () => {
          await wait(200)
          const host = document.createElement('div')
          document.body.appendChild(host)
          createRoot(host).render(createElement(AvatarShapesSheet))
          await wait(300)
        }
      }
    case 'together-chat':
      return { backend: localFakeBackend(), initialState: { ...state, selectedChatId: 'c_hero' }, run: async () => wait(400) }
    // A share that needs him: new files held for his answer, a flood already saved but not sent, a send that cannot finish.
    case 'together-held':
    case 'together-held-sent':
    case 'together-stuck':
    case 'together-chat-held':
    case 'together-chat-held-sent':
    case 'together-chat-stuck': {
      const kind = name.replace('together-', '').replace('chat-', '')
      const parker = { working: true, activity: 'tidying the pricing page', at: now - 12_000 }
      const sync: SharedProject['sync'] =
        kind === 'held'
          ? { state: 'idle', lastAt: now - 20_000, held: { count: 412, bytes: 96 * 1024 * 1024, where: ['public/renders/'], committed: false } }
          : kind === 'held-sent'
            ? (() => {
                const held = { count: 2263, bytes: 130 * 1024 * 1024, where: ['.taste-skill/chrome-cons/run-3302-mwawtgws/'], committed: true }
                return { state: 'error' as const, lastAt: now - 30 * 3_600_000, message: heldSentence(held), held }
              })()
            : { state: 'error', lastAt: now - 26 * 60_000, message: "Can't send 130 MB to GitHub, so the share is stuck. Parker is not getting your changes. It did not finish in 23 min.", stuck: { bytes: 130 * 1024 * 1024, tries: 2, since: now - 24 * 60_000 } }
      const ps = shared().map((p) => (p.workspace === gitDir ? { ...p, people: fakeTogetherPeople(now, parker), sync } : p))
      if (!name.startsWith('together-chat-')) {
        setTogetherApi(fakeTogetherApi([...ps].reverse()))
        return { ...pageRows, run: async () => wait(400) }
      }
      setTogetherApi(fakeTogetherApi(ps))
      return {
        backend: localFakeBackend(),
        initialState: { ...state, selectedChatId: 'c_hero' },
        run: async () => {
          await wait(400)
          // The pill's card, as a click on the pill opens it.
          document.querySelector<HTMLElement>('[data-together-pill] > button')?.click()
          await wait(250)
        }
      }
    }
  }
  return null
}
