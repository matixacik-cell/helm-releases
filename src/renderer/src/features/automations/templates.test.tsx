// @vitest-environment jsdom
/**
 * Automation templates, the prefilled editors and the AI's proposal card, through
 * the real controller with a pretend automations API (nothing reaches main).
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AUTOMATION_ICONS,
  distinctIcons,
  guessIcon,
  PROMPT_PLACEHOLDER,
  scheduleProblem,
  templateInput,
  TEMPLATES,
  validateInput,
  type Automation,
  type AutomationInput,
  type AutomationProposal,
  type AutomationsApi,
  type AutomationsState
} from '@shared/automations'
import { FakeEngine, FAKE_PROPOSAL } from '@shared/fake-engine'
import type { EngineEvent } from '@shared/engine'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider, useController, type Controller } from '../../state/controller'
import { INITIAL_STATE, reducer, type AppState } from '../../state/store'
import type { Chat, Project } from '../../types'
import { applyEvent } from '../../lib/timeline'
import AutomationsPage from './Page'
import { ProposalCard } from './ProposalCard'
import { ICON_COMPONENTS } from './icons'
import { promptPreview, proposalContext, proposalInput } from './proposal'
import { setAutomationsApi, setAutomationsSnapshot } from './state'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PROJECT: Project = { id: 'p1', name: 'Client sites', path: '/Users/me/sites', color: 'blue' }
const PROPOSAL: AutomationProposal = { name: 'Weekly SEO check', prompt: '## Goal\nCheck titles.\n\n## Context\nThe live sites.\n\n## Steps\n1. Open\n2. Check\n\n## Never\nChange files.', schedule: { kind: 'weekly', days: [1], time: '9:00' } }

describe('templates', () => {
  it('about 8, each with its own id, name and icon, a description, a valid schedule and a full handoff', () => {
    expect(TEMPLATES.length).toBeGreaterThanOrEqual(8)
    for (const key of ['id', 'name', 'icon'] as const) expect(new Set(TEMPLATES.map((t) => t[key])).size).toBe(TEMPLATES.length)
    // The four first names stay (tests, the user's habits).
    expect(TEMPLATES.slice(0, 4).map((t) => t.name)).toEqual(['Morning site check', 'Yesterday in git', 'Lead list cleanup', 'Weekly dependency check'])
    for (const t of TEMPLATES) {
      expect(scheduleProblem(t.schedule), t.name).toBeNull()
      expect(AUTOMATION_ICONS).toContain(t.icon)
      expect(t.description.length, t.name).toBeGreaterThan(40)
      for (const h of ['## Goal', '## Context', '## Steps', '## Done when', '## Never']) expect(t.prompt, `${t.name}: ${h}`).toContain(h)
      expect(() => validateInput({ ...templateInput(t), brain: 'claude', model: 'sonnet', effort: 'medium' })).not.toThrow()
    }
  })

  it('every icon name has its own component (no two look the same)', () => {
    expect(Object.keys(ICON_COMPONENTS).sort()).toEqual([...AUTOMATION_ICONS].sort())
    expect(new Set(Object.values(ICON_COMPONENTS)).size).toBe(AUTOMATION_ICONS.length)
  })

  it('rows never repeat an icon: own icon first, else a guess, else the next spare', () => {
    const rows = [{ name: 'Site check', icon: 'scan-search' }, { name: 'Broken links' }, { name: 'Daily git recap' }, { name: 'Weird job' }, { name: 'Other weird job' }]
    const icons = distinctIcons(rows)
    expect(icons[0]).toBe('scan-search')
    expect(icons[2]).toBe('git-commit-horizontal')
    expect(new Set(icons).size).toBe(rows.length)
    expect(new Set(distinctIcons(Array.from({ length: AUTOMATION_ICONS.length }, (_, i) => ({ name: `Job ${i}` })))).size).toBe(AUTOMATION_ICONS.length)
    expect(guessIcon('Weekly SEO basics')).toBe('search-check')
    expect(guessIcon('Nightly thing', 'make a backup of the database')).toBe('hard-drive')
  })

  it('templateInput fills the editor with everything (+ the workspace when given)', () => {
    const t = TEMPLATES.find((x) => x.id === 'seo-basics')!
    expect(templateInput(t, '/w')).toEqual({ name: t.name, prompt: t.prompt, schedule: t.schedule, icon: t.icon, workspace: '/w' })
    expect('workspace' in templateInput(t)).toBe(false)
  })
})

describe('the AI proposal', () => {
  it('runs on the chat’s own brain/model, in the proposal’s folder else the chat’s workspace', () => {
    const chat = { brain: 'claude' as const, model: 'haiku', effort: 'low', projectId: 'p1' }
    const ctx = proposalContext(chat, [PROJECT], INITIAL_STATE.settings.models)
    expect(ctx).toEqual({ brain: 'claude', model: 'haiku', effort: 'low', workspace: '/Users/me/sites' })
    const input = proposalInput(PROPOSAL, ctx)
    expect(input).toMatchObject({ name: 'Weekly SEO check', workspace: '/Users/me/sites', access: 'full', icon: 'search-check', schedule: PROPOSAL.schedule })
    expect(proposalInput({ ...PROPOSAL, folder: '/x' }, ctx).workspace).toBe('/x')
    expect(proposalContext({ ...chat, projectId: null, model: undefined }, [PROJECT], INITIAL_STATE.settings.models).workspace).toBeNull()
    expect(promptPreview(PROPOSAL.prompt)).toEqual([
      { kind: 'label', text: 'Goal' },
      { kind: 'line', text: 'Check titles.' },
      { kind: 'label', text: 'Context' },
      { kind: 'line', text: 'The live sites.' },
      { kind: 'label', text: 'Steps' },
      { kind: 'line', text: '1. Open' }
    ])
    // Never # marks; a section with nothing under it and a trailing label are skipped; bold marks dropped.
    expect(promptPreview('# Title\n\n## Empty\n## **Goal**\nDo **this**.\n### Steps ###')).toEqual([
      { kind: 'label', text: 'Goal' },
      { kind: 'line', text: 'Do this.' }
    ])
    expect(promptPreview('Just a plain prompt.')).toEqual([{ kind: 'line', text: 'Just a plain prompt.' }])
    for (const tpl of TEMPLATES) expect(promptPreview(tpl.prompt).some((l) => l.text.includes('#')), tpl.name).toBe(false)
  })

  it('becomes one card per tool call that survives a replay; Created is remembered', () => {
    const chat: Chat = { id: 'c1', projectId: null, title: 'x', brain: 'claude', access: 'full', timeline: [], running: true, needsYou: false, createdAt: 0, updatedAt: 0 }
    const ev: EngineEvent = { type: 'automation-proposal', chatId: 'c1', id: 't1', proposal: PROPOSAL }
    const once = applyEvent(applyEvent(chat, ev), ev)
    expect(once.timeline).toEqual([{ kind: 'automation', id: 't1', proposal: PROPOSAL }])
    const s = reducer({ ...INITIAL_STATE, chats: { c1: once } }, { type: 'chat/automation-created', id: 'c1', itemId: 't1', automationId: 'a9' })
    expect(s.chats.c1!.timeline[0]).toMatchObject({ createdId: 'a9' })
  })

  it('the fake brain proposes when asked (e2e, screenshots)', async () => {
    const events: EngineEvent[] = []
    const chat = await new FakeEngine({ stepMs: 0 }).startChat({ chatId: 'c1', projectDir: '/tmp', access: 'full' } as never, (e) => events.push(e))
    await chat.send({ text: 'Use propose_automation: check my sites every weekday' })
    expect(events.find((e) => e.type === 'automation-proposal')).toMatchObject({ proposal: FAKE_PROPOSAL })
  })
})

/* ---------------------------------------------------------------- rendered */

const emptyState = (automations: Automation[] = []): AutomationsState => ({
  automations,
  runs: [],
  scheduler: { kind: 'in-app', registered: 0, problems: [], syncedAt: null },
  wake: { kind: 'none' },
  platform: 'darwin'
})

function fakeApi(saves: AutomationInput[]): AutomationsApi {
  const no = async () => undefined as never
  return {
    list: async () => emptyState(),
    save: async (input) => (saves.push(input), { ...validateInput(input), id: `a${saves.length}`, enabled: true, createdAt: 0, updatedAt: 0 }),
    remove: no,
    setEnabled: no,
    runNow: no,
    stopRun: no,
    repair: async () => emptyState(),
    setWake: async () => emptyState(),
    hello: () => undefined,
    dismiss: no,
    onChanged: () => () => undefined,
    onAdopt: () => () => undefined
  }
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let saves: AutomationInput[]
beforeEach(() => {
  saves = []
  setAutomationsApi(fakeApi(saves))
  setAutomationsSnapshot(emptyState())
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setAutomationsApi(null)
  setAutomationsSnapshot(null)
})

async function render(node: (ctl: Controller) => React.ReactNode, state: Partial<AppState> = {}) {
  let ctl!: Controller
  function Body() {
    ctl = useController()
    return <>{node(ctl)}</>
  }
  await act(async () => {
    root.render(
      <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={{ ...INITIAL_STATE, projects: [PROJECT], activeProjectId: 'p1', settings: { ...INITIAL_STATE.settings, appearance: { ...INITIAL_STATE.settings.appearance, look: classic ? 'standard' : 'codex' } }, ...state }}>
        <Body />
      </ControllerProvider>
    )
  })
  return () => ctl
}
/** These tests are the Classic page's; the sections layout's has its own test below. */
let classic = true

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)
const $$ = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)]
const click = (el: Element | null) => act(async () => (el as HTMLElement).click())
const settle = () => act(async () => new Promise((r) => setTimeout(r, 10)))

describe('Automations page', () => {
  it('workspace look: one title, three tabs, an empty state in the middle, quiet Use buttons', async () => {
    classic = false
    try {
      await render(() => <AutomationsPage />)
      expect($('h1')!.textContent).toBe('Automations')
      expect($$('[role="tab"]').map((t) => t.dataset.tab)).toEqual(['automations', 'templates', 'history'])
      expect($('[data-automations-empty]')!.textContent).toContain('No automations yet')
      await click($('[role="tab"][data-tab="templates"]'))
      expect($$('[data-template-card]')).toHaveLength(TEMPLATES.length)
      expect($$('[data-use-template]').every((b) => b.textContent === 'Use')).toBe(true)
    } finally {
      classic = true
    }
  })

  it('Templates tab: 2-column cards, unique icons; Use template -> "Create from template" fully filled -> Create', async () => {
    await render(() => <AutomationsPage />)
    // The empty state: 4 ideas, each its own icon, and the way to the rest.
    expect($$('[data-template]')).toHaveLength(4)
    expect(new Set($$('[data-template] [data-icon]').map((e) => e.dataset.icon)).size).toBe(4)
    await click($('[data-see-templates]'))
    expect($('[role="tab"][aria-selected="true"]')!.textContent).toBe(`Templates${TEMPLATES.length}`)
    expect($$('[data-template-card]')).toHaveLength(TEMPLATES.length)
    expect(new Set($$('[data-template-card] [data-icon]').map((e) => e.dataset.icon)).size).toBe(TEMPLATES.length)
    expect($('[data-template-card="seo-basics"]')!.textContent).toContain('Recommended: Tuesdays at 9:00')

    await click($('[data-use-template="seo-basics"]'))
    const t = TEMPLATES.find((x) => x.id === 'seo-basics')!
    expect($('[data-editor-title]')!.textContent).toBe('Create from template')
    expect($<HTMLInputElement>('[aria-label="Automation name"]')!.value).toBe(t.name)
    expect($<HTMLTextAreaElement>('[aria-label="Agent prompt"]')!.value).toBe(t.prompt)
    expect($('[aria-label^="Work in:"]')!.getAttribute('aria-label')).toBe('Work in: Client sites')
    await click($('[data-save-automation]'))
    await settle()
    expect(saves).toHaveLength(1)
    expect(saves[0]).toMatchObject({ name: t.name, prompt: t.prompt, schedule: t.schedule, icon: t.icon, workspace: PROJECT.path, brain: 'claude', model: INITIAL_STATE.settings.models.claude.model })
  })

  it('an idea card opens the same prefilled editor; New automation is empty with the handoff placeholder', async () => {
    await render(() => <AutomationsPage />)
    await click($('[data-template="Yesterday in git"]'))
    expect($('[data-editor-title]')!.textContent).toBe('Create from template')
    expect($<HTMLTextAreaElement>('[aria-label="Agent prompt"]')!.value).toBe(TEMPLATES[1]!.prompt)
    await click($('[aria-label="Close"]'))
    await click($('[data-new-automation]'))
    expect($('[data-editor-title]')!.textContent).toBe('New automation')
    const box = $<HTMLTextAreaElement>('[aria-label="Agent prompt"]')!
    expect(box.value).toBe('')
    expect(box.placeholder).toBe(PROMPT_PLACEHOLDER)
    expect(box.placeholder).toMatch(/^#Goal\nWhat should Tinihero get done each time\?/)
  })

  it('rows show one icon each, no repeats', async () => {
    const a = (id: string, name: string, icon?: Automation['icon']): Automation => ({
      ...validateInput({ name, prompt: 'x', brain: 'claude', model: 'sonnet', effort: 'medium', ...(icon ? { icon } : {}) }),
      id,
      enabled: true,
      createdAt: 0,
      updatedAt: 0
    })
    setAutomationsSnapshot(emptyState([a('1', 'Site check', 'scan-search'), a('2', 'Another site check', 'scan-search'), a('3', 'Thing')]))
    setAutomationsApi({ ...fakeApi(saves), list: async () => emptyState([a('1', 'Site check', 'scan-search'), a('2', 'Another site check', 'scan-search'), a('3', 'Thing')]) })
    await render(() => <AutomationsPage />)
    const icons = $$('[data-automation] [data-icon]').map((e) => e.dataset.icon)
    expect(icons).toHaveLength(3)
    expect(new Set(icons).size).toBe(3)
  })
})

describe('proposal card', () => {
  const chatWith = (): Chat => ({
    id: 'c1',
    projectId: 'p1',
    title: 'Ideas',
    brain: 'claude',
    access: 'full',
    model: 'haiku',
    effort: 'low',
    timeline: [{ kind: 'automation', id: 't1', proposal: PROPOSAL }],
    running: false,
    needsYou: false,
    createdAt: 0,
    updatedAt: 0
  })
  const card = (ctl: Controller) => {
    const c = ctl.state.chats.c1!
    const item = c.timeline[0] as Extract<Chat['timeline'][number], { kind: 'automation' }>
    return <ProposalCard chat={c} item={item} />
  }

  it('shows the schedule, folder, model and prompt; Create automation saves it and the card says Created', async () => {
    const get = await render(card, { chats: { c1: chatWith() } })
    const el = $('[data-proposal-card]')!
    expect(el.textContent).toContain('Weekly SEO check')
    expect(el.textContent).toContain('Every Monday at 9:00')
    expect(el.textContent).toContain('Client sites')
    expect(el.textContent).toContain('Haiku')
    expect($$('[data-preview-label]').map((e) => e.textContent)).toEqual(['Goal', 'Context', 'Steps'])
    expect($('[data-proposal-prompt]')!.textContent).not.toContain('#')
    await click($('[data-proposal-create]'))
    await settle()
    expect(saves).toEqual([proposalInput(PROPOSAL, proposalContext(chatWith(), [PROJECT], INITIAL_STATE.settings.models))])
    expect($('[data-proposal-card]')!.dataset.proposalState).toBe('created')
    expect($('[data-open-automations]')).not.toBeNull()
    expect(get().state.chats.c1!.timeline[0]).toMatchObject({ createdId: 'a1' })
  })

  it('Edit first opens the editor filled in; saving there marks the card Created too', async () => {
    await render(card, { chats: { c1: chatWith() } })
    await click($('[data-proposal-edit]'))
    expect($('[data-editor-title]')!.textContent).toBe('Edit before creating')
    expect($<HTMLInputElement>('[aria-label="Automation name"]')!.value).toBe('Weekly SEO check')
    expect($<HTMLTextAreaElement>('[aria-label="Agent prompt"]')!.value).toBe(PROPOSAL.prompt)
    await click($('[data-save-automation]'))
    await settle()
    expect(saves[0]).toMatchObject({ name: 'Weekly SEO check', schedule: PROPOSAL.schedule, workspace: PROJECT.path, model: 'haiku', icon: 'search-check' })
    expect($('[data-automation-editor]')).toBeNull()
    expect($('[data-proposal-card]')!.dataset.proposalState).toBe('created')
  })
})
