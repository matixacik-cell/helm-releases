/**
 * The taste skill's page check says how long it takes before it starts (Helm's change, skills/SOURCES.md).
 * It printed nothing for minutes, and a DeepSeek chat ran the same check six times, 22 minutes in all.
 * No browser starts here: a missing page stops the script right after the line.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const script = join(process.cwd(), 'skills', 'taste', 'scripts', 'consistency.mjs')
const run = (...args: string[]) => spawnSync(process.execPath, [script, join(process.cwd(), 'no-such-folder', 'no-such-page.html'), ...args], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', windowsHide: true })

describe("the page check's time budget", () => {
  it('a full check of the five default widths: up to about 5 minutes, said first', () => {
    const r = run()
    expect(r.status).toBe(2)
    const lines = r.stderr.trim().split('\n')
    expect(lines[0]).toBe('consistency: checking 5 widths. Time budget: up to about 5 minutes, and it may print nothing until the report. Run it once per round of changes: on a page you have not changed the result is the same.')
    expect(lines[1]).toMatch(/^No such file: /)
    // --json readers get the report alone on stdout.
    expect(r.stdout).toBe('')
  })
  it('the quick check the skill asks for in fix rounds: about a minute', () => {
    expect(run('--quick', '--widths', '1440,390').stderr.split('\n')[0]).toContain('checking 2 widths (--quick). Time budget: up to about 1 minute,')
    expect(run('--widths', '1440').stderr.split('\n')[0]).toContain('checking 1 width. Time budget: up to about 1 minute,')
  })
  it('the skill says: once per round of changes', () => {
    const skill = readFileSync(join(process.cwd(), 'skills', 'taste', 'SKILL.md'), 'utf8').replace(/\s+/g, ' ')
    expect(skill).toContain('Run the checker once per round of changes, never twice in a row on a page you have not changed')
  })
})
