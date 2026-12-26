import { execFile } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { forbiddenRoots, refusal, sanitizeEnv } from '../../../scripts/lib/safe-run.mjs'
import { cageAllows } from './rules'

// A made-up home: this test never looks at the user's real folders.
const HOME = join('/', 'Users', 'somebody')
const base = mkdtempSync(join(tmpdir(), 'helm-saferun-'))
afterAll(() => rmSync(base, { recursive: true, force: true }))
const fresh = (n: string) => {
  const d = join(base, n)
  mkdirSync(d, { recursive: true })
  return d
}
const good = (extra: Record<string, string | undefined> = {}) => ({ HOME: fresh(`h${Math.random()}`), HELM_USER_DATA: fresh('profile'), PATH: '/usr/bin', ...extra })
const check = (env: Record<string, string | undefined>, realModel = false) => refusal({ env, realModel, home: HOME, cwd: base })

describe('the no-real-files rule: the runner refuses to start', () => {
  it('a run with a fresh temp HOME and a scratch profile may start', () => {
    expect(check(good())).toBeNull()
  })
  it('refuses the real home, a folder inside it, no HOME, or a HOME outside the temp folder', () => {
    expect(check(good({ HOME: HOME }))).toMatch(/real home/)
    expect(check(good({ HOME: `${HOME}/Desktop/x` }))).toMatch(/real home/)
    expect(check(good({ HOME: undefined }))).toMatch(/fresh temp HOME/)
    expect(check(good({ HOME: '/opt/elsewhere' }))).toMatch(/temp directory/)
  })
  it('refuses a HOME that is not fresh', () => {
    const used = fresh('used')
    writeFileSync(join(used, 'x'), '1')
    expect(check(good({ HOME: used }))).toMatch(/not fresh/)
  })
  it('refuses no scratch profile, or a profile outside the temp folder', () => {
    expect(check(good({ HELM_USER_DATA: undefined }))).toMatch(/scratch profile/)
    expect(check(good({ HELM_USER_DATA: `${HOME}/Library/Application Support/Helm` }))).toMatch(/scratch folder/)
  })
  process.env.HELM_PROTECTED_DIRS = 'private/data'
  afterAll(() => void delete process.env.HELM_PROTECTED_DIRS)
  const places = forbiddenRoots(HOME)
  it('guards exactly the app\'s own places plus the ones HELM_PROTECTED_DIRS names', () => {
    expect(places).toEqual([join(HOME, 'Library', 'Application Support', 'Helm'), join(HOME, '.claude'), join(HOME, '.pi'), join(HOME, 'private', 'data')])
    expect(forbiddenRoots(HOME, '')).toEqual(places.slice(0, 3))
    expect(forbiddenRoots(HOME, ['~/one', join(HOME, 'two')].join(delimiter)).slice(3)).toEqual([join(HOME, 'one'), join(HOME, 'two')])
  })
  it('the list of protected folders itself never stops a run', () => {
    expect(check(good({ HELM_PROTECTED_DIRS: '~/private/data' }))).toBeNull()
    expect(sanitizeEnv({ HELM_PROTECTED_DIRS: `${HOME}/private/data` }, HOME).env).toEqual({ HELM_PROTECTED_DIRS: `${HOME}/private/data` })
  })
  it.each(places)('refuses when a path under %s is reachable through the environment', (p) => {
    expect(check(good({ HELM_ENV_FILE: `${p}/.env` }))).toMatch(/HELM_ENV_FILE points at one of his real folders/)
    expect(check(good({ PATH: `/usr/bin:${p}/bin` }))).toMatch(/PATH points at one of his real folders/)
  })
  it('also when it is written with ~ or $HOME', () => {
    expect(check(good({ X: '~/.claude/settings.json' }))).toMatch(/X points/)
    expect(check(good({ X: '$HOME/.pi/agent' }))).toMatch(/X points/)
    expect(check(good({ X: '~/private/data/a' }))).toMatch(/X points/)
  })
  it('refuses a working folder inside them', () => {
    expect(refusal({ env: good(), cwd: `${HOME}/.claude/x`, home: HOME })).toMatch(/working folder/)
  })
  it('a real model only ever runs caged, hidden, on the fake Mac (its shell could otherwise reach any absolute path)', () => {
    const caged = { HELM_BRAIN_CAGE: '1', HELM_HIDDEN: '1', HELM_COMPUTER_HELPER: '/x/fake.mjs' }
    expect(check(good(caged), true)).toBeNull()
    expect(check(good({ ...caged, HELM_BRAIN_CAGE: undefined }), true)).toMatch(/caged/)
    expect(check(good({ ...caged, HELM_HIDDEN: undefined }), true)).toMatch(/hidden/)
    expect(check(good({ ...caged, HELM_COMPUTER_HELPER: undefined }), true)).toMatch(/fake Mac/)
  })
  it('a kernel cage counts only when this process proved it, never because something says so', () => {
    const env = good({ HELM_HIDDEN: '1', HELM_COMPUTER_HELPER: '/x/fake.mjs', HELM_PI_PATH: '/x/caged-pi' })
    const run = (cage: object) => refusal({ env, realModel: true, home: HOME, cwd: base, cage: cage as never })
    expect(run({})).toMatch(/caged/)
    expect(run({ wrapper: '/x/caged-pi', proven: true, prove: () => [] })).toMatch(/caged/)
  })
  it.each(places)('inside the cage a model cannot name %s at all', (p) => {
    for (const c of [`cat "${p}/x"`, `ls ${p}`, `helm-computer tree Notes; cat ${p}/x`, `helm-computer tree Notes && ls ${p}`]) expect(cageAllows(c), c).toBe(false)
  })
  it('sanitizeEnv takes the user\'s folders out and keeps the rest', () => {
    const { env, removed } = sanitizeEnv({ PATH: ['/usr/bin', join(HOME, '.claude', 'local'), '/bin'].join(delimiter), CLAUDE_CONFIG: join(HOME, '.claude'), KEEP: 'yes' }, HOME)
    expect(env).toEqual({ PATH: ['/usr/bin', '/bin'].join(delimiter), KEEP: 'yes' })
    expect(removed.sort()).toEqual(['CLAUDE_CONFIG', 'PATH (part)'])
  })
  it.each(['e2e-computer.mjs', 'bench-computer.mjs'])('%s checks before it launches and names none of the user\'s real files', (f) => {
    const src = readFileSync(join(__dirname, '..', '..', '..', 'scripts', f), 'utf8')
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code.indexOf('assertSafeRun(')).toBeGreaterThan(-1)
    expect(code.indexOf('assertSafeRun(')).toBeLessThan(code.indexOf('_electron.launch('))
    expect(code).not.toMatch(/Application Support|homedir\(|['"/]\.pi['"/]|HOME\}?\/\.claude|~\/\.claude/)
  })
  it('the bench takes the gate token from the environment only, and refuses a real Claude (its login is a real file)', () => {
    const src = readFileSync(join(__dirname, '..', '..', '..', 'scripts', 'bench-computer.mjs'), 'utf8')
    expect(src).toContain('realModel: true')
    expect(src).not.toMatch(/readFileSync\([^)]*\.env/)
    expect(src).toMatch(/process\.env\.DEEPSEEK_GATE_TOKEN/)
  })
})

describe('every script that can start a real brain is under the same refusal', () => {
  const ROOT = join(__dirname, '..', '..', '..')
  const script = (f: string) => join(ROOT, 'scripts', f)
  const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  /** Always a real model. */
  const ALWAYS = ['e2e-real.mjs', 'e2e-research.mjs', 'e2e-feat-b.mjs']
  /** A real Claude step, unless --no-claude. */
  const OPTIONAL = ['e2e-monitor.mjs', 'e2e-together.mjs', 'e2e-win.mjs']
  const REAL = [...ALWAYS, ...OPTIONAL]

  it.each(REAL)('%s calls the guard before it launches and names none of the user\'s real files', (f) => {
    const c = code(script(f))
    expect(c.indexOf('guardRun(')).toBeGreaterThan(-1)
    expect(c.indexOf('guardRun(')).toBeLessThan(c.indexOf('_electron.launch('))
    expect(c).not.toMatch(/Application Support|homedir\(|join\(root, '\.env'\)/)
  })
  it('the live smokes and the browser harness refuse too, and read no .env', () => {
    for (const f of ['src/main/engines/claude/smoke/claude.smoke.ts', 'src/main/engines/pi/smoke/pi.smoke.ts']) {
      const c = code(join(ROOT, f))
      expect(c, f).toMatch(/refusal\(\{ env: process\.env, realModel: true \}\)/)
      expect(c, f).not.toMatch(/'\.env'|Application Support/)
    }
    const h = code(join(ROOT, 'src/main/browser/e2e/run.mjs'))
    expect(h.indexOf('guardRun(')).toBeGreaterThan(-1)
    expect(h.indexOf('guardRun(')).toBeLessThan(h.indexOf('buildHarness()'))
  })
  it('no script anywhere reads the user\'s Tinihero profile or real home; a new real-brain script cannot slip past this list', () => {
    const all = readdirSync(join(ROOT, 'scripts')).filter((f) => f.endsWith('.mjs'))
    expect(all.filter((f) => /Application Support|homedir\(/.test(code(script(f))))).toEqual([])
    const looksReal = all.filter((f) => /real Claude|REAL Claude|real brains|Claude (runs|steps|parent)|tiny haiku/.test(readFileSync(script(f), 'utf8')))
    const guarded = new Set([...REAL, 'bench-computer.mjs', 'e2e-computer.mjs', 'e2e-compress.mjs', 'e2e-starter-skills.mjs', 'e2e-tell-knowledge.mjs', 'e2e-live-brains.mjs', 'proof-claude-mcp.mjs', 'e2e-freeze.mjs', 'proof-claude-stall.mjs', 'measure-context.mjs'])
    expect(looksReal.filter((f) => !guarded.has(f))).toEqual([])
  })
  it('e2e-starter-skills runs the installed program only against the local fake API, under a temp HOME', () => {
    const c = code(script('e2e-starter-skills.mjs'))
    expect(c.indexOf('assertSafeRun(')).toBeGreaterThan(-1)
    expect(c.indexOf('assertSafeRun(')).toBeLessThan(c.indexOf('_electron.launch('))
    expect(c).toMatch(/ANTHROPIC_BASE_URL='\$\{api\.url\}'/)
    expect(c).toMatch(/HOME: home/)
    expect(c).not.toMatch(/Application Support|homedir\(/)
  })
  it('e2e-tell-knowledge runs the installed program only against the local fake API, under a temp HOME', () => {
    const c = code(script('e2e-tell-knowledge.mjs'))
    expect(c.indexOf('assertSafeRun(')).toBeGreaterThan(-1)
    expect(c.indexOf('assertSafeRun(')).toBeLessThan(c.indexOf('_electron.launch('))
    expect(c).toMatch(/ANTHROPIC_BASE_URL='\$\{api\.url\}'/)
    expect(c).toMatch(/HOME: home/)
    expect(c).not.toMatch(/Application Support|homedir\(/)
  })
  it('e2e-live-brains runs the installed program against a local stand-in only, under a temp HOME', () => {
    const c = readFileSync(script('e2e-live-brains.mjs'), 'utf8')
    expect(c).toMatch(/export HOME='\$\{home\}' ANTHROPIC_BASE_URL='\$\{api\.url\}' ANTHROPIC_API_KEY=sk-ant-local-fake/)
    expect(c.indexOf('assertSafeRun(')).toBeLessThan(c.indexOf('_electron.launch('))
  })
  it('proof-claude-mcp runs the installed program only against the local fake API, a made-up key and a temp HOME', () => {
    const c = code(script('proof-claude-mcp.mjs'))
    expect(c.indexOf('assertSafeRun(')).toBeGreaterThan(-1)
    expect(c.indexOf('assertSafeRun(')).toBeLessThan(c.indexOf('spawn(claude'))
    expect(c).toMatch(/ANTHROPIC_BASE_URL: api\.url, ANTHROPIC_API_KEY: 'sk-ant-local-fake'/)
    expect(c).toMatch(/HOME: home/)
    expect(c).not.toMatch(/Application Support|homedir\(/)
  })
  it('e2e-freeze runs the installed program against a local stand-in only, under a temp HOME', () => {
    const c = readFileSync(script('e2e-freeze.mjs'), 'utf8')
    expect(c).toMatch(/export HOME='\$\{home\}' ANTHROPIC_BASE_URL='\$\{claudeFront\.url\}' ANTHROPIC_API_KEY=sk-ant-local-fake/)
    expect(c.indexOf('assertSafeRun(')).toBeGreaterThan(-1)
    expect(c.indexOf('assertSafeRun(')).toBeLessThan(c.indexOf('_electron.launch('))
    expect(code(script('e2e-freeze.mjs'))).not.toMatch(/Application Support|homedir\(/)
  })
  it('proof-claude-stall runs the installed program only against the local fake API, a made-up key and a temp HOME', () => {
    const c = code(script('proof-claude-stall.mjs'))
    expect(c.indexOf('assertSafeRun(')).toBeGreaterThan(-1)
    expect(c.indexOf('assertSafeRun(')).toBeLessThan(c.indexOf('spawn(claude'))
    expect(c).toMatch(/ANTHROPIC_BASE_URL: apiUrl, ANTHROPIC_API_KEY: 'sk-ant-local-fake'/)
    expect(c).toMatch(/HOME: home/)
  })
  it('measure-context runs the real programs only against local stand-ins, with made-up keys and a temp HOME', () => {
    const c = code(script('measure-context.mjs'))
    expect(c.indexOf('assertSafeRun(')).toBeGreaterThan(-1)
    for (const start of ['mkdtempSync(join', 'await run(claudeBin', 'await run(codexBin', 'await run(process.execPath']) expect(c.indexOf('assertSafeRun({'), start).toBeLessThan(c.indexOf(start))
    expect(c).toMatch(/const home = join\(scratch, 'home'\)/)
    expect(c).toMatch(/const baseEnv = \{ PATH: process\.env\.PATH, HOME: home,/)
    expect(c).toMatch(/ANTHROPIC_BASE_URL: api\.url, ANTHROPIC_API_KEY: 'sk-ant-local-fake'/)
    expect(c).toMatch(/HELM_CUSTOM_API_KEY: 'sk-local-fake'/)
    expect(c).toMatch(/base_url = "http:\/\/127\.0\.0\.1:/)
    expect(c).toMatch(/CODEX_HOME: codexHome, MEASURE_OPENAI_KEY: 'sk-local-fake'/)
  })
  it('e2e-compress --real-cli runs the installed program against a local stand-in only: no login, never a real model', () => {
    const c = readFileSync(script('e2e-compress.mjs'), 'utf8')
    expect(c).toMatch(/export HOME='\$\{home\}' ANTHROPIC_BASE_URL='\$\{api\.url\}' ANTHROPIC_API_KEY=sk-ant-local-fake/)
    expect(c).toMatch(/assertSafeRun\(\{ env, cwd: root \}\)/)
  })

  // Only after the checks above: each script stops at the guard (dry) and never reaches a launch.
  const run = (f: string, args: string[], extra: Record<string, string> = {}) =>
    new Promise<{ code: number | null; err: string }>((res) => {
      execFile(process.execPath, [script(f), ...args], { cwd: ROOT, timeout: 45_000, env: { ...sanitizeEnv(process.env).env, HELM_SAFE_RUN_DRY: '1', ...extra } }, (e, _o, err) => res({ code: e ? ((e as { code?: number }).code ?? null) : 0, err }))
    })
  const args = (f: string) => (f === 'e2e-win.mjs' ? [`--exe=${process.execPath}`] : ['--dev'])
  it('run for real they stop at the refusal: uncaged = refused, --no-claude or caged = allowed through', async () => {
    const caged = { HELM_BRAIN_CAGE: '1', HELM_COMPUTER_HELPER: script('lib/fake-computer.mjs') }
    const [always, optional, free, cagedRun] = await Promise.all([
      Promise.all(ALWAYS.map((f) => run(f, args(f)))),
      Promise.all(OPTIONAL.map((f) => run(f, args(f)))),
      Promise.all(OPTIONAL.map((f) => run(f, [...args(f), '--no-claude']))),
      run('e2e-real.mjs', ['--dev'], caged)
    ])
    for (const r of [...always, ...optional]) {
      expect(r.code, r.err).toBe(4)
      expect(r.err).toMatch(/REFUSED by the no-real-files rule: A real model may only run caged/)
    }
    for (const r of free) expect(r.code, r.err).toBe(5)
    expect(cagedRun.code, cagedRun.err).toBe(5)
  }, 90_000)
})

