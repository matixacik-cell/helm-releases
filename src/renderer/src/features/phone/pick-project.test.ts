import { describe, expect, it } from 'vitest'
import { noProjectNote, projectInText, type ProjectRef } from './pick-project'

const P: ProjectRef[] = [
  { id: 'fern', name: 'fernhill-site', path: '/Users/me/Developer/fernhill-site' },
  { id: 'helm', name: 'helm', path: '/Users/me/Developer/helm' },
  { id: 'lead', name: 'lead-engine', path: '/Users/me/Developer/lead-engine' },
  { id: 'rescue', name: 'rescue-animals', path: '/Users/me/Developer/rescue-animals' },
  { id: 'helm-ios', name: 'Helm iOS', path: '/Users/me/Developer/helm-ios' }
]

describe('projectInText', () => {
  it('finds a project by its whole name, however it is written', () => {
    expect(projectInText('yo, lets fix the pricing table on fernhill-site', P)).toBe('fern')
    expect(projectInText('Fernhill site: the footer is broken', P)).toBe('fern')
    expect(projectInText('can you look at FernhillSite again', P)).toBe('fern')
    expect(projectInText('speed up the scoring in lead engine', P)).toBe('lead')
  })

  it('finds one by the distinctive first word of a longer name', () => {
    expect(projectInText('the fernhill contact form sends nothing', P)).toBe('fern')
    expect(projectInText('add an adoption counter for the rescue page', P)).toBe('rescue')
  })

  it('takes a one-word name only as a place, not as someone spoken to', () => {
    expect(projectInText('fix the login loop in helm', P)).toBe('helm')
    expect(projectInText('the helm repo has a failing test', P)).toBe('helm')
    expect(projectInText('Helm, write me a haiku', P)).toBeNull()
    expect(projectInText('Tinihero, write me a haiku', P)).toBeNull()
    expect(projectInText('yo helm lets work on this', P)).toBeNull()
  })

  it('picks the longer, more exact name when both are named', () => {
    expect(projectInText('the tab bar in helm ios is off by a pixel', P)).toBe('helm-ios')
  })

  it('gives up when two different projects are named, or none', () => {
    expect(projectInText('copy the footer from fernhill-site to lead-engine', P)).toBeNull()
    expect(projectInText('what is the weather like', P)).toBeNull()
    expect(projectInText('', P)).toBeNull()
  })
})

describe('noProjectNote', () => {
  it('lists the user\'s projects with their folders and says to ask once', () => {
    const note = noProjectNote(P)!
    expect(note).toContain('fernhill-site (/Users/me/Developer/fernhill-site)')
    expect(note).toContain('ask him once')
    expect(noProjectNote([])).toBeNull()
  })

  it('keeps the list short', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `p${i}`, name: `project-${i}`, path: `/p/${i}` }))
    const note = noProjectNote(many)!
    expect(note).toContain('project-24 (')
    expect(note).not.toContain('project-25 (')
  })
})
