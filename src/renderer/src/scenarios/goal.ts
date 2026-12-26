/**
 * Screenshot scenarios for goal mode:
 *   npm run shots -- goal-pill goal-bar goal-paused goal-limit goal-split goal-continuing goal-reached goal-loop goal-edit
 */
import { localFakeBackend } from '../lib/backend'
import { GOAL_LOOP_WHY, GOAL_CONTINUE_TEXT, goalHold, goalPauseLabel, startGoal, type Goal, type GoalPause } from '@shared/goal'
import { leaves } from '../lib/split-layout'
import { reconcilePanes, reducer, type Action, type AppState } from '../state/store'
import type { Chat, TimelineItem } from '../types'
import type { Scenario } from './index'

export const GOAL_SCENARIOS = ['goal-bar', 'goal-continuing', 'goal-reached', 'goal-paused', 'goal-limit', 'goal-loop', 'goal-edit', 'goal-pill', 'goal-split'] as const

const GOAL = 'Rebuild the bakery site in Next.js, with the menu, opening hours and a contact form, and make the Lighthouse score 95 or better'
const T0 = Date.now() - 22 * 60_000
/** Paused goals: the clock stopped 14m 12s into the goal. */
const held = (reason: GoalPause, patch: Partial<Goal>): Goal => ({ ...goalHold(startGoal(GOAL, 20, T0, 'goal-start', 0), reason, T0 + 852_000), activeSince: undefined, ...patch })
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

const STEPS: [string, string, string][] = [
  ['Read the old site and made a list of every page and what is on it.', 'Read index.html', 'index.html'],
  ['Set up the project and built the home page with the real photos.', 'Edited page.tsx', 'app/page.tsx'],
  ['Built the menu page from the price list.', 'Edited menu/page.tsx', 'app/menu/page.tsx'],
  ['Added the opening hours and the contact form. It sends to the shop email.', 'Edited contact/page.tsx', 'app/contact/page.tsx']
]

function turnItems(n: number): TimelineItem[] {
  const out: TimelineItem[] = []
  for (let t = 1; t <= n; t++) {
    const [text, title, detail] = STEPS[Math.min(t - 1, STEPS.length - 1)]!
    const at = T0 + (t - 1) * 5 * 60_000
    if (t === 1) out.push({ kind: 'user', id: 'goal-start', text: GOAL, at, goalStart: { limit: 20 } })
    else out.push({ kind: 'user', id: `goal-u${t}`, text: GOAL_CONTINUE_TEXT, at, goalTurn: { turn: t, limit: 20 } })
    out.push({ kind: 'tools', id: `goal-t${t}`, startedAt: at, endedAt: at + 90_000, steps: [{ id: `goal-s${t}`, kind: 'edit', title, detail, status: 'ok', tool: 'Edit', startedAt: at, endedAt: at + 90_000 }] })
    out.push({ kind: 'text', id: `goal-m${t}`, text, done: true })
    out.push({ kind: 'worked', id: `goal-w${t}`, ms: 4 * 60_000 + t * 11_000 })
  }
  return out
}

function chat(goal: Partial<Goal>, timeline: TimelineItem[], running: boolean, id = 'goal-chat'): Chat {
  return {
    id,
    projectId: 'p1',
    title: 'Rebuild the bakery site',
    brain: 'claude',
    access: 'full',
    timeline,
    running,
    needsYou: false,
    createdAt: T0,
    updatedAt: T0,
    sessionId: 'shot-session',
    goal: { ...startGoal(GOAL, 20, T0, 'goal-start', 0), ...goal }
  }
}

export async function buildGoal(name: string, h: { fullSidebar: () => Promise<AppState> }): Promise<Scenario | null> {
  if (!(GOAL_SCENARIOS as readonly string[]).includes(name)) return null
  const state = await h.fullSidebar()
  const open = (c: Chat, run?: Scenario['run']): Scenario => ({
    backend: localFakeBackend(),
    initialState: { ...state, chats: { ...state.chats, [c.id]: c }, selectedChatId: c.id },
    ...(run ? { run } : {})
  })
  const last = { done: false, why: 'The contact form works.', next: 'Run Lighthouse on every page.' }
  const running = [...turnItems(3), { kind: 'user', id: 'goal-u4', text: GOAL_CONTINUE_TEXT, at: Date.now() - 40_000, goalTurn: { turn: 4, limit: 20 } } as TimelineItem]
  const atLimit = held('limit', { turn: 20, last })
  const paused = held('user', { turn: 4, last })
  switch (name) {
    case 'goal-bar':
      return open(chat({ turn: 4, last }, running, true))
    case 'goal-continuing':
      return open(chat({ turn: 4, last }, running, true), async () => {
        await wait(300)
        document.querySelector('[data-goal-divider="3"]')?.scrollIntoView({ block: 'center' })
      })
    case 'goal-reached': {
      const items: TimelineItem[] = [...turnItems(4), { kind: 'goal-reached', id: 'goal-r', goal: GOAL, summary: 'Every page is rebuilt, the contact form sends to the shop email, and Lighthouse scores 97 on mobile.', turns: 4, ms: 21 * 60_000 }]
      return open(chat({ status: 'reached', turn: 4, endedAt: T0 + 21 * 60_000 }, items, false))
    }
    case 'goal-paused':
      return open(chat(paused, turnItems(4), false))
    case 'goal-limit':
      return open(chat(atLimit, [...turnItems(4), { kind: 'marker', id: 'goal-mk', label: goalPauseLabel(atLimit) }], false))
    case 'goal-loop':
      return open(chat(held('loop', { turn: 7, last }), [...turnItems(4), { kind: 'marker', id: 'goal-mk', label: `Goal paused. ${GOAL_LOOP_WHY}` }], false))
    case 'goal-split': {
      // Four narrow panes, one state each: the chip, running, paused, the limit hit.
      const chats: Chat[] = [
        { ...chat({}, turnItems(2), false, 'goal-c1'), goal: undefined as never, title: 'A new goal' },
        { ...chat({ turn: 4, last }, running, true, 'goal-c2'), title: 'Running' },
        { ...chat(paused, turnItems(2), false, 'goal-c3'), title: 'Paused' },
        { ...chat(atLimit, [...turnItems(2), { kind: 'marker', id: 'goal-mk', label: goalPauseLabel(atLimit) }], false, 'goal-c4'), title: 'Limit hit' }
      ]
      const base: AppState = reconcilePanes({ ...state, chats: { ...state.chats, ...Object.fromEntries(chats.map((c) => [c.id, c])) }, selectedChatId: 'goal-c1' })
      const opened = chats.slice(1).reduce<AppState>((s, c) => reducer(s, { type: 'split/open', side: 'right', chatId: c.id } satisfies Action), base)
      return {
        backend: localFakeBackend(),
        initialState: reducer(opened, { type: 'split/focus', paneId: leaves(opened.panes.root)[0]!.id }),
        run: async () => {
          await wait(200)
          document.querySelector<HTMLElement>('[data-pane-focused] button[aria-label="Add"]')?.click()
          await wait(250)
          const item = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((el) => el.textContent?.startsWith('Goal'))
          item?.click()
          await wait(300)
        }
      }
    }
    case 'goal-edit':
      return open(chat({ turn: 4, last }, running, true), async () => {
        await wait(200)
        document.querySelector<HTMLElement>('[data-goal-action="edit"]')?.click()
        await wait(250)
      })
    case 'goal-pill':
      return open({ ...chat({}, turnItems(2), false), goal: undefined as never }, async () => {
        await wait(200)
        document.querySelector<HTMLElement>('button[aria-label="Add"]')?.click()
        await wait(250)
        const item = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((el) => el.textContent?.startsWith('Goal'))
        item?.click()
        await wait(300)
      })
  }
  return null
}
