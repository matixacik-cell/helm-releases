import { describe, expect, it } from 'vitest'
import { effortOption, parseEffort } from '@shared/models'
import { argItems, browserUrl, BUILTINS, buildItems, filterItems, menuKey, menuRows, parseSlash, withSkills } from './slash'

const catalog = {
  skills: [
    { name: 'website-design', description: 'MANDATORY router before ANY website or UI work', path: '/h/.claude/skills/website-design/SKILL.md' },
    { name: 'grilling', description: 'Interview the user relentlessly about a plan', path: '/h/.claude/skills/grilling/SKILL.md' },
    { name: 'review', description: 'a skill that clashes with a built-in', path: '/h/.claude/skills/review/SKILL.md' }
  ],
  commands: [
    { name: 'fix-typos', description: 'Fix spelling', path: '/h/Helm/commands/fix-typos.md', body: 'Fix every typo.' },
    { name: 'grilling', description: 'clashes with a skill', path: '/h/Helm/commands/grilling.md', body: 'x' }
  ],
  commandsDir: '/h/Helm/commands'
}
const ctx = { brain: 'claude' as const, effort: 'high', access: 'full' }

describe('slash menu: parsing the composer text', () => {
  it('only a leading "/" on one line opens it', () => {
    expect(parseSlash('/')).toEqual({ stage: 'name', query: '' })
    expect(parseSlash('/Co')).toEqual({ stage: 'name', query: 'co' })
    expect(parseSlash('/effort hi')).toEqual({ stage: 'arg', command: 'effort', query: 'hi' })
    expect(parseSlash('/browser ')).toEqual({ stage: 'arg', command: 'browser', query: '' })
    expect(parseSlash('hello /new')).toBeNull()
    expect(parseSlash(' /new')).toBeNull()
    expect(parseSlash('/new\nmore')).toBeNull()
    expect(parseSlash('')).toBeNull()
  })
})

// + Enter on the user's own server answered "Choose an effort level". Enter runs the marked row.
describe('/effort typed as the user types it', () => {
  it.each([
    ['deepseek', 'helm-custom/bleeding_edge', 'think-high'], ['deepseek', 'helm-custom/zz-test', 'think-high'],
    ['deepseek', 'moonshotai/kimi-k3.1-pro', 'high'], ['deepseek', 'moonshotai-plan/k3.1-pro', 'high'], ['claude', 'opus', 'high']
  ] as const)('%s %s: the marked row sets High', (brain, model, stored) => {
    const rows = menuRows('/effort high', buildItems(catalog), { brain, model, effort: 'off', access: 'full' })
    expect(rows.map((r) => (r.kind === 'arg' ? parseEffort(brain, r.value, model) : undefined))).toEqual([stored])
    expect(effortOption(brain, stored, model).label).toBe('High')
  })
})

describe('slash menu: items and filtering', () => {
  const items = buildItems(catalog)

  it('built-ins first, then skills, then the user\'s commands; files never shadow a built-in or each other', () => {
    expect(items.slice(0, BUILTINS.length).every((i) => i.kind === 'builtin')).toBe(true)
    expect(items.filter((i) => i.name === 'review')).toHaveLength(1)
    expect(items.find((i) => i.name === 'review')?.kind).toBe('builtin')
    expect(items.filter((i) => i.name === 'grilling').map((i) => i.kind)).toEqual(['skill'])
    expect(items.at(-1)).toMatchObject({ kind: 'custom', name: 'fix-typos', body: 'Fix every typo.' })
    expect(BUILTINS.map((b) => b.name)).toEqual(['new', 'model', 'effort', 'plan', 'goal', 'access', 'clear', 'compact', 'undo', 'review', 'browser', 'stop', 'join', 'mcp', 'connectors', 'skills', 'help'])
    expect(buildItems(null)).toHaveLength(BUILTINS.length)
  })

  it('empty query = everything; prefix matches beat substring beat description', () => {
    expect(filterItems(items, '')).toHaveLength(items.length)
    expect(filterItems(items, 'c').map((i) => i.name).slice(0, 2)).toEqual(['clear', 'compact'])
    const web = filterItems(items, 'web')
    expect(web[0]?.name).toBe('website-design')
    const des = filterItems(items, 'design').map((i) => i.name)
    expect(des[0]).toBe('website-design') // name contains
    expect(filterItems(items, 'spelling').map((i) => i.name)).toEqual(['fix-typos']) // description
    expect(filterItems(items, 'zzz')).toEqual([])
    expect(filterItems(items, 'COMP').map((i) => i.name)).toEqual(['compact'])
  })

  it('argument rows for /effort follow the brain; /access has two', () => {
    expect(argItems('effort', '', ctx).map((r) => r.name)).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max'])
    expect(argItems('effort', '', ctx).find((r) => r.kind === 'arg' && r.selected)?.name).toBe('High')
    expect(argItems('effort', 'ex', ctx).map((r) => r.name)).toEqual(['Extra high'])
    expect(argItems('effort', 'x', ctx).map((r) => r.name)).toEqual(['Extra high'])
    expect(argItems('effort', '', { ...ctx, brain: 'deepseek', effort: 'low' }).map((r) => r.name)).toEqual(['Off', 'Low', 'High', 'Max'])
    expect(argItems('access', 'a', ctx).map((r) => r.name)).toEqual(['Ask for approval'])
    expect(argItems('access', 'bypass', ctx)).toMatchObject([{ kind: 'arg', value: 'full' }])
    expect(argItems('browser', 'localhost', ctx)).toEqual([])
    expect(menuRows('/effort m', items, ctx).map((r) => r.name)).toEqual(['Medium', 'Max'])
    expect(menuRows('/new', items, ctx).map((r) => r.name)).toEqual(['new'])
    expect(menuRows('plain text', items, ctx)).toEqual([])
  })
})

describe('slash menu: keyboard', () => {
  it('arrows wrap, Enter picks, Tab completes, Shift+Tab goes up, Escape closes', () => {
    expect(menuKey('ArrowDown', 0, 3)).toEqual({ action: 'move', index: 1 })
    expect(menuKey('ArrowDown', 2, 3)).toEqual({ action: 'move', index: 0 })
    expect(menuKey('ArrowUp', 0, 3)).toEqual({ action: 'move', index: 2 })
    expect(menuKey('Enter', 1, 3)).toEqual({ action: 'pick', index: 1 })
    expect(menuKey('Tab', 2, 3)).toEqual({ action: 'complete', index: 2 })
    expect(menuKey('Tab', 0, 3, { shift: true })).toEqual({ action: 'move', index: 2 })
    expect(menuKey('Escape', 0, 3)).toEqual({ action: 'close' })
  })

  it('lets keys through when there is nothing to pick, while composing, and for Shift+Enter', () => {
    expect(menuKey('Enter', 0, 0)).toEqual({ action: 'none' })
    expect(menuKey('Enter', 0, 3, { composing: true })).toEqual({ action: 'none' })
    expect(menuKey('Enter', 0, 3, { shift: true })).toEqual({ action: 'none' })
    expect(menuKey('a', 0, 3)).toEqual({ action: 'none' })
    // A stale highlight (the list got shorter) is clamped.
    expect(menuKey('Enter', 9, 2)).toEqual({ action: 'pick', index: 1 })
  })
})

describe('skills and urls', () => {
  it('skill chips tell the brain to read the SKILL.md first', () => {
    expect(withSkills('Make the hero nicer', [])).toBe('Make the hero nicer')
    expect(withSkills('Make the hero nicer', [{ name: 'website-design', path: '/h/s/SKILL.md' }])).toBe(
      'Use the skill "website-design" for this message: first read /h/s/SKILL.md and follow it.\n\nMake the hero nicer'
    )
  })

  it('/browser addresses', () => {
    expect(browserUrl('localhost:3000')).toBe('http://localhost:3000')
    expect(browserUrl('127.0.0.1:8080/a')).toBe('http://127.0.0.1:8080/a')
    expect(browserUrl('example.com')).toBe('https://example.com')
    expect(browserUrl('http://x.test')).toBe('http://x.test')
    expect(browserUrl('  ')).toBe('')
  })
})
