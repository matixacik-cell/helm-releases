import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { savePlan } from './plans'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

describe('savePlan', () => {
  it('writes docs/plans/<slug>.md and never overwrites', () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-plans-'))
    dirs.push(dir)
    const text = '# Plan: Dark mode toggle\n\n## Goal\nA toggle.'
    expect(savePlan(dir, 'x', text)).toBe('docs/plans/dark-mode-toggle.md')
    expect(readFileSync(join(dir, 'docs/plans/dark-mode-toggle.md'), 'utf8')).toBe(`${text}\n`)
    expect(savePlan(dir, 'x', text)).toBe('docs/plans/dark-mode-toggle-2.md')
    expect(existsSync(join(dir, 'docs/plans/dark-mode-toggle-2.md'))).toBe(true)
  })
  it('refuses a missing folder or an empty plan', () => {
    expect(() => savePlan('/nope/not/here', 't', 'x')).toThrow(/missing/)
    const dir = mkdtempSync(join(tmpdir(), 'helm-plans-'))
    dirs.push(dir)
    expect(() => savePlan(dir, 't', '  ')).toThrow(/empty/)
  })
})
