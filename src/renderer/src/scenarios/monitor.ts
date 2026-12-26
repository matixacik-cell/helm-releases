/**
 * Screenshot scenarios for the task monitor (fm/helm-task-monitor):
 *   monitor-running   mid-turn: plan with the current step shimmering, the dev
 *                     server in the background, tools + skill, the step list
 *   monitor-done      after: plan done, files changed, "Made for you", web pages, sources
 *   monitor-recap     an older task opened again: "Where you left off" from its brain
 *   monitor-floating  the floating layer (Settings > Task monitor > Floating)
 *   steps-plan        opened by itself, the simple view: a plan in the middle of its job
 *   steps-groups      the same without a plan (it opens after 20 seconds)
 *   steps-done        that job finished, everything ticked
 * `npm run shots -- monitor-running monitor-running--light ...`
 */
import { collectTurn, FakeEngine, type FakeStep } from '@shared/fake-engine'
import type { FileChange, ToolKind } from '@shared/engine'
import { localFakeBackend } from '../lib/backend'
import { applyEvent } from '../lib/timeline'
import type { AppState } from '../state/store'
import type { Controller, HostBridge } from '../state/controller'
import type { Chat } from '../types'
import type { Scenario } from './index'

export const MONITOR_SCENARIOS = ['monitor-running', 'monitor-done', 'monitor-recap', 'monitor-floating', 'steps-plan', 'steps-groups', 'steps-done'] as const

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export const MENU_ASK = 'Add a menu page to the bakery site, link it from the homepage, and check it in the browser'

const tool = (kind: ToolKind, title: string, detail: string, summary: string, name: string): FakeStep => ({
  do: 'tool',
  kind,
  title,
  detail,
  summary,
  tool: name
})

/** A Claude-shaped turn that keeps a plan (TaskCreate / TaskUpdate become these todos events). */
export const MENU_SCRIPT: readonly FakeStep[] = [
  { do: 'usage', usedTokens: 5_200 },
  { do: 'text', text: "I'll look at the homepage first, then build the menu page and check it in the browser." },
  { do: 'message-done' },
  {
    do: 'todos',
    mode: 'merge',
    items: [
      { id: '1', text: 'Look at how the homepage is built', status: 'in_progress' },
      { id: '2', text: 'Build the menu page', status: 'pending' },
      { id: '3', text: 'Link it from the homepage', status: 'pending' },
      { id: '4', text: 'Check it in the browser', status: 'pending' }
    ]
  },
  tool('read', 'Read index.html', '/Users/you/Projects/acme-site/index.html', '84 lines', 'Read'),
  tool('read', 'Read styles.css', '/Users/you/Projects/acme-site/styles.css', '212 lines', 'Read'),
  tool('bash', 'Read schema.org/Menu', 'curl -s https://schema.org/Menu | head -40', '40 lines', 'Bash'),
  { do: 'todos', mode: 'merge', items: [{ id: '1', status: 'done' }, { id: '2', status: 'in_progress' }] },
  tool('write', 'Created menu.html', '/Users/you/Projects/acme-site/menu.html', '96 lines', 'Write'),
  tool('edit', 'Edited styles.css', '/Users/you/Projects/acme-site/styles.css', '+38 -2', 'Edit'),
  { do: 'todos', mode: 'merge', items: [{ id: '2', status: 'done' }, { id: '3', status: 'in_progress' }] },
  tool('edit', 'Edited index.html', '/Users/you/Projects/acme-site/index.html', '+3 -1', 'Edit'),
  { do: 'todos', mode: 'merge', items: [{ id: '3', status: 'done' }, { id: '4', status: 'in_progress' }] },
  tool('bash', 'Started the site', 'npm run dev -- --port 3000', 'ready on http://localhost:3000', 'Bash'),
  tool('other', 'Opened localhost:3000/menu.html in the browser', '{"url":"http://localhost:3000/menu.html"}', 'loaded', 'mcp__helm-browser__browser_navigate'),
  tool('other', 'Took a screenshot of the browser', '{}', 'image', 'mcp__helm-browser__browser_screenshot'),
  { do: 'todos', mode: 'merge', items: [{ id: '4', status: 'done' }] },
  { do: 'usage', usedTokens: 18_400 },
  { do: 'text', text: 'Done. The bakery now has a **menu page** with breads, pastries and drinks, and the homepage links to it.\n\n' },
  { do: 'text', text: 'Have a look at [localhost:3000/menu.html](http://localhost:3000/menu.html).' },
  { do: 'message-done' }
]

export const MENU_CHANGES: FileChange[] = [
  { path: 'menu.html', name: 'menu.html', status: 'added', adds: 96, dels: 0 },
  { path: 'styles.css', name: 'styles.css', status: 'modified', adds: 38, dels: 2 },
  { path: 'index.html', name: 'index.html', status: 'modified', adds: 3, dels: 1 }
]

/** The task monitor's main-process parts, faked: the dev server running, a canned recap. */
const monitorHost = (): HostBridge => ({
  monitor: {
    processes: async () => [{ pid: 48211, command: 'npm run dev -- --port 3000', startedAt: Date.now() - 134_000 }],
    stopProcess: async () => true,
    openFile: async () => undefined,
    recap: async () =>
      'You asked for a menu page for the bakery site. Tinihero built menu.html, linked it from the homepage and checked it in the browser. Next: add prices and a few photos.'
  }
})

type Deps = { fullSidebar: (selected?: string | null, without?: string[]) => Promise<AppState> }

const open = (s: AppState, mode: 'fixed' | 'floating' = 'fixed'): AppState => ({
  ...s,
  activeProjectId: 'p_site',
  // Open by default on a new task (the user's per-task choice still wins).
  settings: { ...s.settings, taskMonitor: { ...s.settings.taskMonitor, mode, showByDefault: true } }
})

const SKILL = { name: 'website-design', path: '/Users/you/.claude/skills/website-design/SKILL.md' }

export async function buildMonitor(name: string, d: Deps): Promise<Scenario | null> {
  switch (name) {
    case 'monitor-running':
    case 'monitor-floating': {
      const base = await d.fullSidebar(null, ['c_dark'])
      return {
        // Frozen while the browser check runs: the dev server is up, step 4 is current.
        backend: localFakeBackend({ script: MENU_SCRIPT, freezeAfter: (e) => e.type === 'tool-start' && e.title.startsWith('Took a screenshot') }),
        initialState: open(base, name === 'monitor-floating' ? 'floating' : 'fixed'),
        host: monitorHost(),
        run: async (ctl: Controller, latest: () => Controller) => {
          void ctl.send(MENU_ASK, [], { skills: [SKILL] })
          await wait(600)
          const id = latest().state.selectedChatId
          // Floating never opens by itself: the user clicks the checklist button.
          if (id && name === 'monitor-floating') latest().dispatch({ type: 'monitor/open', id, open: true })
          await wait(900)
        }
      }
    }
    case 'monitor-done': {
      const base = await d.fullSidebar(null, ['c_dark'])
      return {
        backend: localFakeBackend({ script: MENU_SCRIPT, changes: MENU_CHANGES }),
        initialState: open(base),
        host: { ...monitorHost(), monitor: { ...monitorHost().monitor!, processes: async () => [] } },
        run: async (ctl: Controller, latest: () => Controller) => {
          await ctl.send(MENU_ASK, [], { skills: [SKILL] })
          const id = latest().state.selectedChatId
          if (id) {
            latest().dispatch({ type: 'monitor/add-source', id, source: { id: 'src_brief', kind: 'file', value: '/Users/you/Documents/Bakery menu 2026.pdf', at: Date.now() } })
          }
          await wait(500)
        }
      }
    }
    case 'monitor-recap': {
      const base = await d.fullSidebar('c_menu', ['c_dark'])
      const chat = await twoTurnChat()
      return {
        backend: localFakeBackend(),
        initialState: { ...open(base), chats: { ...base.chats, [chat.id]: chat }, selectedChatId: chat.id },
        host: { ...monitorHost(), monitor: { ...monitorHost().monitor!, processes: async () => [] } },
        run: async () => {
          await wait(700)
        }
      }
    }
    case 'steps-plan':
    case 'steps-groups':
    case 'steps-done': {
      const base = await d.fullSidebar('c_steps', ['c_dark'])
      const chat = longChat()
      return {
        backend: localFakeBackend({ script: name === 'steps-groups' ? GROUPS_SCRIPT : STEPS_SCRIPT, ...(name === 'steps-plan' ? { freezeAfter: (e) => e.type === 'tool-start' && e.title === 'Editing prices.json' } : { stepMs: 150 }) }),
        initialState: { ...base, chats: { ...base.chats, [chat.id]: chat }, selectedChatId: chat.id },
        host: monitorHost(),
        run: async (ctl: Controller) => {
          const sent = ctl.send(STEPS_ASK, [], { chatId: chat.id })
          if (name === 'steps-done') await sent
          await wait(name === 'steps-done' ? 300 : 1500)
        }
      }
    }
    default:
      return null
  }
}

const STEPS_ASK = 'Add a menu page to the bakery site with prices and photos, and check it on a phone'
const STEP_NAMES = ['Look at how the homepage is built', 'Build the menu page', 'Add the prices', 'Add the photos', 'Link it from the homepage', 'Check it on a phone']
const onStep = (n: number): FakeStep => ({ do: 'todos', mode: 'replace', items: STEP_NAMES.map((text, i) => ({ id: `${i + 1}`, text, status: i < n ? 'done' : i === n ? 'in_progress' : 'pending' })) })
const STEPS_SCRIPT: readonly FakeStep[] = [
  { do: 'text', text: "I'll look at the homepage first, then build the menu page and check it on a phone." },
  { do: 'message-done' },
  onStep(0),
  tool('read', 'Read index.html', '/Users/you/Projects/acme-site/index.html', '84 lines', 'Read'),
  tool('read', 'Read styles.css', '/Users/you/Projects/acme-site/styles.css', '212 lines', 'Read'),
  onStep(1),
  tool('write', 'Created menu.html', '/Users/you/Projects/acme-site/menu.html', '96 lines', 'Write'),
  onStep(2),
  tool('edit', 'Editing prices.json', '/Users/you/Projects/acme-site/prices.json', '+24 -0', 'Edit'),
  onStep(3),
  tool('bash', 'Made the photos smaller', 'npx sharp-cli photos/*.jpg', '9 photos', 'Bash'),
  onStep(4),
  tool('edit', 'Edited index.html', '/Users/you/Projects/acme-site/index.html', '+3 -1', 'Edit'),
  onStep(5),
  tool('other', 'Took a screenshot of the browser', '{}', 'image', 'mcp__helm-browser__browser_screenshot'),
  onStep(6),
  { do: 'text', text: 'Done. The bakery has a **menu page** with prices and photos, the homepage links to it, and it reads well on a phone.' },
  { do: 'message-done' }
]
const slow = (ms: number, s: FakeStep): FakeStep => ({ ...s, ms }) as FakeStep
const GROUPS_SCRIPT: readonly FakeStep[] = [
  slow(1500, tool('read', 'Read index.html', '/Users/you/Projects/acme-site/index.html', '84 lines', 'Read')),
  slow(1500, tool('read', 'Read styles.css', '/Users/you/Projects/acme-site/styles.css', '212 lines', 'Read')),
  slow(1500, tool('search', 'Searched for "menu"', 'menu', '3 results', 'Grep')),
  slow(1500, tool('bash', 'Checked the photo sizes', 'sips -g pixelWidth photos/*.jpg', '9 photos', 'Bash')),
  slow(2000, tool('write', 'Created menu.html', '/Users/you/Projects/acme-site/menu.html', '96 lines', 'Write')),
  slow(2000, tool('edit', 'Edited styles.css', '/Users/you/Projects/acme-site/styles.css', '+38 -2', 'Edit')),
  slow(2000, tool('bash', 'Started the site', 'npm run dev', 'ready', 'Bash')),
  slow(2000, tool('other', 'Opened localhost:3000/menu.html in the browser', '{"url":"http://localhost:3000/menu.html"}', 'loaded', 'mcp__helm-browser__browser_navigate')),
  slow(120_000, tool('bash', 'Checked every link', 'npx linkinator http://localhost:3000', '14 links', 'Bash')),
  { do: 'text', text: 'Done. The bakery has a menu page and all 14 links work.' },
  { do: 'message-done' }
]

/** A chat with enough above to scroll, so opening the panel can be seen to leave the user's place alone. */
function longChat(): Chat {
  const at = Date.now() - 3_600_000
  const words = 'The bakery opens at seven, so the hours sit at the top of the page and the map right under them. The green is the one from the shop sign, and the headings use the same letters as the paper menu. '
  return {
    id: 'c_steps',
    projectId: 'p_site',
    title: 'Menu page for the bakery',
    brain: 'claude',
    access: 'full',
    running: false,
    needsYou: false,
    createdAt: at,
    updatedAt: at,
    timeline: Array.from({ length: 10 }, (_, i): Chat['timeline'] => [
      { kind: 'user', id: `q${i}`, text: `Question ${i + 1}: what should the page say here?`, at: at + i * 60_000 },
      { kind: 'text', id: `a${i}`, text: `Answer ${i + 1}. ${words.repeat(3)}`, done: true }
    ]).flat()
  }
}

/** An older two-turn task (yesterday), so opening it asks its brain for a recap. */
async function twoTurnChat(): Promise<Chat> {
  const id = 'c_menu'
  const at = Date.now() - 26 * 3600_000
  let chat: Chat = {
    id,
    projectId: 'p_site',
    title: 'Add a menu page to the bakery site',
    brain: 'claude',
    access: 'full',
    running: true,
    needsYou: false,
    createdAt: at,
    updatedAt: at,
    timeline: [{ kind: 'user', id: `${id}_u1`, text: MENU_ASK, at }]
  }
  const turn1 = await collectTurn(new FakeEngine({ stepMs: 0, script: MENU_SCRIPT }), { chatId: id, projectDir: '/fixture', access: 'full' }, { text: MENU_ASK })
  for (const e of turn1) chat = applyEvent(chat, e, at + 60_000)
  chat = applyEvent(chat, { type: 'changes', chatId: id, turnId: 'turn_1', saved: true, files: MENU_CHANGES }, at + 60_000)
  const ask2 = 'Make the prices bigger on phones'
  chat = { ...chat, running: true, timeline: [...chat.timeline, { kind: 'user', id: `${id}_u2`, text: ask2, at: at + 120_000 }] }
  const turn2 = await collectTurn(
    new FakeEngine({
      stepMs: 0,
      script: [
        { do: 'tool', kind: 'edit', title: 'Edited styles.css', detail: '/Users/you/Projects/acme-site/styles.css', summary: '+6 -0', tool: 'Edit' },
        { do: 'text', text: 'Prices are now 20% bigger on screens under 600 px wide.' },
        { do: 'message-done' }
      ]
    }),
    { chatId: id, projectDir: '/fixture', access: 'full' },
    { text: ask2 }
  )
  for (const e of turn2) chat = applyEvent(chat, e, at + 180_000)
  chat = applyEvent(chat, { type: 'changes', chatId: id, turnId: 'turn_2', saved: true, files: [{ path: 'styles.css', name: 'styles.css', status: 'modified', adds: 6, dels: 0 }] }, at + 180_000)
  return { ...chat, updatedAt: at + 180_000 }
}
