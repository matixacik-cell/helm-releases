/**
 * Task monitor data: plan events folded into the chat, the store (per-chat open
 * state, added sources, saved between launches), the recap cache, and the
 * panel's sections derived from a chat.
 */
import { describe, expect, it } from 'vitest'
import { normalizeSettings, DEFAULT_SETTINGS } from '@shared/settings'
import { INITIAL_STATE, loadState, newChat, reducer, saveState, type AppState } from '../../state/store'
import { applyEvent } from '../../lib/timeline'
import type { Chat, TimelineItem } from '../../types'
import { applyTodos, planProgress } from './plan'
import { buildMonitor, changedFiles, stepUrl, toolCounts, webPages } from './model'
import { answerRecap, cleanRecap, plainText, recapNeed, recapPrompt, RECAP_IDLE_MS, RECAP_MAX_CHARS } from './recap'
import { stepDetail, stepTitle } from './titles'
import { monitorOpen, sourceUrl } from './Panel'

const T0 = 1_700_000_000_000

function chatWith(timeline: TimelineItem[], extra: Partial<Chat> = {}): Chat {
  return { ...newChat(null, { brain: 'claude', access: 'full' }, 'Build me a bakery site', T0), timeline, ...extra }
}

describe('plan (todos events)', () => {
  it('replace keeps timestamps of unchanged items; merge adds, updates and removes by id', () => {
    let plan = applyTodos(undefined, 'replace', [{ id: '1', text: 'Read', status: 'in_progress' }, { id: '2', text: 'Write', status: 'pending' }], T0)
    expect(plan[0]).toEqual({ id: '1', text: 'Read', status: 'in_progress', startedAt: T0 })
    plan = applyTodos(plan, 'replace', [{ id: '1', text: 'Read', status: 'done' }, { id: '2', text: 'Write', status: 'in_progress' }], T0 + 5000)
    expect(plan[0]).toEqual({ id: '1', text: 'Read', status: 'done', startedAt: T0, doneAt: T0 + 5000 })
    expect(plan[1]).toMatchObject({ id: '2', status: 'in_progress' })
    plan = applyTodos(plan, 'merge', [{ id: '3', text: 'Test' }, { id: '2', status: 'done' }, { id: '1', status: 'removed' }], T0 + 9000)
    expect(plan.map((p) => `${p.id}:${p.status}`)).toEqual(['2:done', '3:pending'])
    expect(planProgress(plan)).toEqual({ done: 1, total: 2 })
    // A text-only update keeps the status.
    expect(applyTodos(plan, 'merge', [{ id: '3', text: 'Run the tests' }], T0)[1]).toMatchObject({ text: 'Run the tests', status: 'pending' })
  })

  it('a finished plan starts over when a new item arrives (a new job in the same chat)', () => {
    const done = applyTodos(undefined, 'merge', [{ id: '1', text: 'Old', status: 'done' }], T0)
    expect(applyTodos(done, 'merge', [{ id: '2', text: 'New job' }], T0).map((p) => p.text)).toEqual(['New job'])
    // Not finished: new items are added.
    const half = applyTodos(undefined, 'merge', [{ id: '1', text: 'Old', status: 'pending' }], T0)
    expect(applyTodos(half, 'merge', [{ id: '2', text: 'More' }], T0)).toHaveLength(2)
  })

  it('the timeline folds todos into chat.monitor.plan and keeps the raw tool name on steps', () => {
    let c = chatWith([])
    c = applyEvent(c, { type: 'todos', chatId: c.id, mode: 'replace', items: [{ id: '1', text: 'Plan it', status: 'pending' }] }, T0)
    c = applyEvent(c, { type: 'tool-start', chatId: c.id, id: 't', kind: 'read', title: 'Read a.ts', detail: 'src/a.ts', tool: 'Read' }, T0)
    expect(c.monitor?.plan).toEqual([{ id: '1', text: 'Plan it', status: 'pending' }])
    const step = c.timeline.flatMap((i) => (i.kind === 'tools' ? i.steps : []))[0]
    expect(step?.tool).toBe('Read')
  })
})

describe('store: per-chat monitor state', () => {
  const setup = (): { s: AppState; id: string } => {
    const chat = newChat(null, INITIAL_STATE.draft, 'hello', T0)
    return { s: reducer(INITIAL_STATE, { type: 'chat/create', chat }), id: chat.id }
  }

  it('open/close is remembered per chat; the default comes from Settings (fixed mode only)', () => {
    let { s, id } = setup()
    const tm = DEFAULT_SETTINGS.taskMonitor
    expect(monitorOpen(s.chats[id], tm)).toBe(false)
    expect(monitorOpen(s.chats[id], { ...tm, showByDefault: true })).toBe(true)
    expect(monitorOpen(s.chats[id], { ...tm, mode: 'floating', showByDefault: true })).toBe(false)
    s = reducer(s, { type: 'monitor/open', id, open: true })
    expect(monitorOpen(s.chats[id], tm)).toBe(true)
    s = reducer(s, { type: 'monitor/open', id, open: false })
    expect(monitorOpen(s.chats[id], { ...tm, showByDefault: true })).toBe(false)
  })

  it('an added source is kept once and told to the brain with the next message', () => {
    let { s, id } = setup()
    const source = { id: 'src1', kind: 'url' as const, value: 'https://docs.example.com/a', at: T0 }
    s = reducer(s, { type: 'monitor/add-source', id, source })
    s = reducer(s, { type: 'monitor/add-source', id, source: { ...source, id: 'src2' } })
    expect(s.chats[id]?.monitor?.sources).toHaveLength(1)
    expect(s.chats[id]?.pendingNote).toMatch(/added a web page as a source for this task: https:\/\/docs\.example\.com\/a/)
    s = reducer(s, { type: 'monitor/remove-source', id, sourceId: 'src1' })
    expect(s.chats[id]?.monitor?.sources).toEqual([])
  })

  it('/clear forgets the plan (the brain forgot it too) but keeps sources and the open state', () => {
    let { s, id } = setup()
    s = reducer(s, { type: 'monitor/open', id, open: true })
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'todos', chatId: id, mode: 'replace', items: [{ id: '1', text: 'x', status: 'pending' }] } })
    s = reducer(s, { type: 'chat/clear', id })
    expect(s.chats[id]?.monitor).toEqual({ open: true })
  })

  it('survives a restart: plan, recap, sources and open state are saved with the chat', () => {
    const mem = new Map<string, string>()
    ;(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v) }
    let { s, id } = setup()
    s = reducer(s, { type: 'monitor/open', id, open: true })
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'todos', chatId: id, mode: 'replace', items: [{ id: '1', text: 'Write the page', status: 'done' }] } })
    s = reducer(s, { type: 'monitor/recap', id, recap: { text: 'You were making a page.', turns: 2, at: T0, by: 'brain' } })
    s = reducer(s, { type: 'monitor/add-source', id, source: { id: 'a', kind: 'file', value: '/x/brief.pdf', at: T0 } })
    saveState(s)
    const back = loadState().chats[id]
    expect(back?.monitor?.open).toBe(true)
    expect(back?.monitor?.plan?.[0]).toMatchObject({ text: 'Write the page', status: 'done' })
    expect(back?.monitor?.recap?.text).toBe('You were making a page.')
    expect(back?.monitor?.sources?.[0]?.value).toBe('/x/brief.pdf')
    delete (globalThis as { localStorage?: unknown }).localStorage
  })

  it('settings: every section shows and it sits right of the task, whatever an older version saved', () => {
    const s = normalizeSettings({ taskMonitor: { mode: 'floating', showByDefault: true, openOnLongJobs: false, sections: { plan: false, bogus: true } } })
    expect(s.taskMonitor).toEqual({ ...DEFAULT_SETTINGS.taskMonitor, openOnLongJobs: false })
  })
})

const user = (id: string, text: string, at = T0): TimelineItem => ({ kind: 'user', id, text, at })
const answer = (id: string, text: string): TimelineItem => ({ kind: 'text', id, text, done: true })

describe('recap: once per idle chat, cached', () => {
  const twoTurns = () =>
    chatWith([user('u1', 'Make a bakery page'), answer('a1', 'Made **index.html** with a menu.'), { kind: 'changes', id: 'turn1', saved: true, files: [{ path: 'index.html', name: 'index.html', status: 'added', adds: 40, dels: 0 }] }, user('u2', 'Add prices'), answer('a2', 'Added prices to the menu. Next you could add photos.')], { updatedAt: T0 })

  it('only for an idle, finished chat; one turn = its answer, more = the brain; cached by finished turns', () => {
    const c = twoTurns()
    expect(recapNeed(c, T0 + 60_000)).toBe('none') // not idle yet
    expect(recapNeed(c, T0 + RECAP_IDLE_MS)).toBe('brain')
    expect(recapNeed({ ...c, running: true }, T0 + RECAP_IDLE_MS)).toBe('none')
    expect(recapNeed({ ...c, monitor: { recap: { text: 'x', turns: 2, at: T0, by: 'brain' } } }, T0 + RECAP_IDLE_MS)).toBe('none')
    expect(recapNeed({ ...c, monitor: { recap: { text: 'x', turns: 1, at: T0, by: 'brain' } } }, T0 + RECAP_IDLE_MS)).toBe('brain')
    const one = chatWith([user('u1', 'hi'), answer('a1', 'Hello there. How can I help?')], { updatedAt: T0 })
    expect(recapNeed(one, T0 + RECAP_IDLE_MS)).toBe('answer')
    expect(recapNeed(chatWith([user('u1', 'hi')], { updatedAt: T0 }), T0 + RECAP_IDLE_MS)).toBe('none')
  })

  it('the answer recap: first two sentences, plain text, + files changed', () => {
    const r = answerRecap(twoTurns(), T0)
    expect(r).toEqual({ text: 'Added prices to the menu. Next you could add photos. 1 file changed so far.', turns: 2, at: T0, by: 'answer' })
    expect(plainText('## Done\n- **Made** `a.ts` and [docs](http://x)')).toBe('Done Made a.ts and docs')
  })

  it('the brain prompt holds the goal and the turns, newest kept when long; the reply is cut to 3 sentences', () => {
    const p = recapPrompt(twoTurns())
    expect(p).toMatch(/Task: Make a bakery page/)
    expect(p).toMatch(/User: Add prices\nAI: Added prices/)
    expect(p).toMatch(/Files changed: index\.html/)
    const long = chatWith(Array.from({ length: 40 }, (_, i) => [user(`u${i}`, `request ${i} ${'x'.repeat(380)}`), answer(`a${i}`, `did ${i}`)]).flat())
    const lp = recapPrompt(long)
    expect(lp.length).toBeLessThan(RECAP_MAX_CHARS + 1200)
    expect(lp).toMatch(/request 39/)
    expect(lp).toMatch(/earlier turns left out/)
    expect(cleanRecap('**Recap:** One. Two! Three? Four.\n\nFive.')).toBe('Recap: One. Two! Three?')
    expect(cleanRecap('You asked for a page. Tinihero built menu.html and index.html. Next: photos. More.')).toBe('You asked for a page. Tinihero built menu.html and index.html. Next: photos.')
  })
})

describe('panel model', () => {
  const steps = (s: Partial<import('../../types').ToolStep>[]): TimelineItem => ({
    kind: 'tools',
    id: 'g',
    steps: s.map((x, i) => ({ id: `s${i}`, kind: 'other', title: 'x', status: 'ok', ...x }))
  })

  it('goal, latest-turn steps with plain titles, tool counts, web pages, files read, files changed, artifacts', () => {
    const c = chatWith(
      [
        user('u1', 'Make the bakery site\nwith a menu'),
        steps([{ kind: 'read', title: 'Read old.md', detail: '/site/old.md', tool: 'Read' }]),
        answer('a1', 'ok'),
        { kind: 'changes', id: 'turn1', saved: true, files: [{ path: 'site/index.html', name: 'index.html', status: 'added', adds: 40, dels: 0 }, { path: 'site/a.css', name: 'a.css', status: 'added', adds: 5, dels: 0 }] },
        user('u2', 'now check the docs'),
        steps([
          { kind: 'bash', title: 'Ran npm test', detail: 'npm test', tool: 'Bash' },
          { kind: 'bash', title: 'Ran curl -s https://docs.example.com/guide', detail: 'curl -s https://docs.example.com/guide', tool: 'bash' },
          { kind: 'other', title: 'Opened localhost:3000 in the browser', detail: '{"url":"http://localhost:3000"}', tool: 'mcp__helm-browser__browser_navigate' },
          { kind: 'other', title: 'Read the page in the browser', tool: 'mcp__helm-browser__browser_snapshot' },
          { kind: 'read', title: 'Read notes.md', detail: '/site/notes.md', tool: 'Read', status: 'running', startedAt: T0 }
        ]),
        { kind: 'changes', id: 'turn2', saved: true, files: [{ path: 'site/a.css', name: 'a.css', status: 'modified', adds: 2, dels: 1 }] }
      ],
      { running: true }
    )
    const m = buildMonitor(c, T0 + 12_000)
    expect(m.goal).toBe('Make the bakery site')
    expect(m.steps.map((s) => s.title)).toEqual(['Ran the tests', 'Read docs.example.com/guide', 'Opened localhost:3000 in the browser', 'Read the page in the browser', 'Read notes.md'])
    expect(m.tools).toEqual([
      { key: 'browser', label: 'Browser', count: 2 },
      { key: 'read', label: 'Read', count: 1 },
      { key: 'terminal', label: 'Terminal', count: 1 },
      { key: 'web', label: 'Web', count: 1 }
    ])
    expect(m.pages.map((p) => `${p.from}:${p.label}`)).toEqual(['step:docs.example.com/guide', 'step:localhost:3000'])
    expect(m.readFiles.map((f) => f.name)).toEqual(['old.md', 'notes.md'])
    expect(m.files.map((f) => `${f.name}:${f.status}:${f.turnId}`)).toEqual(['a.css:modified:turn2', 'index.html:added:turn1'])
    expect(m.artifacts.map((r) => r.kind === 'file' && r.file.name)).toEqual(['index.html'])
    expect(m.files.find((f) => f.name === 'a.css')).toMatchObject({ adds: 7, dels: 1, created: true })
    expect(m.turns).toBe(1)
  })

  it('the links its answers cite join the pages (once, after the ones it opened)', () => {
    const c = chatWith([
      user('u1', 'research'),
      steps([{ kind: 'bash', title: 'Read github.com/a/b', detail: 'helm-web read https://github.com/a/b', tool: 'bash' }]),
      answer('a1', 'See [the repo](https://github.com/a/b) and https://docs.rs/serde/. Example: `curl https://x.dev`')
    ])
    const m = buildMonitor(c, T0)
    expect(m.pages.map((p) => `${p.from}:${p.url}`)).toEqual(['step:https://github.com/a/b', 'answer:https://docs.rs/serde/'])
    expect(m.tools).toEqual([{ key: 'web', label: 'Web', count: 1 }])
  })

  it('pages only from steps that open or fetch; undone files leave Results; counts by family', () => {
    expect(stepUrl({ kind: 'bash', title: 'Ran echo https://x.com', detail: 'echo https://x.com' })).toBeUndefined()
    expect(stepUrl({ kind: 'bash', title: 'Opened localhost:5173 in the browser', detail: 'helm-browser navigate localhost:5173' })).toBe('http://localhost:5173')
    expect(stepUrl({ kind: 'other', title: 'Opened https://a.com', detail: '{"url":"https://a.com/x"}', tool: 'WebFetch' })).toBe('https://a.com/x')
    expect(webPages([{ id: '1', kind: 'other', title: 'Opened https://a.com', detail: 'https://a.com', tool: 'WebFetch', status: 'ok' }, { id: '2', kind: 'other', title: 'Opened https://a.com', detail: 'https://a.com', tool: 'WebFetch', status: 'ok' }])[0]?.count).toBe(2)
    expect(changedFiles([{ kind: 'changes', id: 't', saved: true, files: [{ path: 'a', name: 'a', status: 'added', adds: 1, dels: 0 }], undone: { restored: ['a'], skipped: [] } }])).toEqual([])
    expect(toolCounts([{ id: '1', kind: 'other', title: 'x', status: 'ok', tool: 'mcp__figma__get_design' }])).toEqual([{ key: 'mcp:figma', label: 'figma', count: 1 }])
    expect(stepTitle({ kind: 'bash', title: 'Ran git commit -m x', detail: 'cd /x && git commit -m x' })).toBe('Made a git save')
    expect(stepTitle({ kind: 'bash', title: 'Ran ./weird.sh', detail: './weird.sh' })).toBe('Ran weird.sh')
    expect(stepDetail({ kind: 'other', title: 'x', detail: '{"url":"http://localhost:3000/menu.html","x":true}' })).toBe('http://localhost:3000/menu.html')
    expect(stepDetail({ kind: 'other', title: 'x', detail: '{}' })).toBeUndefined()
    expect(stepDetail({ kind: 'bash', title: 'x', detail: 'npm test' })).toBe('npm test')
  })

  it('a command running 8 s+ in a running turn shows as a background command', () => {
    const c = chatWith([user('u1', 'run the dev server'), steps([{ kind: 'bash', title: 'Ran npm run dev', detail: 'npm run dev', status: 'running', startedAt: T0 }])], { running: true })
    expect(buildMonitor(c, T0 + 3_000).longCommands).toHaveLength(0)
    expect(buildMonitor(c, T0 + 9_000).longCommands.map((s) => s.title)).toEqual(['Started the site'])
    expect(buildMonitor({ ...c, running: false }, T0 + 9_000).longCommands).toHaveLength(0)
  })

  it('"+" accepts web addresses only', () => {
    expect(sourceUrl('https://example.com/a')).toBe('https://example.com/a')
    expect(sourceUrl('localhost:3000/x')).toBe('http://localhost:3000/x')
    expect(sourceUrl('docs.python.org/3/')).toBe('https://docs.python.org/3/')
    expect(sourceUrl('not a link')).toBeNull()
    expect(sourceUrl('javascript:alert(1)')).toBeNull()
  })
})
