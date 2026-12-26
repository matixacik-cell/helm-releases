#!/usr/bin/env node
/**
 * Writes build/skill-market-snapshot.json: the skill market's list as of now, shipped inside Helm so
 * Extensions > Skills shows it at once on first open (the app refreshes it in the background).
 * Runs in `npm run package`. Small reads only (a tree listing + each SKILL.md per repo), about 2 + one per
 * skill API calls; uses GITHUB_TOKEN or this machine's gh login when there is one (never shipped). If GitHub cannot be read, the old file stays.
 *
 *   node scripts/skill-market-snapshot.mjs [--out=<file>] [--sources=<json file>] [--strict]
 *   HELM_GITHUB_API / HELM_GITHUB_RAW point it at a fake GitHub (tests).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { rolldown } from 'rolldown'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const out = resolve(arg('out') ?? join(root, 'build', 'skill-market-snapshot.json'))
const sourcesFile = arg('sources')
const strict = process.argv.includes('--strict')
/** A token keeps a release build off the anonymous 60-an-hour limit (the gh login on this machine, if any). Never shipped. */
function token() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN
  if (process.env.HELM_GITHUB_API) return undefined // a fake GitHub
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim() || undefined
  } catch {
    return undefined
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-snapshot-build-'))
try {
  const bundle = await rolldown({
    input: join(root, 'src', 'main', 'skill-market', 'snapshot-cli.ts'),
    platform: 'node',
    resolve: { alias: { '@shared': join(root, 'src', 'shared') } },
    logLevel: 'silent'
  })
  const file = join(scratch, 'snapshot-cli.mjs')
  await bundle.write({ file, format: 'esm' })
  const { buildSnapshot } = await import(pathToFileURL(file).href)
  const t0 = Date.now()
  const snap = await buildSnapshot({ ...(sourcesFile ? { sources: JSON.parse(readFileSync(sourcesFile, 'utf8')) } : {}), token: token() })
  const repos = Object.keys(snap.repos)
  const skills = Object.values(snap.repos).reduce((n, r) => n + r.skills.length, 0)
  if (skills === 0) throw new Error('no skills read')
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, `${JSON.stringify(snap)}\n`)
  console.log(`skill-market snapshot: ${skills} skills from ${repos.length} repos in ${Date.now() - t0} ms -> ${out}`)
} catch (err) {
  const msg = `skill-market snapshot: could not build (${err instanceof Error ? err.message : err})`
  if (strict || !existsSync(out)) {
    console.error(msg)
    if (strict) process.exit(1)
  } else console.warn(`${msg}; keeping the one already there.`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
