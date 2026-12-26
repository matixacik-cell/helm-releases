import { describe, expect, it } from 'vitest'
import type { WorkspaceReadiness } from '@shared/together'
import { channelWords, codeTag, readinessLine, showSteps, visibleWorkspaces, WORKSPACE_LIMIT } from './page-model'

const r = (p: Partial<WorkspaceReadiness>): WorkspaceReadiness => ({ workspace: '/w', repo: 'https://github.com/acme/site', problem: null, ...p })

describe('channelWords', () => {
  it('the dot and the words for each state', () => {
    expect(channelWords('online')).toEqual({ text: 'Online', tone: 'ok' })
    expect(channelWords('offline')).toEqual({ text: 'Offline: check your internet', tone: 'warn' })
    expect(channelWords('not-set-up')).toEqual({ text: 'Not set up', tone: 'off' })
    expect(channelWords(null)).toEqual({ text: 'Checking…', tone: 'off' })
  })
})

describe('readinessLine', () => {
  it('a GitHub project (https or ssh) names its repo', () => {
    expect(readinessLine(r({}))).toEqual({ text: 'On GitHub: acme/site', tone: 'quiet', canShare: true })
    expect(readinessLine(r({ repo: 'git@github.com:acme/site.git' })).text).toBe('On GitHub: acme/site')
  })
  it('another git server still shares, and says so honestly', () => {
    expect(readinessLine(r({ repo: 'https://gitlab.com/a/site.git' }))).toMatchObject({ text: 'On its own git server: site', canShare: true })
  })
  it('what is missing, in plain words, and no Share', () => {
    for (const problem of ['no-remote', 'no-git'] as const) expect(readinessLine(r({ problem, repo: null }))).toMatchObject({ text: 'Needs a GitHub repo', tone: 'warn', canShare: false })
    expect(readinessLine(r({ problem: 'no-remote', repo: null })).detail).toContain('private')
    expect(readinessLine(r({ problem: 'no-branch' }))).toMatchObject({ text: 'Not on a branch', canShare: false })
    expect(readinessLine(r({ problem: 'gone', repo: null }))).toMatchObject({ canShare: false })
  })
  it('not known yet: never a Share that might fail', () => {
    expect(readinessLine(undefined)).toEqual({ text: 'Checking…', tone: 'quiet', canShare: false })
  })
})

describe('the rest', () => {
  it('the code tag is its first two groups', () => {
    expect(codeTag('HELM-04FK-0GAJ-CDT8')).toBe('HELM-04FK')
  })
  it('the 3-step line shows only until something is shared', () => {
    expect(showSteps(0)).toBe(true)
    expect(showSteps(2)).toBe(false)
  })
  it('the workspace list is capped, but a shared one always shows', () => {
    const all = Array.from({ length: 9 }, (_, i) => ({ path: `/p${i}` }))
    expect(visibleWorkspaces(all, new Set(), false)).toHaveLength(WORKSPACE_LIMIT)
    expect(visibleWorkspaces(all, new Set(['/p8']), false).map((p) => p.path)).toContain('/p8')
    expect(visibleWorkspaces(all, new Set(), true)).toHaveLength(9)
  })
})
