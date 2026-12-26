/**
 * Screenshot scenarios for the ux pass (fm/helm-ux): the footer menu, the
 * sidebar's More menu and Edit sidebar sheet, the Skills page (+ side sheet),
 * Profile, What's new and a placeholder page.
 * `npm run shots -- ux-skills ux-skills--light ...`
 */
import type { TokenActivity } from '@shared/token-activity'
import { dayKey } from '../lib/stats'
import { localFakeBackend } from '../lib/backend'
import { recentChats, type AppState } from '../state/store'
import type { CommandCatalog, SkillInfo } from '@shared/ipc'
import type { Chat, Project } from '../types'
import type { Scenario } from './index'

export const UX_SCENARIOS = [
  'ux-footer-menu',
  'ux-more-menu',
  'ux-edit-sidebar',
  'ux-skills',
  'ux-skills-sheet',
  'ux-profile',
  'ux-profile-edit',
  'ux-whats-new',
  'ux-placeholder',
  'ux-add-workspace',
  'ux-chat-menu'
] as const

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)
async function clickSel(sel: string, text?: string) {
  const els = [...document.querySelectorAll<HTMLElement>(sel)]
  const el = text ? els.find((e) => e.textContent?.includes(text)) : els[0]
  if (!el) throw new Error(`not found: ${sel} ${text ?? ''}`)
  el.click()
  await wait(260)
}

const own = (name: string, description: string): SkillInfo => ({ name, description, path: `/Users/you/.claude/skills/${name}/SKILL.md` })
const plug = (plugin: string, name: string, description: string): SkillInfo => ({
  name: `${plugin}:${name}`,
  description,
  path: `/Users/you/.claude/plugins/cache/${plugin}/skills/${name}/SKILL.md`,
  source: plugin
})

/** The user's kind of setup: the user's own skills, the claude-seo plugin and two design plugins. */
export const UX_CATALOG: CommandCatalog = {
  skills: [
    own('diagnosing-bugs', 'Diagnosis loop for hard bugs and performance regressions.'),
    own('env-doctor', "Check or fix a project's secret keys and .env safely."),
    own('grilling', 'Interview you about a plan or design, one question at a time.'),
    own('ship-site', 'Go-live flow for websites, with a wait-for-your-yes gate.'),
    own('stop', 'Stop something that will not stop: a server, a port, an app.'),
    own('website-design', 'The router to run before any website or UI work.'),
    own('write-human', 'Write text another person will read so it sounds like you.'),
    { ...own('game-dev', 'Game development companion: scripting, game design, security and performance.'), details: 'Expert game development companion: scripting, level design, simulator, tycoon, obby, RPG, horror and battle royale games, game design, security and performance.' },
    ...['audit', 'page', 'technical', 'content', 'schema', 'sitemap', 'images', 'local', 'geo', 'backlinks', 'plan', 'drift'].map((s) =>
      plug('claude-seo', `seo-${s}`, {
        audit: 'Run a full-site SEO audit and return a scored, prioritized report.',
        page: 'Analyze one URL across on-page, content, metadata, schema and speed.',
        technical: 'Crawlability, indexability, security, mobile and Core Web Vitals.',
        content: 'Check content quality, E-E-A-T, readability and thin pages.',
        schema: 'Detect, validate or generate Schema.org JSON-LD.',
        sitemap: 'Analyze XML sitemaps or generate new ones.',
        images: 'Alt text, sizes, formats and lazy loading.',
        local: 'Google Business Profile, NAP, reviews and local schema.',
        geo: 'Get cited in AI Overviews, ChatGPT and Perplexity.',
        backlinks: 'Backlink profile, anchors, toxic links and gaps.',
        plan: 'An SEO strategy and roadmap for a new or existing site.',
        drift: 'Baseline a page and catch SEO regressions after a deploy.'
      }[s]!)
    ),
    plug('frontend-design', 'frontend-design', 'Distinctive, intentional visual design for new UI.'),
    plug('ui-ux-pro-max', 'ui-ux-pro-max', 'UI/UX design intelligence: styles, palettes, font pairings and charts.')
  ],
  commands: [
    { name: 'fix-typos', description: 'Fix spelling mistakes on every page', path: '/Users/you/Helm/commands/fix-typos.md', body: 'x' },
    { name: 'phone-check', description: 'Check the site at phone width', path: '/Users/you/Helm/commands/phone-check.md', body: 'x' }
  ],
  commandsDir: '/Users/you/Helm/commands'
}

/** A year of tokens: busier lately, quiet weekends, DeepSeek on some days, one huge day. */
function tokenActivity(): TokenActivity {
  const days: TokenActivity['days'] = {}
  const DAY = 86_400_000
  let seed = 11
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  for (let d = 330; d >= 0; d--) {
    const at = Date.now() - d * DAY
    const weekday = new Date(at).getDay()
    if (rnd() > (d < 60 ? 0.9 : d < 160 ? 0.55 : 0.3) * (weekday === 0 || weekday === 6 ? 0.45 : 1)) continue
    const claude = Math.round((d < 40 ? 4_000_000 : 900_000) * (0.2 + rnd() * rnd() * 5))
    days[dayKey(at)] = { 'claude-opus-5-5': claude, ...(d < 16 || rnd() > 0.55 ? { 'deepseek-v4-flash': Math.round(claude * (0.05 + rnd() * 0.3)) } : {}) }
  }
  days[dayKey(Date.now() - 19 * DAY)] = { 'claude-opus-5-5': 412_000_000, 'deepseek-v4-flash': 9_000_000 }
  return { days, scanning: false }
}

/** A year of believable activity: busier lately, quiet weekends, a few streaks. */
function activityChats(projects: Project[]): Chat[] {
  const now = Date.now()
  const DAY = 86_400_000
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  const chats: Chat[] = []
  for (let d = 330; d >= 0; d--) {
    const at = now - d * DAY
    const weekday = new Date(at).getDay()
    const busy = d < 60 ? 0.85 : d < 160 ? 0.55 : 0.3
    if (rnd() > busy * (weekday === 0 || weekday === 6 ? 0.45 : 1)) continue
    const n = 1 + Math.floor(rnd() * (d < 40 ? 14 : 7))
    const p = projects[Math.floor(Math.pow(rnd(), 1.6) * projects.length)] ?? null
    chats.push({
      id: `hist_${d}`,
      projectId: p ? p.id : null,
      title: 'Past task',
      brain: rnd() > 0.82 ? 'deepseek' : 'claude',
      model: 'opus',
      access: 'full',
      timeline: [
        ...Array.from({ length: n }, (_, i) => ({ kind: 'user' as const, id: `hist_${d}_${i}`, text: 'x', at: at + i * 60_000 })),
        ...(rnd() > 0.5 ? [{ kind: 'changes' as const, id: `hist_${d}_c`, files: Array.from({ length: 1 + Math.floor(rnd() * 5) }, (_, i) => ({ name: `f${i}.ts`, additions: 1, deletions: 0 })), saved: true }] : [])
      ],
      running: false,
      needsYou: false,
      createdAt: at,
      updatedAt: at
    } as unknown as Chat)
  }
  return chats
}

type Ctx = { fullSidebar: (selected?: string | null, without?: string[]) => Promise<AppState>; iconProjects: Project[] }

export async function buildUx(name: string, h: Ctx): Promise<Scenario | null> {
  if (!(UX_SCENARIOS as readonly string[]).includes(name)) return null
  const base = await h.fullSidebar()
  const state: AppState = {
    ...base,
    projects: h.iconProjects.map((p) => ({ ...p })),
    settings: { ...base.settings, profile: { ...base.settings.profile, name: 'Morgan', bio: 'Builds websites and small apps for local businesses', accent: 'cobalt' } }
  }
  const host = { listCommands: async () => UX_CATALOG, newCommand: async (n: string) => `/Users/you/Helm/commands/${n}.md` }
  switch (name) {
    case 'ux-footer-menu':
      return { backend: localFakeBackend(), initialState: state, host, run: async () => (await wait(150), await clickSel('[data-sidebar-footer]'), await wait(200)) }
    case 'ux-more-menu':
      return { backend: localFakeBackend(), initialState: state, host, run: async () => (await wait(150), await clickSel('[data-nav-item="more"]'), await wait(200)) }
    case 'ux-edit-sidebar':
      return {
        backend: localFakeBackend(),
        initialState: state,
        host,
        run: async () => {
          await wait(150)
          await clickSel('[data-nav-item="more"]')
          await clickSel('[role^="menuitem"]', 'Edit sidebar menu')
          await wait(250)
        }
      }
    case 'ux-skills':
    case 'ux-skills-sheet':
      return {
        backend: localFakeBackend(),
        initialState: { ...state, settings: { ...state.settings, commands: { disabledSkills: ['claude-seo:seo-drift', 'stop'], disabledCommands: [] } } },
        initialUi: { page: 'skills' },
        host,
        run: async () => {
          await wait(400)
          if (name === 'ux-skills-sheet') await clickSel('[data-skill-card="game-dev"]')
          await wait(250)
        }
      }
    case 'ux-profile':
    case 'ux-profile-edit': {
      const hist = activityChats(state.projects)
      const activity = tokenActivity()
      return {
        backend: localFakeBackend(),
        initialState: { ...state, chats: { ...state.chats, ...Object.fromEntries(hist.map((c) => [c.id, c])) }, settingsPage: 'profile' },
        host: { ...host, tokenActivity: { get: async () => activity, onChange: () => () => undefined } },
        run: async () => {
          await wait(1100)
          if (name === 'ux-profile-edit') await clickSel('[data-profile-edit]')
          const cols = document.querySelectorAll<HTMLElement>('[data-heatmap] > div')
          const cell = cols[cols.length - 2]?.querySelectorAll<HTMLElement>('[data-day]')[3]
          cell?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
          await wait(300)
        }
      }
    }
    case 'ux-whats-new':
      return { backend: localFakeBackend(), initialState: state, initialUi: { page: 'whats-new' }, host, run: async () => wait(400) }
    case 'ux-placeholder':
      return { backend: localFakeBackend(), initialState: state, initialUi: { page: 'knowledge' }, host, run: async () => wait(300) }
    case 'ux-add-workspace':
      return { backend: localFakeBackend(), initialState: state, initialUi: { addWorkspace: { path: '/Users/you/Projects/harbor-bakery' } }, host, run: async () => wait(500) }
    case 'ux-chat-menu': {
      // A pinned task on top of Recent tasks, and the right-click menu on the next one.
      const recent = recentChats(state)
      const target = recent.find((c) => !c.running)
      const pin = recent.find((c) => c !== target)
      const chats = { ...state.chats, ...(pin ? { [pin.id]: { ...pin, pinned: true } } : {}) }
      return {
        backend: localFakeBackend(),
        initialState: { ...state, chats },
        host,
        run: async () => {
          await wait(200)
          const row = target && $(`[data-chat-row="${target.id}"]`)
          if (!row) throw new Error('no recent task row')
          const r = row.getBoundingClientRect()
          row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 70, clientY: r.top + r.height / 2 }))
          await wait(300)
        }
      }
    }
  }
  return null
}
