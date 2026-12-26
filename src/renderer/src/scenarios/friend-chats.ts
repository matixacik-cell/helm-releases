/**
 * Screenshot scenarios for shared chats (features/friend-chat), on canned data, never a real
 * friend or the network:
 *   npm run shots -- friend-chats-sidebar friend-chat-live friend-chats-offline settings-together friend-chats-outdated [--light]
 */
import type { FriendLink, SharedChatInfo, WireHead } from '@shared/together-chats'
import { fakeSharedProjects, fakeTogetherPeople } from '@shared/together-fake'
import { localFakeBackend } from '../lib/backend'
import type { AppState } from '../state/store'
import type { TimelineItem } from '../types'
import { setTogetherApi } from '../features/together/api'
import { fakeTogetherApi } from '../features/together/fake'
import { listKey, resetFriendChats, type FriendView } from '../features/friend-chat/store'
import type { Scenario } from './index'

export const FRIEND_CHAT_SCENARIOS = ['friend-chats-sidebar', 'friend-chat-live', 'friend-chats-offline', 'settings-together', 'friend-chats-outdated'] as const

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const PARKER = { id: 'u-parker', name: 'Parker' }

function parkerChats(now: number, running: boolean): SharedChatInfo[] {
  return [
    { id: 'pc_checkout', title: 'Make the checkout button sticky', running, createdAt: now - 14 * 60_000, updatedAt: now - 20_000 },
    { id: 'pc_footer', title: 'Footer links and the newsletter box', running: false, createdAt: now - 3 * 3600_000, updatedAt: now - 2 * 3600_000 },
    { id: 'pc_images', title: 'Why are the product photos blurry?', running: false, createdAt: now - 26 * 3600_000, updatedAt: now - 25 * 3600_000 }
  ]
}

/** Parker's chat as it looks while the user's AI works: the user's ask, a note from Morgan, the steps so far. */
function liveItems(now: number, running: boolean): TimelineItem[] {
  const t = now - 95_000
  const items: TimelineItem[] = [
    { kind: 'user', id: 'u1', text: 'The checkout button scrolls away on long carts. Make it stick to the bottom on phones.', at: t, from: PARKER },
    {
      kind: 'tools',
      id: 'g1',
      startedAt: t + 1500,
      endedAt: t + 21_000,
      steps: [
        { id: 's1', kind: 'read', title: 'Read Cart.tsx', status: 'ok', startedAt: t + 1500, endedAt: t + 2600 },
        { id: 's2', kind: 'search', title: 'Searched for “checkout”', status: 'ok', startedAt: t + 2700, endedAt: t + 4100 },
        {
          id: 's3',
          kind: 'edit',
          title: 'Updated Cart.tsx',
          status: 'ok',
          startedAt: t + 5000,
          endedAt: t + 21_000,
          code: {
            file: 'Cart.tsx',
            adds: 3,
            dels: 1,
            hunks: [
              {
                lines: [
                  { kind: 'ctx', text: '      <Totals cart={cart} />', oldNo: 41, newNo: 41 },
                  { kind: 'del', text: '      <div className="mt-6">', oldNo: 42 },
                  { kind: 'add', text: '      <div className="sticky bottom-0 mt-6 border-t bg-white pb-[env(safe-area-inset-bottom)]">', newNo: 42 },
                  { kind: 'ctx', text: '        <CheckoutButton cart={cart} />', oldNo: 43, newNo: 43 }
                ]
              }
            ]
          }
        }
      ]
    },
    { kind: 'text', id: 'x1', text: 'The button now sticks to the bottom of the screen on phones and stays put while the cart scrolls.', done: true },
    { kind: 'worked', id: 'w1', ms: 24_000 },
    { kind: 'user', id: 'u2', text: 'Nice. Can it also show the total next to the button?', at: now - 40_000 },
    {
      kind: 'tools',
      id: 'g2',
      startedAt: now - 38_000,
      ...(running ? {} : { endedAt: now - 9000 }),
      steps: [
        { id: 's4', kind: 'read', title: 'Read CheckoutButton.tsx', status: 'ok', startedAt: now - 38_000, endedAt: now - 36_500 },
        { id: 's5', kind: 'edit', title: 'Updated CheckoutButton.tsx', status: 'ok', startedAt: now - 30_000, endedAt: now - 21_000 },
        { id: 's6', kind: 'bash', title: 'Ran the tests', detail: 'npm test -- cart', status: running ? 'running' : 'ok', startedAt: now - 12_000, ...(running ? {} : { endedAt: now - 9000 }) }
      ]
    }
  ]
  if (!running) items.push({ kind: 'text', id: 'x2', text: 'Done: the total sits to the left of the button and updates as the cart changes. All 14 cart tests pass.', done: true }, { kind: 'worked', id: 'w2', ms: 29_000 })
  return items
}

const head = (now: number, running: boolean): WireHead => ({ id: 'pc_checkout', title: 'Make the checkout button sticky', brain: 'claude', access: 'full', model: 'opus', running, createdAt: now - 14 * 60_000, updatedAt: now - 20_000 })

export async function buildFriendChats(name: string, h: { fullSidebar: () => Promise<AppState> }): Promise<Scenario | null> {
  if (!(FRIEND_CHAT_SCENARIOS as readonly string[]).includes(name)) return null
  const now = Date.now()
  const state = await h.fullSidebar()
  const site = state.projects.find((p) => p.name === 'acme-site')!
  const workspace = site.path
  const offline = name === 'friend-chats-offline'
  const outdated = name === 'friend-chats-outdated'
  // The site is the project Morgan and Parker share; Parker is in it (or just left).
  const shared = fakeSharedProjects(now, { gitDir: workspace })
    .filter((p) => p.workspace === workspace)
    .map((p) => ({ ...p, people: offline ? fakeTogetherPeople(now).slice(0, 1) : fakeTogetherPeople(now, { working: name === 'friend-chat-live', activity: name === 'friend-chat-live' ? 'Ran the tests' : '', at: now - 4000 }) }))
  setTogetherApi(fakeTogetherApi(shared))
  // The user's character is remembered from when the user was here.
  try {
    localStorage.setItem('helm.friend-looks.v1', JSON.stringify({ [PARKER.id]: { color: 'amber', shape: 'cloud' } }))
  } catch {
    // no storage in this run
  }
  const link: FriendLink = { workspace, ...PARKER, online: !offline, state: outdated ? 'outdated' : 'ready' }
  const running = name === 'friend-chat-live'
  const view: FriendView = { ref: { workspace, friend: PARKER.id, chat: 'pc_checkout' }, status: 'live', head: head(now, running), from: 0, total: 0, rev: 1, items: liveItems(now, running), earlier: false, pending: [] }
  const open = name === 'friend-chat-live' || offline
  resetFriendChats({
    me: 'u-morgan',
    links: [link],
    friends: outdated ? [] : [{ ...PARKER, at: now - 3 * 24 * 3600_000 }],
    lists: outdated ? {} : { [listKey(workspace, PARKER.id)]: { chats: parkerChats(now, running), canType: true, at: offline ? 0 : now } },
    view: open ? view : null
  })
  const base: AppState = { ...state, selectedChatId: null, projects: state.projects.map((p) => ({ ...p, collapsed: p.id !== site.id })), settings: { ...state.settings, profile: { ...state.settings.profile, name: 'Morgan', avatarPrompted: true } } }
  if (name === 'settings-together') return { backend: localFakeBackend(), initialState: { ...base, settingsPage: 'together' }, run: async () => wait(300) }
  return { backend: localFakeBackend(), initialState: base, ...(open ? { initialUi: { page: 'friend-chat' as const } } : {}), run: async () => wait(500) }
}
