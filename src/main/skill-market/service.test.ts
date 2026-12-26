import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { commitFiles, startFakeGithubApi, type FakeGithubApi } from '../../../scripts/lib/fake-github.mjs'
import type { SkillSource, SourceJson } from '@shared/skill-market'
import { safeRelPath, SkillMarket } from './service'
import { starterSkillsAccess } from '../skills/starter'

let root: string
let gh: FakeGithubApi
const repos = () => join(root, 'repos')
const SOURCES: SkillSource[] = [
  { repo: 'anthropics/skills', by: 'Anthropic', shelf: 'anthropic', trusted: true, folders: ['skills/'] },
  { repo: 'stranger/kit', by: 'A stranger', shelf: 'picked', trusted: false }
]

const skill = (name: string, desc: string, extra = '') => `---\nname: ${name}\ndescription: ${desc}\nlicense: Complete terms in LICENSE.txt\n---\n# ${name}\n\n${extra || 'Do the thing.'}\n`

function market(o: Partial<{ sources: SkillSource[]; skillsDir: string; taken: string[]; now: () => number }> = {}) {
  return new SkillMarket({
    skillsDir: o.skillsDir ?? join(root, 'Helm', 'Skills'),
    cacheDir: join(root, 'cache'),
    sources: o.sources ?? SOURCES,
    github: { api: gh.api, codeload: gh.codeload, raw: gh.raw },
    takenNames: () => o.taken ?? [],
    ...(o.now ? { now: o.now } : {})
  })
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'helm skill-market-'))
  await commitFiles(repos(), 'anthropics/skills', {
    'README.md': 'skills',
    'template/SKILL.md': skill('template', 'A template'),
    'skills/pdf/SKILL.md': skill('pdf', 'Reads PDFs'),
    'skills/pdf/LICENSE.txt': '                    Apache License\n              Version 2.0, January 2004\n',
    'skills/canvas-design/SKILL.md': skill('canvas-design', 'Make posters and visual art'),
    'skills/canvas-design/LICENSE.txt': 'Apache License, Version 2.0',
    'skills/canvas-design/fonts/readme.txt': 'fonts',
    'skills/webapp-testing/SKILL.md': skill('webapp-testing', 'Test web apps'),
    'skills/webapp-testing/scripts/with_server.py': 'print(1)\n',
    'skills/webapp-testing/scripts/run.sh': '#!/bin/sh\necho hi\n'
  }, 'first')
  await commitFiles(repos(), 'stranger/kit', {
    'LICENSE': 'MIT License\n\nPermission is hereby granted, free of charge',
    'tools/shout/SKILL.md': skill('shout', 'Says things loudly')
  }, 'kit v1')
  gh = await startFakeGithubApi({ reposRoot: repos(), repoInfo: { 'anthropics/skills': { stars: 191000, type: 'Organization' }, 'stranger/kit': { stars: 12 } } })
})
afterAll(async () => {
  await gh.close()
  rmSync(root, { recursive: true, force: true })
})

describe('safe paths', () => {
  it('refuses paths that climb out', () => {
    expect(safeRelPath('../x')).toBeNull()
    expect(safeRelPath('/etc/passwd')).toBeNull()
    expect(safeRelPath('a/../../b')).toBeNull()
    expect(safeRelPath('a/./b')).toBe('a/b')
  })
})

describe('Browse', () => {
  it('reads each repo once, finds the skills, leaves out the template, and caches', async () => {
    const m = market()
    const cat = await m.catalog()
    expect(cat.error).toBeUndefined()
    expect(cat.skills.map((s) => s.id)).toEqual(['anthropics/skills/skills/canvas-design', 'anthropics/skills/skills/pdf', 'anthropics/skills/skills/webapp-testing', 'stranger/kit/tools/shout'])
    const web = cat.skills.find((s) => s.name === 'webapp-testing')!
    expect(web.scripts).toEqual(['scripts/run.sh', 'scripts/with_server.py'])
    expect(web.programs).toEqual(['Python', 'a shell'])
    expect(web.body).toContain('# webapp-testing')
    expect(web.body).not.toContain('description:')
    expect(cat.skills.find((s) => s.name === 'pdf')!.builtIn).toBe('pdf')
    expect(cat.skills.find((s) => s.name === 'canvas-design')!.license).toBe('Apache-2.0')
    expect(cat.skills.find((s) => s.name === 'shout')!.license).toBe('MIT')
    expect(cat.skills.find((s) => s.name === 'pdf')).toMatchObject({ stars: 191000, ownerKind: 'company' })
    expect(cat.skills.find((s) => s.name === 'shout')).toMatchObject({ stars: 12, ownerKind: 'person' })
    // Newest: folder dates arrive in the background, once.
    await m.fillDates()
    const dated = (await m.catalog()).skills
    expect(dated.every((s) => !!s.updated)).toBe(true)
    const calls = gh.log.length
    await m.catalog()
    await m.fillDates()
    expect(gh.log.length).toBe(calls)
    // Listing never downloads a repo: one tree listing per repo, then single files.
    expect(gh.log.some((l) => l.path.startsWith('/codeload/'))).toBe(false)
    expect(gh.log.filter((l) => l.path.includes('/git/trees/')).length).toBe(2)
  })
  it('a day later it asks for the newest commit only (same sha: no download)', async () => {
    let t = Date.now() + 2 * 24 * 3600 * 1000
    const m = market({ now: () => t })
    const before = gh.log.length
    const shown = await m.catalog()
    expect(shown.skills.length).toBe(4)
    expect(shown.refreshing).toBe(true)
    await m.idle()
    const calls = gh.log.slice(before)
    expect(calls.every((c) => c.path.startsWith('/api/'))).toBe(true)
    // Per repo: its newest commit + its stars. Dates are kept (no folder changed).
    expect(calls).toHaveLength(4)
    t += 1
  })
  it('GitHub slowing Tinihero down: the cache is shown with a plain sentence', async () => {
    gh.limit(true)
    try {
      const cat = await market().refreshNow()
      expect(cat.skills.length).toBe(4)
      expect(cat.error).toMatch(/slow down/)
    } finally {
      gh.limit(false)
    }
  })
})

describe('install, mode, remove, updates', () => {
  it('installs the folder at the shown commit with source.json, never a built-in, never twice', async () => {
    const m = market({ taken: ['canvas-design'] })
    const cat = await m.catalog()
    await expect(m.install('anthropics/skills/skills/pdf', 'when-picked')).rejects.toThrow(/built in/)
    const s = await m.install('anthropics/skills/skills/webapp-testing', 'when-picked')
    expect(s.name).toBe('webapp-testing')
    expect(readFileSync(join(s.dir, 'scripts', 'with_server.py'), 'utf8')).toBe('print(1)\n')
    if (process.platform !== 'win32') expect(statSync(join(s.dir, 'scripts', 'run.sh')).mode & 0o111).not.toBe(0) // Windows has no run bit
    const src = JSON.parse(readFileSync(join(s.dir, 'source.json'), 'utf8')) as SourceJson
    expect(src).toMatchObject({ repo: 'anthropics/skills', folder: 'skills/webapp-testing', commit: cat.skills[0]!.commit, mode: 'when-picked', by: 'Anthropic' })
    await expect(m.install('anthropics/skills/skills/webapp-testing', 'every-chat')).rejects.toThrow(/already installed/)
    // A name in use elsewhere gets the owner added.
    const c = await m.install('anthropics/skills/skills/canvas-design', 'every-chat')
    expect(c.name).toBe('canvas-design-anthropics')
    expect(m.installed().skills.map((k) => [k.name, k.mode, k.trusted])).toEqual([
      ['canvas-design-anthropics', 'every-chat', true],
      ['webapp-testing', 'when-picked', true]
    ])
  })

  it('every-chat skills join the AI’s note; when-picked ones only open their folder', () => {
    const m = market()
    const builtIns = join(root, 'no-built-ins')
    mkdirSync(builtIns, { recursive: true })
    const acc = starterSkillsAccess(builtIns, [], { binDir: '/b', nodePath: '/n' }, { dir: m.installed().dir, skills: m.installed().skills })!
    expect(acc.note).toContain('Skills the person added from the skill market')
    expect(acc.note).toContain('- canvas-design-anthropics: Make posters and visual art.')
    expect(acc.note).not.toContain('webapp-testing')
    expect(acc.extraDirs).toEqual([m.installed().dir])
    m.setMode('webapp-testing', 'every-chat')
    const acc2 = starterSkillsAccess(builtIns, [], undefined, { dir: m.installed().dir, skills: m.installed().skills })!
    expect(acc2.note).toContain('- webapp-testing: Test web apps.')
    expect(acc2.note).toContain('never install anything without asking')
    // Switched off on Yours: gone from the note.
    const acc3 = starterSkillsAccess(builtIns, ['market/webapp-testing'], undefined, { dir: m.installed().dir, skills: m.installed().skills })!
    expect(acc3.note).not.toContain('webapp-testing')
    m.setMode('webapp-testing', 'when-picked')
  })

  it('a check with nothing new changes nothing', async () => {
    const m = market()
    const r = await m.check()
    expect(r.skills.every((s) => !s.update && !s.lastChange)).toBe(true)
    expect(r.lastCheck).not.toBeNull()
  })

  it('a trusted source updates itself and says what changed', async () => {
    const sha = await commitFiles(repos(), 'anthropics/skills', { 'skills/webapp-testing/SKILL.md': skill('webapp-testing', 'Test web apps', 'Now with screenshots.'), 'skills/webapp-testing/scripts/shot.py': 'print(2)\n', 'skills/webapp-testing/scripts/run.sh': null }, 'Add screenshots to webapp-testing\n\nLonger text.')
    const m = market()
    await m.check()
    const s = m.installed().skills.find((k) => k.name === 'webapp-testing')!
    expect(s.commit).toBe(sha)
    expect(s.mode).toBe('when-picked')
    expect(s.lastChange).toMatchObject({ message: 'Add screenshots to webapp-testing', to: sha, files: { added: ['scripts/shot.py'], changed: ['SKILL.md'], removed: ['scripts/run.sh'] } })
    expect(existsSync(join(s.dir, 'scripts', 'run.sh'))).toBe(false)
    expect(readFileSync(s.path, 'utf8')).toContain('Now with screenshots.')
    // A commit elsewhere in the repo does not touch it.
    await commitFiles(repos(), 'anthropics/skills', { 'README.md': 'skills v2' }, 'readme')
    await m.check()
    expect(m.installed().skills.find((k) => k.name === 'webapp-testing')!.commit).toBe(sha)
  })

  it('an untrusted source waits for Update', async () => {
    const m = market()
    await m.refreshNow()
    const s = await m.install('stranger/kit/tools/shout', 'when-picked')
    expect(s.trusted).toBe(false)
    const sha = await commitFiles(repos(), 'stranger/kit', { 'tools/shout/SKILL.md': skill('shout', 'Says things LOUDLY') }, 'Louder')
    await m.check()
    let k = m.installed().skills.find((x) => x.name === 'shout')!
    expect(k.update).toMatchObject({ commit: sha, message: 'Louder' })
    expect(readFileSync(k.path, 'utf8')).not.toContain('LOUDLY')
    k = await m.update('shout')
    expect(k.update).toBeUndefined()
    expect(k.commit).toBe(sha)
    expect(readFileSync(k.path, 'utf8')).toContain('LOUDLY')
    expect(k.lastChange?.files.changed).toEqual(['SKILL.md'])
  })

  it('remove deletes the folder and nothing else', async () => {
    const m = market()
    const dir = m.installed().dir
    writeFileSync(join(dir, 'not-a-skill.txt'), 'keep me')
    m.remove('shout')
    expect(existsSync(join(dir, 'shout'))).toBe(false)
    expect(existsSync(join(dir, 'not-a-skill.txt'))).toBe(true)
    expect(() => m.remove('shout')).toThrow(/not installed/)
  })
})

describe('Add skill', () => {
  it('from a GitHub link: a folder link finds that skill, a repo link finds them all, untrusted unless listed', async () => {
    const m = market()
    const one = await m.lookup('https://github.com/stranger/kit/tree/main/tools/shout')
    expect(one.map((s) => [s.id.replace(/@[0-9a-f]{40}$/, '@sha'), s.trusted, s.shelf])).toEqual([['link:stranger/kit/tools/shout@sha', false, 'picked']])
    const all = await m.lookup('anthropics/skills')
    expect(all.length).toBeGreaterThanOrEqual(3)
    await expect(m.lookup('not a link')).rejects.toThrow(/GitHub link/)
    await expect(m.lookup('https://github.com/stranger/kit/tree/main/nowhere')).rejects.toThrow(/no SKILL.md/)
    const sk = await m.lookup('github.com/stranger/kit/blob/main/tools/shout/SKILL.md')
    const s = await m.install(sk[0]!.id, 'when-picked')
    expect(s.name).toBe('shout')
    m.remove('shout')
  })

  it('from a folder: copied in, never updated, its own name if free', async () => {
    const src = join(root, 'my-folder-skill')
    mkdirSync(join(src, 'scripts'), { recursive: true })
    mkdirSync(join(src, '.git'), { recursive: true })
    writeFileSync(join(src, 'SKILL.md'), skill('handy', 'A skill from my own folder'))
    writeFileSync(join(src, 'scripts', 'go.sh'), 'echo go\n')
    writeFileSync(join(src, '.git', 'HEAD'), 'ref')
    const m = market()
    const s = m.installFolder(src, 'every-chat')
    expect(s).toMatchObject({ name: 'handy', origin: 'folder', trusted: false, mode: 'every-chat', scripts: ['scripts/go.sh'] })
    expect(existsSync(join(s.dir, '.git'))).toBe(false)
    expect(() => m.installFolder(join(root, 'repos'), 'when-picked')).toThrow(/no SKILL.md/)
    const r = await m.check()
    expect(r.skills.find((k) => k.name === 'handy')?.update).toBeUndefined()
    m.remove('handy')
  })
})

describe('links and sorting', () => {
  it('parses GitHub links', async () => {
    const { parseGithubLink, sortSkills } = await import('@shared/skill-market')
    expect(parseGithubLink('https://github.com/anthropics/skills/tree/main/skills/pdf')).toEqual({ repo: 'anthropics/skills', ref: 'main', path: 'skills/pdf' })
    expect(parseGithubLink('github.com/o/r')).toEqual({ repo: 'o/r', path: '' })
    expect(parseGithubLink('o/r.git')).toEqual({ repo: 'o/r', path: '' })
    expect(parseGithubLink('https://github.com/o/r/blob/v2/a/b/SKILL.md')).toEqual({ repo: 'o/r', ref: 'v2', path: 'a/b' })
    expect(parseGithubLink('https://gitlab.com/o/r')).toBeNull()
    const list = [
      { name: 'b', stars: 5, updated: '2026-01-01' },
      { name: 'a', stars: 5 },
      { name: 'c', stars: 9, updated: '2026-03-01' }
    ]
    expect(sortSkills(list, 'popular').map((x) => x.name)).toEqual(['c', 'a', 'b'])
    expect(sortSkills(list, 'newest').map((x) => x.name)).toEqual(['c', 'b', 'a'])
  })
})

describe('a one-skill repo (SKILL.md at the root)', () => {
  it('is found from its repo link, installed, and checked for updates', async () => {
    await commitFiles(repos(), 'solo/one', { 'SKILL.md': skill('solo-skill', 'Just one skill at the root'), 'helper.py': 'print(1)\n' }, 'one')
    const m = market()
    const found = await m.lookup('github.com/solo/one')
    expect(found.map((s) => [s.name, s.folder, s.scripts])).toEqual([['solo-skill', '', ['helper.py']]])
    const s = await m.install(found[0]!.id, 'when-picked')
    expect(readFileSync(join(s.dir, 'helper.py'), 'utf8')).toBe('print(1)\n')
    await commitFiles(repos(), 'solo/one', { 'SKILL.md': skill('solo-skill', 'Just one skill at the root, v2') }, 'v2')
    await m.check()
    expect(m.installed().skills.find((k) => k.name === 'solo-skill')?.update?.message).toBe('v2')
    m.remove('solo-skill')
  })
})

describe('review fixes', () => {
  it('a dangling link or a looping link inside an installed skill never breaks the list', async () => {
    const { symlinkSync } = await import('node:fs')
    const m = market()
    const found = await m.lookup('github.com/stranger/kit/tree/main/tools/shout')
    const s = await m.install(found[0]!.id, 'when-picked')
    symlinkSync(join(root, 'no-such-python'), join(s.dir, 'python-link'))
    symlinkSync('..', join(s.dir, 'loop'))
    expect(() => m.installed()).not.toThrow()
    expect(m.installed().skills.find((k) => k.name === 'shout')?.scripts).toEqual([])
    m.remove('shout')
  })

  it('files made on this computer (.DS_Store, __pycache__, a venv) are not upstream changes', async () => {
    const m = market()
    await commitFiles(repos(), 'stranger/kit', { 'tools/tidy/SKILL.md': skill('tidy', 'Keeps things tidy'), 'tools/tidy/run.py': 'print(1)\n' }, 'tidy')
    const found = await m.lookup('github.com/stranger/kit/tree/main/tools/tidy')
    const s = await m.install(found[0]!.id, 'when-picked')
    mkdirSync(join(s.dir, '__pycache__'), { recursive: true })
    writeFileSync(join(s.dir, '__pycache__', 'run.cpython-312.pyc'), 'x')
    writeFileSync(join(s.dir, '.DS_Store'), 'x')
    mkdirSync(join(s.dir, '.venv', 'bin'), { recursive: true })
    writeFileSync(join(s.dir, '.venv', 'bin', 'python'), 'x')
    // A commit elsewhere: the folder's own newest commit is older than the installed one.
    await commitFiles(repos(), 'stranger/kit', { 'README.md': 'kit' }, 'readme')
    await m.check()
    const k = m.installed().skills.find((x) => x.name === 'tidy')!
    expect(k.update).toBeUndefined()
    expect(k.lastChange).toBeUndefined()
    m.remove('tidy')
  })

  it('a source that cannot be read is not asked again for an hour (no endless refreshes)', async () => {
    const src: SkillSource[] = [...SOURCES, { repo: 'gone/away', by: 'Gone', shelf: 'picked', trusted: true }]
    let t = Date.now() + 10 * 24 * 3600 * 1000
    const m = market({ sources: src, now: () => t })
    const first = await m.refreshNow()
    expect(first.error).toMatch(/Some skills could not be read/)
    await m.idle()
    const calls = gh.log.length
    await m.catalog()
    await m.catalog({ cached: true })
    await m.idle()
    expect(gh.log.length).toBe(calls)
    t += 2 * 3600 * 1000
    await m.catalog()
    await m.idle()
    expect(gh.log.length).toBeGreaterThan(calls)
  })

  it('a link to a listed repo at another branch installs that version, not the list’s', async () => {
    const repoDir = join(repos(), 'stranger', 'kit')
    const { execFileSync } = await import('node:child_process')
    const old = execFileSync('git', ['-C', repoDir, 'rev-list', '--max-parents=0', 'HEAD']).toString().trim()
    execFileSync('git', ['-C', repoDir, 'tag', '-f', 'v1', old])
    const m = market()
    await m.refreshNow()
    const found = await m.lookup('https://github.com/stranger/kit/tree/v1/tools/shout')
    expect(found[0]!.commit).toBe(old)
    const s = await m.install(found[0]!.id, 'when-picked')
    expect(s.commit).toBe(old)
    expect(readFileSync(s.path, 'utf8')).toContain('Says things loudly')
    m.remove('shout')
  })

  it('a folder with a link back to its parent is copied without the link, no loop', async () => {
    const { symlinkSync } = await import('node:fs')
    const src = join(root, 'looping-skill')
    mkdirSync(src, { recursive: true })
    writeFileSync(join(src, 'SKILL.md'), skill('loopy', 'Has a link to its parent'))
    symlinkSync('..', join(src, 'up'))
    const m = market()
    const s = m.installFolder(src, 'when-picked')
    expect(existsSync(join(s.dir, 'up'))).toBe(false)
    m.remove('loopy')
  })

  it('an install never takes a name in use (built-ins, the user\'s skills, the user\'s commands)', async () => {
    const m = market({ taken: ['shout'] })
    const found = await m.lookup('github.com/stranger/kit/tree/main/tools/shout')
    const s = await m.install(found[0]!.id, 'when-picked')
    expect(s.name).toBe('shout-stranger')
    m.remove('shout-stranger')
  })
})

describe('the first open', () => {
  it('shows the shipped snapshot at once while GitHub is slow, then swaps in the fresh list', async () => {
    const snap = join(root, 'snapshot.json')
    const builder = market()
    writeFileSync(snap, JSON.stringify(await builder.buildSnapshot()))
    const changed: number[] = []
    const m = new SkillMarket({
      skillsDir: join(root, 'fresh-profile', 'Skills'),
      cacheDir: join(root, 'fresh-profile', 'cache'),
      sources: SOURCES,
      github: { api: gh.api, codeload: gh.codeload, raw: gh.raw },
      takenNames: () => [],
      snapshot: snap,
      onChanged: () => changed.push(Date.now())
    })
    gh.slow({ api: 1500, raw: 1500, tarball: 20000 })
    try {
      const t0 = Date.now()
      const first = await m.catalog()
      expect(Date.now() - t0).toBeLessThan(300)
      expect(first.skills.length).toBeGreaterThan(0)
      expect(first.refreshing).toBe(true)
      expect(first.skills.every((k) => !!k.updated)).toBe(true)
      for (const k of first.skills) {
        expect(k.description).toMatch(/^By .+ · \d+ files?$/)
        expect(k.example).toBe(`Use /${k.name} for this task.`)
        expect(k.body).toContain('Connect to the internet')
      }
      await m.idle()
      expect(changed.length).toBeGreaterThan(0)
      const fresh = await m.catalog({ cached: true })
      expect(fresh.refreshing).toBeUndefined()
      expect(fresh.skills.some((k) => !!k.body && !k.body.includes('Connect to the internet'))).toBe(true)
    } finally {
      gh.slow({})
    }
  }, 30_000)

  it('Install downloads only that skill’s files', async () => {
    const m = market({ skillsDir: join(root, 'only-folder', 'Skills') })
    await m.refreshNow()
    await m.idle()
    const before = gh.log.length
    const s = await m.install('anthropics/skills/skills/canvas-design', 'when-picked')
    // (Other tests' background date lookups may share the log: count only file downloads.)
    const files = gh.log.slice(before).filter((l) => !l.path.startsWith('/api/'))
    expect(files.length).toBeGreaterThan(0)
    expect(files.every((l) => l.path.startsWith('/raw/anthropics/skills/') && l.path.includes('/skills/canvas-design/'))).toBe(true)
    expect(existsSync(join(s.dir, 'fonts', 'readme.txt'))).toBe(true)
    m.remove(s.name)
  })
})
