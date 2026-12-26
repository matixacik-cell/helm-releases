import { describe, expect, it } from 'vitest'
import type { Dot } from './data'
import { dotGroups, dotList, dotPreview } from './sidebar-list'

const dot = (id: string, more: Partial<Dot> = {}): Dot => ({ id, name: id.charAt(0).toUpperCase() + id.slice(1), doing: `${id} is idle`, ...more }) as Dot

describe('dotList', () => {
  const dots = [dot('ceo'), dot('content', { group: 'Agency' }), dot('morgan', { pinned: true }), dot('harbor', { pinned: true, group: 'Agency' }), dot('mats'), dot('old', { hidden: true }), dot('sales', { group: 'Sales' })]

  it('puts pinned dots on top and the rest in their sections, Unassigned last', () => {
    const l = dotList(dots)
    expect(l.pinned.map((d) => d.id)).toEqual(['morgan', 'harbor'])
    expect(l.sections.map((s) => [s.title, s.dots.map((d) => d.id)])).toEqual([
      ['Agency', ['content']],
      ['Sales', ['sales']],
      ['Unassigned', ['ceo', 'mats']]
    ])
  })

  it('leaves hidden dots out until a search finds them', () => {
    expect(dotList(dots).sections.flatMap((s) => s.dots).some((d) => d.id === 'old')).toBe(false)
    expect(dotList(dots, 'ol').sections[0]?.dots.map((d) => d.id)).toEqual(['old'])
    expect(dotList(dots, 'agency').sections[0]?.dots.map((d) => d.id)).toEqual(['content', 'harbor'])
    expect(dotList(dots, 'nobody').sections).toEqual([])
  })

  it('has no empty Unassigned section', () => {
    expect(dotList([dot('a', { group: 'Agency' })]).sections.map((s) => s.title)).toEqual(['Agency'])
  })

  it('lists each group once, in first-seen order', () => {
    expect(dotGroups(dots)).toEqual(['Agency', 'Sales'])
  })
})

describe('dotPreview', () => {
  it('is its last words on one line, without dot markup or markdown', () => {
    const chat = { timeline: [
      { kind: 'user', id: 'u', text: 'hi' },
      { kind: 'text', id: 'a', done: true, text: 'Got **$2k** in.\n\nWhich tool is it?\n[helm-dot-setup] {"x":1}' }
    ] } as never
    expect(dotPreview(dot('a'), chat)).toBe('Got $2k in. Which tool is it?')
  })

  it('skips trigger dividers and falls back to what the dot is doing', () => {
    const chat = { timeline: [{ kind: 'user', id: 'u', text: 'internal', trigger: 'Every Monday' }] } as never
    expect(dotPreview(dot('pip'), chat)).toBe('pip is idle')
    expect(dotPreview(dot('pip'), undefined)).toBe('pip is idle')
  })

  it('stops at a /clear divider', () => {
    const chat = { hiddenThrough: 'c', timeline: [{ kind: 'text', id: 'a', done: true, text: 'old' }, { kind: 'marker', id: 'c', label: 'Cleared' }] } as never
    expect(dotPreview(dot('pip'), chat)).toBe('pip is idle')
  })
})
