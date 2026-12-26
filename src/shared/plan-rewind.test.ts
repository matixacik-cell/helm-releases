import { describe, expect, it } from 'vitest'
import { parsePlan, planHeadline, planSlug, planPrompt, PLAN_INSTRUCTION } from './plan'
import { cutFor, summaryNote } from './rewind'
import { expandAnnotations, type Annotation } from './annotate'

describe('plan parsing', () => {
  it('reads the five sections from markdown headings', () => {
    const p = parsePlan("# Plan: add hello.txt\n\n## Goal\nA file.\n\n## Files\n- hello.txt\n\n## Steps\n1. Write\n\n## Risks\nNone\n\n## How we'll check it\nRead it back")
    expect(p.title).toBe('add hello.txt')
    expect(p.sections.map((s) => [s.key, s.heading])).toEqual([
      ['goal', 'Goal'],
      ['files', 'Files'],
      ['steps', 'Steps'],
      ['risks', 'Risks'],
      ['check', "How we'll check it"]
    ])
    expect(planHeadline(p)).toBe('add hello.txt')
  })

  it('also reads **Bold:** headings with text on the same line, and intro text as the goal', () => {
    const p = parsePlan('Make the header sticky.\n\n**Files:** src/Header.tsx\n**Steps:**\n1. Add position sticky\n**Verification:** scroll the page')
    expect(p.sections.map((s) => s.key)).toEqual(['goal', 'files', 'steps', 'check'])
    expect(p.sections[1]!.body).toBe('src/Header.tsx')
    expect(planHeadline(p)).toBe('Make the header sticky.')
  })

  it('slug for docs/plans/<slug>.md', () => {
    expect(planSlug('Add a dark-mode toggle!')).toBe('add-a-dark-mode-toggle')
    expect(planSlug('***')).toBe('plan')
    expect(planSlug('x'.repeat(80)).length).toBe(48)
  })

  it('plan prompt = instruction + the user\'s text', () => {
    expect(planPrompt('do it')).toBe(`${PLAN_INSTRUCTION}\n\ndo it`)
  })
})

describe('cutFor', () => {
  const marks = [
    { after: 'a1', before: 'b1' },
    { after: 'a2', before: 'b2' },
    { after: 'a3', before: 'b3' }
  ]
  it('Claude resumes at the last kept turn; keeping nothing = fresh', () => {
    expect(cutFor('claude', marks, 2, true)).toEqual({ kind: 'cut', at: { after: 'a2' } })
    expect(cutFor('claude', marks, 3, true)).toEqual({ kind: 'cut', at: { after: 'a3' } })
    expect(cutFor('claude', marks, 0, true)).toEqual({ kind: 'fresh' })
  })
  it('Pi forks before the first dropped turn; keeping everything = a plain copy', () => {
    expect(cutFor('deepseek', marks, 1, true)).toEqual({ kind: 'cut', at: { before: 'b2' } })
    expect(cutFor('deepseek', marks, 3, true)).toEqual({ kind: 'cut', at: {} })
  })
  it('a missing mark or no session falls back to a summary', () => {
    expect(cutFor('claude', [undefined, marks[1]], 1, true)).toEqual({ kind: 'summary' })
    expect(cutFor('deepseek', [marks[0], undefined], 1, true)).toEqual({ kind: 'summary' })
    expect(cutFor('claude', marks, 2, false)).toEqual({ kind: 'summary' })
  })
  it('summary note: last messages, cut short', () => {
    const n = summaryNote([{ who: 'user', text: 'Remember APPLE' }, { who: 'assistant', text: 'OK '.repeat(300) }], 'edit')
    expect(n).toContain('- User: Remember APPLE')
    expect(n).toMatch(/- You: (OK ){10,}.*…/)
    expect(summaryNote([], 'branch')).toBe('')
  })
})

describe('expandAnnotations', () => {
  const a: Annotation = {
    id: 'a1',
    chatId: 'c1',
    url: 'http://localhost:3000/',
    label: "Main button · 'Say hello'",
    comment: 'make it bigger',
    selector: '#hello',
    html: '<button id="hello">Say hello</button>',
    text: 'Say hello',
    imagePath: '/x/annotation-a1.png'
  }
  it('adds the element block and the crop as an attachment', () => {
    const r = expandAnnotations('fix this', [a])
    expect(r.text).toContain('fix this\n\nThe user marked this element in the built-in browser:\n1. make it bigger')
    expect(r.text).toContain('CSS selector: #hello')
    expect(r.text).toContain('Visible text: "Say hello"')
    expect(r.text).toContain('<button id="hello">Say hello</button>')
    expect(r.attachments).toEqual(['/x/annotation-a1.png'])
    expect(expandAnnotations('plain', [])).toEqual({ text: 'plain', attachments: [] })
  })
})
