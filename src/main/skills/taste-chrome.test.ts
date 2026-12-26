/**
 * The taste skill's Chrome scripts (Helm's patch, skills/SOURCES.md): Chrome's profile never lands in the project
 * folder (600+ files a run would show as edited files in the chat and be shared with a friend), and the page check
 * stops at a crash or a hang instead of waiting out a 10-minute timeout.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '../../../skills/taste')
const SCRIPTS = ['scripts/consistency.mjs', 'scripts/gate.mjs', 'scripts/shoot.mjs', 'scripts/perf.mjs', 'scripts/effects.mjs', 'scripts/moments.mjs', 'scripts/icons.mjs', 'assets/layout/check.mjs']
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8')

/** The script's own inProject, run as it is in the file. */
function inProjectOf(file: string): (p: string, name: string) => string {
  const m = /const inProject = \(p, name\) => \{\n[\s\S]*?\n *\};/.exec(read(file))
  if (!m) throw new Error('no inProject in ' + file)
  return new Function('path', 'os', 'fs', `${m[0]}\nreturn inProject;`)(path, os, fs) as (p: string, name: string) => string
}

describe("the taste skill's Chrome profile", () => {
  it('is never put in the project folder by any script', () => {
    for (const f of SCRIPTS) {
      const s = read(f)
      expect(s, f).not.toMatch(/'\.taste-skill', 'chrome-'/)
      if (s.includes('const inProject')) expect(s, f).toContain("Helm: Chrome's profile never goes in the project folder")
    }
  })

  it('moves a profile inside the project (the user\'s .taste-skill/chrome-check) to the temp folder, kept per run', () => {
    const go = inProjectOf('scripts/shoot.mjs')
    const temp = path.join(os.tmpdir(), 'taste-skill-chrome')
    for (const p of ['.taste-skill/chrome-check', path.join(process.cwd(), '.taste-skill', 'x'), '.', '../elsewhere']) {
      const to = go(p, 'shoot')
      expect(to.startsWith(temp + path.sep), p).toBe(true)
      expect(to.endsWith('shoot-' + process.pid)).toBe(true)
    }
    const outside = path.join(os.tmpdir(), 'my-chrome')
    expect(go(outside, 'shoot')).toBe(outside)
  })

  it('removes the folder of a run that was killed (its PID is gone), never a live one', () => {
    const temp = path.join(os.tmpdir(), 'taste-skill-chrome')
    const dead = path.join(temp, 'shoot-999999'), live = path.join(temp, 'shoot-' + process.ppid)
    fs.mkdirSync(dead, { recursive: true })
    fs.mkdirSync(live, { recursive: true })
    try {
      inProjectOf('scripts/perf.mjs')('.taste-skill/chrome-check', 'perf')
      expect(fs.existsSync(dead)).toBe(false)
      expect(fs.existsSync(live)).toBe(true)
    } finally {
      fs.rmSync(dead, { recursive: true, force: true })
      fs.rmSync(live, { recursive: true, force: true })
    }
  })
})

describe('the page check never sits idle', () => {
  const s = read('scripts/consistency.mjs')
  it('ends every waiting call at a page crash, a hang or a closed Chrome', () => {
    expect(s).toContain("t.send('Inspector.enable')")
    expect(s).toMatch(/Inspector\.targetCrashed[\s\S]{0,80}c\.fail\(/)
    expect(s).toContain('the page stopped answering for')
    expect(s).toContain("const STALL_MS = Number(process.env.TASTE_STALL_MS) || 20000")
    expect(s).toContain('await chrome.close(!!cdp?.broken)')
  })
  it('keeps its own report and pictures out of git, but not the waivers', () => {
    expect(s).toContain("'# Written by the page check: its reports and pictures stay out of git.\\n*\\n!waivers.json\\n!build.json\\n'")
  })
})
