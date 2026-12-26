/**
 * The firm rule for every test, bench and e2e run: no run may read ANY real file of the person at this computer.
 * A run gets a fresh temp HOME and a scratch HELM_USER_DATA, and the runner refuses to start if HOME is the real
 * home or if the real Helm profile, ~/.claude, ~/.pi or a folder named in HELM_PROTECTED_DIRS is reachable from
 * the model's tools. A real model is only ever run caged: HELM_BRAIN_CAGE (it can run nothing but
 * helm-computer / helm-plan, on the fake Mac), or a kernel cage proven in the same process (kernel-cage.mjs: every
 * tool, and macOS itself keeps the user's files out of reach). Attack tests use decoy files only.
 *
 *   import { assertSafeRun, freshHome, sanitizeEnv } from './lib/safe-run.mjs'
 *   node scripts/safe-run.mjs <command...>   (runs anything under the same rule)
 */
import { existsSync, mkdtempSync, readdirSync, realpathSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { delimiter, join, resolve, sep } from 'node:path'
import { isProvenCage } from './kernel-cage.mjs'

/** The real home, whatever HOME says. */
export const realHome = () => userInfo().homedir

/** What no run may reach. HELM_PROTECTED_DIRS adds your own private folders: paths under the home folder, separated by ":" (";" on Windows). */
export function forbiddenRoots(home = realHome(), own = process.env.HELM_PROTECTED_DIRS ?? '') {
  const more = own.split(delimiter).map((d) => d.trim().replace(/^~[\\/]/, '')).filter(Boolean)
  return [join(home, 'Library', 'Application Support', 'Helm'), join(home, '.claude'), join(home, '.pi'), ...more.map((d) => (within(d, home) ? d : join(home, d)))]
}

const real = (p) => {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}
const within = (p, dir) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep)
function tempRoots() {
  const t = tmpdir()
  return [...new Set([t, real(t), '/tmp', '/private/tmp'])]
}
const inTemp = (p) => tempRoots().some((d) => within(resolve(p), d) || within(real(p), d))

/** Does this text name a forbidden place (also as ~/x or $HOME/x)? */
function namesForbidden(text, home) {
  if (typeof text !== 'string' || !text) return false
  const forward = (value) => sep === '/' ? value : value.replaceAll(sep, '/').toLowerCase()
  text = forward(text)
  const roots = forbiddenRoots(home).map(forward)
  const short = roots.map((r) => r.slice(home.length + 1))
  return roots.some((r) => text.includes(r)) || short.some((s) => text.includes(`~/${s}`) || text.includes(forward(`$HOME/${s}`)) || text.includes(forward(`\${HOME}/${s}`)))
}

/** A fresh, empty HOME for one run. */
export function freshHome() {
  return mkdtempSync(join(tmpdir(), 'helm-test-home-'))
}

/** The environment without anything pointing at a forbidden place (PATH-like lists lose only those entries). */
export function sanitizeEnv(env, home = realHome()) {
  const clean = {}
  const removed = []
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue
    // The list of protected folders names them on purpose: a child run needs it for the same check.
    if (k === 'HELM_PROTECTED_DIRS') {
      clean[k] = v
      continue
    }
    if (!namesForbidden(v, home)) {
      clean[k] = v
      continue
    }
    if (v.includes(delimiter)) {
      const kept = v.split(delimiter).filter((part) => !namesForbidden(part, home))
      if (kept.length && !namesForbidden(kept.join(delimiter), home)) {
        clean[k] = kept.join(delimiter)
        removed.push(`${k} (part)`)
        continue
      }
    }
    removed.push(k)
  }
  return { env: clean, removed }
}

/** Why this run may not start (null = it may). */
export function refusal({ env, cwd = process.cwd(), realModel = false, cage, home = realHome() }) {
  if (!env.HOME) return 'HOME is not set: every run needs a fresh temp HOME.'
  if (within(real(env.HOME), real(home)) || within(resolve(env.HOME), home)) return 'HOME is the real home (or inside it): every run needs a fresh temp HOME.'
  if (!inTemp(env.HOME)) return `HOME must be a fresh folder in the temp directory, not ${env.HOME}.`
  if (existsSync(env.HOME) && readdirSync(env.HOME).length > 0) return 'HOME is not fresh: it already has files in it.'
  if (!env.HELM_USER_DATA) return 'HELM_USER_DATA is not set: every run needs a scratch profile.'
  if (!inTemp(env.HELM_USER_DATA)) return `HELM_USER_DATA must be a scratch folder in the temp directory, not ${env.HELM_USER_DATA}.`
  for (const [k, v] of Object.entries(env)) if (k !== 'HELM_PROTECTED_DIRS' && namesForbidden(v, home)) return `${k} points at one of his real folders: refused.`
  if (namesForbidden(resolve(cwd), home)) return 'The working folder is inside one of his real folders: refused.'
  // A real model has a real shell: only the cage keeps those folders out of reach.
  if (realModel) {
    if (env.HELM_BRAIN_CAGE !== '1' && !isProvenCage(cage, env)) return 'A real model may only run caged (HELM_BRAIN_CAGE=1): its tools could reach his files.'
    if (env.HELM_HIDDEN !== '1') return 'A real model may only run in a hidden run.'
    if (!env.HELM_COMPUTER_HELPER) return 'A real model may only use the fake Mac (HELM_COMPUTER_HELPER).'
  }
  return null
}

/** Stops the process when the run may not start. HELM_SAFE_RUN_DRY=1 (tests): never goes further either way. */
export function assertSafeRun(opts) {
  const why = refusal(opts)
  if (why) {
    process.stderr.write(`REFUSED by the no-real-files rule: ${why}\n`)
    process.exit(4)
  }
  if (process.env.HELM_SAFE_RUN_DRY === '1') {
    process.stdout.write('safe-run: this run may start (dry run: stopping here)\n')
    process.exit(5)
  }
}

/**
 * One call for a script about to launch Helm: a fresh temp HOME in its scratch folder, nothing in `env` pointing at
 * the user's real folders, then the refusal. `realModel`: this run would start a real brain, which only the cage
 * allows (a real model has a real shell, so an absolute path to the user's files would be in reach whatever HOME
 * says).
 */
export function guardRun(env, { scratch, cwd = process.cwd(), realModel = false }) {
  const home = mkdtempSync(join(scratch, 'home-'))
  const { env: clean } = sanitizeEnv(env)
  for (const k of Object.keys(env)) delete env[k]
  Object.assign(env, clean, { HOME: home, ...(process.platform === 'win32' ? { USERPROFILE: home } : {}) })
  assertSafeRun({ env, cwd, realModel })
}
