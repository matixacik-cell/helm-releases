/**
 * The screens Helm's look is judged on, shot in any look with a suffix
 * (`--outline` = the Helm outline look, Settings > Appearance):
 *   look-code   a Code chat mid-reply: its steps, then an answer with a sheet and a chart, still working
 *   look-subs   Settings > Subscriptions with three signed-in plans and their usage
 *   look-blank-home / look-blank-chat  the message box holding only a newline (Shift+Enter): it still shows its grey
 *               words
 */
import type { FakeStep } from '@shared/fake-engine'
import type { SubscriptionAccountsView } from '@shared/subscription-accounts'
import { localFakeBackend } from '../lib/backend'
import type { AppState } from '../state/store'
import type { Scenario } from './index'

export const LOOK_SCENARIOS = [
  'look-code',
  'look-subs',
  'look-automations',
  'look-knowledge',
  'look-motion-dock',
  'look-motion-rows',
  'look-motion-settings',
  'look-motion-hover',
  'look-motion-send',
  'look-collapsed',
  'look-motion-switch',
  // The Pinned section: open, folded, folding, a chat pinned and unpinned.
  'look-pinned',
  'look-pinned-closed',
  'look-motion-pinned-fold',
  'look-motion-pin',
  'look-blank-home',
  'look-blank-chat',
  // A long chat name while the pointer stays on its row, then leaves.
  'look-motion-marquee'
] as const

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

const ASK = 'how did the oak & ember site do in november? visits and table bookings per week pls'

const STEPS: FakeStep[] = [
  { do: 'tool', kind: 'bash', title: 'Read the analytics export', detail: 'head -40 exports/oak-ember-november.csv', summary: 'week,visits,bookings' },
  { do: 'tool', kind: 'bash', title: 'Counted bookings per week', detail: "awk -F, 'NR>1{print $1, $3}' exports/oak-ember-november.csv", summary: '4 weeks' },
  { do: 'tool', kind: 'read', title: 'Read src/pages/visit.tsx', detail: 'src/pages/visit.tsx', summary: '212 lines' }
]

const ANSWER = `November was the site's best month so far. Visits rose every week, and bookings jumped after the winter hours went live on the 18th.

\`\`\`sheet
{"title":"Oak & Ember, November","columns":["Week","Visits","Bookings","Booked"],"rows":[["Nov 3",1840,61,"3.3%"],["Nov 10",2115,74,"3.5%"],["Nov 17",2490,103,"4.1%"],["Nov 24",2962,138,"4.7%"]]}
\`\`\`

\`\`\`chart
{"title":"Visits and bookings per week","type":"line","labels":["Nov 3","Nov 10","Nov 17","Nov 24"],"series":[{"name":"Visits","values":[1840,2115,2490,2962]},{"name":"Bookings x10","values":[610,740,1030,1380]}]}
\`\`\`

Next I'm checking which page the bookings came from.`

const RUNNING: FakeStep = { do: 'tool', kind: 'bash', title: 'Checking where bookings start', detail: "grep -c 'utm_source' exports/oak-ember-november.csv", summary: '', ms: 120_000 }

/** A real sidebar is on more than one AI: every third chat on ChatGPT, the next on Gemini (subscriptions). */
function mixAIs(state: AppState): AppState {
  const chats = { ...state.chats }
  Object.keys(chats).forEach((id, i) => {
    const c = chats[id]!
    if (i % 3 === 1) chats[id] = { ...c, brain: 'cli', model: 'chatgpt/gpt-5.5' }
    else if (i % 3 === 2) chats[id] = { ...c, brain: 'cli', model: 'gemini/gemini-3-pro' }
  })
  // One sidebar project holding two chats, and one long name (it scrolls on hover).
  const ids = Object.keys(chats)
  for (const id of ids.slice(-3, -1)) chats[id] = { ...chats[id]!, groupId: 'g_clients' }
  const last = ids[ids.length - 1]
  if (last) chats[last] = { ...chats[last]!, title: 'Rebuild the booking widget so it remembers the guest count and the chosen table' }
  return { ...state, chats, groups: [{ id: 'g_clients', name: 'Client sites', color: '#a98bf2' }, { id: 'g_ideas', name: 'Ideas', color: '#e7a74e', collapsed: false }] }
}

export async function buildLook(name: string, o: { fullSidebar: (selected?: string | null, without?: string[]) => Promise<AppState> }): Promise<Scenario | null> {
  if (!(LOOK_SCENARIOS as readonly string[]).includes(name)) return null
  const base = mixAIs(await o.fullSidebar(null, ['c_dark']))
  const click = (sel: string) => document.querySelector<HTMLElement>(sel)?.click()
  const frames = (fn: () => void) => {
    ;(window as unknown as { __helmOnFrames?: () => void }).__helmOnFrames = fn
  }
  // Pages and motion: the dock opens them; frame 1 is the switch.
  if (name === 'look-automations' || name === 'look-knowledge' || name === 'look-motion-dock' || name === 'look-motion-settings') {
    return {
      backend: localFakeBackend(),
      initialState: { ...base, activeProjectId: null },
      run: async () => {
        await wait(300)
        if (name === 'look-automations') click('[data-dock-item="automations"]')
        if (name === 'look-knowledge') click('[data-dock-item="knowledge"]')
        if (name === 'look-motion-settings') click('[data-dock-item="settings"]')
        await wait(700)
        if (name === 'look-motion-dock') frames(() => void (async () => {
          click('[data-dock-item="knowledge"]')
          await wait(650)
          click('[data-dock-item="automations"]')
          await wait(650)
          click('[data-dock-item="home"]')
        })())
        if (name === 'look-motion-settings') frames(() => void (async () => {
          const rows = [...document.querySelectorAll<HTMLElement>('.settings-row')]
          rows[6]?.click()
          await wait(650)
          rows[2]?.click()
        })())
      }
    }
  }
  if (name.startsWith('look-pinned') || name === 'look-motion-pinned-fold' || name === 'look-motion-pin') {
    // Folder chats (not in a sidebar project), newest first: pin two of them; the third is pinned live.
    const loose = Object.values(base.chats)
      .filter((c) => !c.groupId && base.projects.some((p) => p.id === c.projectId))
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const pinIds = new Set(loose.slice(1, 3).map((c) => c.id))
    const chats = Object.fromEntries(Object.entries(base.chats).map(([id, c]) => [id, pinIds.has(id) ? { ...c, pinned: true } : c]))
    const next = loose[3]?.id
    return {
      backend: localFakeBackend(),
      initialState: { ...base, chats, activeProjectId: null, selectedChatId: loose[1]?.id ?? null, pinnedCollapsed: name === 'look-pinned-closed' },
      run: async (ctl) => {
        await wait(700)
        if (name === 'look-motion-pinned-fold') frames(() => void (async () => {
          click('[data-pinned-toggle]')
          await wait(900)
          click('[data-pinned-toggle]')
        })())
        if (name === 'look-motion-pin' && next) frames(() => void (async () => {
          ctl.dispatch({ type: 'chat/pin', id: next, pinned: true })
          await wait(1000)
          ctl.dispatch({ type: 'chat/pin', id: next, pinned: false })
        })())
      }
    }
  }
  if (name === 'look-motion-switch') {
    return {
      backend: localFakeBackend(),
      initialState: { ...base, activeProjectId: null },
      run: async () => {
        await wait(600)
        frames(() => void (async () => {
          click('.helm-mode-switch')
          await wait(800)
          click('.helm-mode-switch')
        })())
      }
    }
  }
  if (name === 'look-collapsed') {
    return {
      backend: localFakeBackend(),
      initialState: { ...base, activeProjectId: null },
      run: async (ctl) => {
        ctl.setUi({ sidebarOpen: false })
        await wait(500)
      }
    }
  }
  if (name === 'look-motion-send') {
    return {
      backend: localFakeBackend({ stepMs: 40 }),
      initialState: { ...base, activeProjectId: null },
      run: async () => {
        await wait(500)
        const ta = document.querySelector<HTMLTextAreaElement>('[data-codex-home] textarea')
        if (ta) {
          const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
          set.call(ta, 'Make the booking form remember the guest count')
          ta.dispatchEvent(new Event('input', { bubbles: true }))
        }
        await wait(300)
        frames(() => click('[data-codex-home] [data-send-button]'))
      }
    }
  }
  if (name === 'look-motion-rows' || name === 'look-motion-hover') {
    return {
      backend: localFakeBackend(),
      initialState: { ...base, activeProjectId: null, selectedChatId: Object.keys(base.chats).slice(-4)[0] ?? null },
      run: async () => {
        await wait(700)
        const rows = () => [...document.querySelectorAll<HTMLElement>('[data-code-sidebar] .dots-row[data-chat-row]')]
        if (name === 'look-motion-rows') frames(() => void (async () => {
          rows()[1]?.querySelector<HTMLElement>('.row-main')?.click()
          await wait(650)
          rows()[rows().length - 2]?.querySelector<HTMLElement>('.row-main')?.click()
        })())
        if (name === 'look-motion-hover') frames(() => void (async () => {
          for (const i of [0, 2, 3]) {
            const row = rows()[i]
            row?.setAttribute('data-hovered', '')
            await wait(400)
            row?.removeAttribute('data-hovered')
          }
        })())
      }
    }
  }
  if (name === 'look-motion-marquee') {
    return {
      backend: localFakeBackend(),
      initialState: { ...base, activeProjectId: null },
      run: async () => {
        await wait(700)
        const long = () => [...document.querySelectorAll<HTMLElement>('[data-code-sidebar] .dots-row[data-chat-row]')].find((r) => r.textContent?.includes('Rebuild the booking widget'))
        frames(() => void (async () => {
          // React's enter and leave come from mouseover / mouseout.
          long()?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }))
          // Long enough for a whole lap and the seamless wrap (~16 s for this name at 35 px/s).
          await wait(19000)
          long()?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))
        })())
      }
    }
  }
  if (name === 'look-blank-home' || name === 'look-blank-chat') {
    const chatId = Object.keys(base.chats)[0] ?? null
    return {
      backend: localFakeBackend(),
      initialState: { ...base, activeProjectId: null, ...(name === 'look-blank-chat' && chatId ? { selectedChatId: chatId } : {}) },
      run: async () => {
        await wait(400)
        const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')
        if (box) {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, '\n')
          box.dispatchEvent(new Event('input', { bubbles: true }))
          box.blur()
        }
        await wait(300)
      }
    }
  }
  if (name === 'look-subs') {
    const view = accounts()
    return {
      backend: localFakeBackend(),
      initialState: { ...base, settingsPage: 'subscriptions' },
      host: { subscriptionAccounts: { get: async () => view, act: async () => view, onProgress: () => () => {} } },
      run: async () => {
        await wait(400)
      }
    }
  }
  return {
    backend: localFakeBackend({ stepMs: 10, script: [...STEPS, { do: 'text', text: ANSWER }, { do: 'message-done' }, RUNNING] }),
    initialState: { ...base, activeProjectId: null },
    run: async (ctl) => {
      void ctl.send(ASK)
      for (let i = 0; i < 120 && !document.querySelector('[data-step="running"]'); i++) await wait(50)
      await wait(700)
      // Show the turn from its start: the ask, the steps, the sheet and the chart.
      const scroller = document.querySelector<HTMLElement>('[data-chat-scroller]')
      if (scroller) scroller.scrollTop = 0
      await wait(250)
    }
  }
}

/** Three plans, the first in use: what the page looks like on a real, busy week. */
function accounts(): SubscriptionAccountsView {
  const h = 3_600_000
  const now = Date.now()
  return {
    autoSwitch: true,
    updatedAt: now,
    accounts: [
      { id: 'a1', provider: 'claude', email: 'alex@northline.example', plan: 'Max 20x', enabled: true, connected: true, inUse: true, fiveHour: { used: 42, resetsAt: now + 2.4 * h }, weekly: { used: 67, resetsAt: now + 52 * h }, modelWeeks: [{ model: 'Opus', used: 58, resetsAt: now + 52 * h }] },
      { id: 'a2', provider: 'chatgpt', email: 'alex@northline.example', plan: 'Pro', enabled: true, connected: true, inUse: false, fiveHour: { used: 8, resetsAt: now + 4.1 * h }, weekly: { used: 31, resetsAt: now + 98 * h } },
      { id: 'a3', provider: 'gemini', email: 'alex.m@example.com', plan: 'AI Pro', enabled: true, connected: true, inUse: false, fiveHour: { used: 15, resetsAt: now + 1.2 * h }, weekly: { used: 12, resetsAt: now + 130 * h } }
    ]
  }
}
