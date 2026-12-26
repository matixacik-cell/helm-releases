/**
 * The taste skill never puts Chrome's profile in the project (Helm's patch, skills/SOURCES.md). One run that did
 * left 2,263 files (130 MB) in a shared project; Work together committed them and the share was stuck for 30 hours.
 * These are the three Chrome scripts that took `--profile` as it came, and the words that told the AI to pass one.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '../../../skills/taste')
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8')
const SCRIPTS: [file: string, name: string][] = [
  ['assets/scenes/_demo/shoot.mjs', 'scenes'],
  ['assets/objects/product-render/make-posters.mjs', 'posters'],
  ['assets/backgrounds/check.mjs', 'bg-check']
]

/** The script's own inProject, run as it is in the file. */
function inProjectOf(file: string): (p: string, name: string) => string {
  const m = /const inProject = \(p, name\) => \{\n[\s\S]*?\n\};/.exec(read(file))
  if (!m) throw new Error(`no inProject in ${file}`)
  return new Function('path', 'os', 'fs', `${m[0]}\nreturn inProject;`)(path, os, fs) as (p: string, name: string) => string
}

describe("the taste skill's Chrome profile stays out of the project", () => {
  it.each(SCRIPTS)('%s moves a --profile inside the project to the OS temp folder', (file, name) => {
    const s = read(file)
    expect(s).toContain("Helm: Chrome's profile never goes in the project folder")
    // The flag's value goes through the rule before Chrome is started.
    expect(s).toContain(`inProject(p, '${name}')`)
    const go = inProjectOf(file)
    const temp = path.join(os.tmpdir(), 'taste-skill-chrome')
    for (const p of ['.taste-skill/chrome-cons', path.join(process.cwd(), '.taste-skill', 'chrome-check'), '.', '../elsewhere', 'prof']) {
      const to = go(p, name)
      expect(to.startsWith(temp + path.sep), p).toBe(true)
      const rel = path.relative(process.cwd(), to)
      expect(rel.startsWith('..') || path.isAbsolute(rel), p).toBe(true) // absolute: another drive on Windows
    }
    // A folder of the user's own outside the project is left alone.
    const outside = path.join(os.tmpdir(), 'my-own-chrome')
    expect(go(outside, name)).toBe(outside)
  })

  // The other eight get the same rule.
  it.each(['scripts/consistency.mjs', 'scripts/effects.mjs', 'scripts/gate.mjs', 'scripts/icons.mjs', 'scripts/moments.mjs', 'scripts/perf.mjs', 'scripts/shoot.mjs', 'assets/layout/check.mjs'])(
    '%s never builds a profile path inside the project',
    (file) => {
      const s = read(file)
      expect(s).toContain("Helm: Chrome's profile never goes in the project folder")
      expect(s).toContain("'taste-skill-chrome'")
      expect(s).not.toMatch(/process\.cwd\(\), '\.taste-skill', 'chrome-'/)
    }
  )

  it('no other built-in skill starts a browser', () => {
    const skills = path.resolve(root, '..')
    const hits: string[] = []
    const walk = (dir: string): void => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name)
        if (e.isDirectory()) walk(f)
        else if (/\.(mjs|js|cjs|py|sh)$/.test(e.name) && /user-data-dir|puppeteer|playwright/.test(fs.readFileSync(f, 'utf8'))) hits.push(path.relative(skills, f))
      }
    }
    walk(skills)
    expect(hits.filter((f) => !f.startsWith('taste' + path.sep))).toEqual([])
  })

  it('the skill no longer tells the AI to pass a profile, or that the project folder is a place for one', () => {
    const skill = read('SKILL.md')
    expect(skill).not.toMatch(/--profile <dir>/)
    expect(skill).not.toMatch(/\.taste-skill\/chrome-/)
    expect(skill).toMatch(/Leave `--profile` out/)
    for (const f of ['references/scenes.md', 'references/layout-v4.md', 'references/effects-objects.md', 'references/moments.md']) expect(read(f), f).not.toMatch(/--profile </)
  })
})
