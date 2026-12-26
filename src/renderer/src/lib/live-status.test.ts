import { describe, expect, it } from 'vitest'
import { liveTitle } from '@shared/step-titles'
import { codeFromWrite } from '@shared/step-code'
import type { Chat, TimelineItem, ToolStep } from '../types'
import { findMatches } from './find-in-chat'
import { lastSaid, liveDoing, turnSeed } from './live-status'
import { savedChat, SAVED_CODE_PER_CHAT } from './saved-chat'
import { rollupLabel, stepSegments } from './step-rollup'
import { applyEvent, toolGroupLabel } from './timeline'
import { setSkillCatalog, skillOfStep } from './skill-names'

const chat = (timeline: TimelineItem[], extra: Partial<Chat> = {}): Chat => ({ id: 'c', projectId: null, title: 't', brain: 'claude', access: 'full', timeline, running: true, needsYou: false, createdAt: 1, updatedAt: 1, ...extra })
const user: TimelineItem = { kind: 'user', id: 'u1', text: 'go', at: 1 }
const step = (id: string, kind: ToolStep['kind'], title: string, status: ToolStep['status'] = 'ok', extra: Partial<ToolStep> = {}): ToolStep => ({ id, kind, title, status, ...extra })
const tools = (...steps: ToolStep[]): TimelineItem => ({ kind: 'tools', id: `g${steps[0]!.id}`, steps })
const text = (t: string, done = true): TimelineItem => ({ kind: 'text', id: `t${t}`, text: t, done })

describe('liveDoing', () => {
  it('only repeats a native agent title where the step itself is out of sight', () => {
    const title = 'Running a subagent: Count the files'
    const c = chat([user, tools(step('agent', 'other', title, 'running', { tool: 'Agent' }))])
    expect(liveDoing(c, true)).toBe('')
    expect(liveDoing(c)).toBe(title)
  })

  it('walks its order and is never bare Thinking', () => {
    expect(liveDoing(chat([user]))).toBe('Reading your message')
    expect(liveDoing(chat([user, text('Now looking')]))).toBe('Working out the next step')
    expect(liveDoing(chat([user, tools(step('1', 'read', 'Read Header.tsx'))]))).toBe('Going over Header.tsx')
    expect(liveDoing(chat([user, tools(step('1', 'bash', 'Ran the tests'))]))).toBe('Looking at the result of running the tests')
    const plan = { monitor: { plan: [{ id: '1', text: 'Add the button', status: 'in_progress' as const }] } }
    expect(liveDoing(chat([user, tools(step('1', 'read', 'Read a'))], plan))).toBe('Add the button')
    expect(liveDoing(chat([user, tools(step('1', 'read', 'Read a')), text('Writ', false)], plan))).toBe('Writing the answer')
    expect(liveDoing(chat([user, tools(step('1', 'read', 'Read Header.tsx', 'running')), text('x', false)], plan))).toBe('Reading Header.tsx')
  })
  it('truncates cleanly', () => {
    const d = liveDoing(chat([user, tools(step('1', 'read', `Read ${'word '.repeat(40)}`, 'running'))]))
    expect(d.length).toBeLessThanOrEqual(64)
    expect(d.endsWith('…')).toBe(true)
    expect(d).not.toMatch(/\s…$/)
  })
  it('names steps in the present', () => {
    expect(liveTitle('Read Header.tsx')).toBe('Reading Header.tsx')
    expect(liveTitle('Checked GitHub (a/b)')).toBe('Checking GitHub (a/b)')
    expect(liveTitle('Ran npm test')).toBe('Running npm test')
    expect(liveTitle('Something else')).toBe('Something else')
  })
})

describe('lastSaid + seed', () => {
  it('the last finished line only, without markdown', () => {
    expect(lastSaid(chat([user, text('**Now** fixing it\nmore'), text('half a sent', false)]))).toBe('Now fixing it')
    expect(lastSaid(chat([user]))).toBeUndefined()
  })
  it('a new turn is a new seed', () => {
    const a = chat([user])
    const b = chat([user, { kind: 'user', id: 'u2', text: 'more', at: 2 }])
    expect(turnSeed(a)).not.toBe(turnSeed(b))
  })
})

describe('rolling steps up', () => {
  it('splits at code and running steps', () => {
    const code = codeFromWrite('a.ts', 'x')
    const segs = stepSegments([step('1', 'read', 'Read a'), step('2', 'bash', 'Ran b'), step('3', 'edit', 'Edited c', 'ok', { code }), step('4', 'read', 'Read d'), step('5', 'bash', 'Ran e', 'running')])
    expect(segs.map((s) => s.kind)).toEqual(['roll', 'code', 'roll', 'live'])
    expect(segs[0]).toMatchObject({ key: '1' })
  })
  it('says it like the terminal', () => {
    expect(rollupLabel([step('1', 'read', 'a'), step('2', 'read', 'b'), step('3', 'bash', 'c')])).toBe('Read 2 files, ran 1 command')
    expect(rollupLabel([step('1', 'search', 'a'), step('2', 'other', 'b'), step('3', 'bash', 'c', 'failed')])).toBe('Searched 1 time, ran 1 command, used 1 tool, 1 failed')
  })
})

describe('code on the timeline', () => {
  const code = codeFromWrite('Header.tsx', 'useThemeOnly\nb')
  const start = applyEvent(chat([user]), { type: 'tool-start', chatId: 'c', id: 's', kind: 'write', title: 'Wrote Header.tsx', code })
  const step0 = () => (start.timeline[1] as Extract<TimelineItem, { kind: 'tools' }>).steps[0]!
  it('arrives with the tool call, and goes when the edit failed', () => {
    expect(step0().code).toEqual(code)
    const failed = applyEvent(start, { type: 'tool-end', chatId: 'c', id: 's', ok: false, summary: 'No such text' })
    expect((failed.timeline[1] as Extract<TimelineItem, { kind: 'tools' }>).steps[0]!.code).toBeUndefined()
  })
  it('the code is never searched, the row is', () => {
    expect(findMatches(start.timeline, 'useThemeOnly')).toHaveLength(0)
    expect(findMatches(start.timeline, 'Writing Header')).toHaveLength(1)
  })
  it('turn tokens come only from the brain and clear at turn end', () => {
    expect(start.turnTokens).toBeUndefined()
    const used = applyEvent(start, { type: 'usage', chatId: 'c', usedTokens: 900, limitTokens: 1000, turnOutputTokens: 321 })
    expect(used.turnTokens).toBe(321)
    expect(applyEvent(used, { type: 'turn-done', chatId: 'c', reason: 'complete' }).turnTokens).toBeUndefined()
  })
})

describe('what gets saved', () => {
  const big = (id: string) => step(id, 'write', 'w', 'ok', { code: codeFromWrite(`${id}.txt`, Array.from({ length: 15 }, () => 'y'.repeat(2000)).join('\n')) })
  it('a chat with little code is the same object', () => {
    const c = chat([user, tools(big('1'))])
    expect(savedChat(c)).toBe(c)
  })
  it('keeps the newest code inside the budget', () => {
    const c = chat([user, ...Array.from({ length: 20 }, (_, i) => tools(big(`s${i}`)))])
    const saved = savedChat(c)
    const kept = saved.timeline.flatMap((i) => (i.kind === 'tools' ? i.steps : [])).filter((s) => s.code)
    expect(kept.length).toBeLessThan(20)
    expect(kept.length * 30_000).toBeLessThanOrEqual(SAVED_CODE_PER_CHAT)
    expect(kept.at(-1)!.id).toBe('s19')
    expect(c.timeline.flatMap((i) => (i.kind === 'tools' ? i.steps : [])).every((s) => s.code)).toBe(true)
    expect(JSON.stringify(savedChat(c, true))).not.toContain('yyyy')
  })
})

describe('skills', () => {
  const places = {
    'Tinihero built-in': '/Applications/Helm.app/Contents/Resources/skills/taste/SKILL.md',
    'his ~/.claude/skills': '/Users/you/.claude/skills/grilling/SKILL.md',
    'a plugin skill': '/Users/you/.claude/plugins/cache/official/frontend-design/1.1.1/skills/frontend-design/SKILL.md'
  }
  const folder = (p: string) => p.split('/').at(-2)!
  it.each(Object.entries(places))('%s: found on both brains, read tool or a shell read', (_where, path) => {
    // Claude Read and Pi read both carry the file in `detail`.
    expect(skillOfStep({ kind: 'read', detail: path })).toBe(folder(path))
    // Claude Bash / Pi bash: cat, head, sed -n, quoted with spaces, after a cd.
    expect(skillOfStep({ kind: 'bash', detail: `cat ${path}` })).toBe(folder(path))
    expect(skillOfStep({ kind: 'bash', detail: `head -n 80 "${path.replace('/Users/you', '/Users/you/My Stuff')}"` })).toBe(folder(path))
    expect(skillOfStep({ kind: 'bash', detail: `cd /tmp && sed -n '1,120p' '${path}'` })).toBe(folder(path))
  })
  it('Windows paths and a relative one', () => {
    expect(skillOfStep({ kind: 'read', detail: 'C:\\Program Files\\Helm\\resources\\skills\\pdf\\SKILL.md' })).toBe('pdf')
    expect(skillOfStep({ kind: 'read', detail: 'skills/writing/SKILL.md' })).toBe('writing')
  })
  it('is not fooled', () => {
    expect(skillOfStep({ kind: 'read', detail: '/w/skills/taste/scripts/check.py' })).toBeUndefined()
    expect(skillOfStep({ kind: 'read', detail: '/w/docs/SKILL.md' })).toBeUndefined()
    expect(skillOfStep({ kind: 'edit', detail: places['his ~/.claude/skills'] })).toBeUndefined()
    expect(skillOfStep({ kind: 'bash', detail: `rm ${places['Tinihero built-in']}` })).toBeUndefined()
    expect(skillOfStep({ kind: 'bash', detail: `echo hi > ${places['Tinihero built-in']}` })).toBeUndefined()
  })
  it('uses the Skills page name when the catalog knows it', () => {
    setSkillCatalog({ skills: [{ name: 'official:frontend-design', source: 'official', description: '', path: places['a plugin skill'] }, { name: 'taste', description: '', path: '/elsewhere/Resources/skills/taste/SKILL.md' }], commands: [], commandsDir: '' } as never)
    expect(skillOfStep({ kind: 'read', detail: places['a plugin skill'] })).toBe('frontend-design')
    expect(skillOfStep({ kind: 'read', detail: places['Tinihero built-in'] })).toBe('taste')
    setSkillCatalog(null)
  })
  it('its own row, the live line, the summary, Find', () => {
    const read = step('k', 'read', 'Read SKILL.md', 'running', { detail: places['Tinihero built-in'] })
    expect(liveDoing(chat([user, tools(read)]))).toBe('Reading the taste skill')
    const done = { ...read, status: 'ok' as const }
    expect(liveDoing(chat([user, tools(done)]))).toBe('Following the taste skill')
    const steps = [done, step('2', 'read', 'Read a.ts'), step('3', 'read', 'Read b.ts')]
    expect(stepSegments(steps).map((s) => s.kind)).toEqual(['skill', 'roll'])
    expect(toolGroupLabel(steps)).toBe('Used the taste skill, read 2 files')
    expect(toolGroupLabel([done])).toBe('Used the taste skill')
    expect(findMatches([tools(...steps)], 'Used the taste')).toHaveLength(1)
  })
})
