#!/usr/bin/env node
/**
 * Are Helm's built-in skills behind upstream? Reads every pin in skills/SOURCES.md and asks GitHub which
 * commits touched that folder since the pinned commit. Prints one line per skill, then the commits it is
 * behind. Run before each release; updating stays by hand (SOURCES.md says how).
 *
 *   npm run skills:check            (GitHub's anonymous API: 60 calls an hour, this uses about 2 per repo + 1 per skill)
 *   GITHUB_TOKEN=... npm run skills:check   (optional, for a higher limit)
 *   --json                          (machine-readable)
 *   --api=<url>                     (a fake GitHub for tests; HELM_GITHUB_API works too)
 *   --sources=<file>                (another SOURCES.md, for testing)
 *
 * Exit code: 0 = all current, 1 = something is behind, 2 = could not check.
 */
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const json = args.includes('--json')
const api = (args.find((a) => a.startsWith('--api='))?.slice(6) || process.env.HELM_GITHUB_API || 'https://api.github.com').replace(/\/+$/, '')
const sourcesFile = args.find((a) => a.startsWith('--sources='))?.slice(10) || join(root, 'skills', 'SOURCES.md')
const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'Tinihero-skills-check', ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) }

/** The pins: `| \`taste/\` | https://github.com/o/r, folder \`skills/x/\` ... | \`<sha>\` | licence |` */
function parseSources(text) {
  const pins = []
  for (const line of text.split('\n')) {
    const cells = line.split('|').map((c) => c.trim())
    if (cells.length < 5) continue
    const local = /^`([^`]+?)\/?`$/.exec(cells[1] ?? '')?.[1]
    const repo = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)/.exec(cells[2] ?? '')?.[1]
    const folder = /folder `([^`]+?)\/?`/.exec(cells[2] ?? '')?.[1]
    const commit = /`([0-9a-f]{40})`/.exec(cells[3] ?? '')?.[1]
    if (local && repo && folder && commit) pins.push({ local, repo, folder, commit })
  }
  return pins
}

async function get(path) {
  const res = await fetch(`${api}${path}`, { headers, signal: AbortSignal.timeout(30_000) })
  if (!res.ok) {
    const left = res.headers.get('x-ratelimit-remaining')
    throw new Error(left === '0' ? 'GitHub rate limit reached (60 an hour without GITHUB_TOKEN). Try again later.' : `GitHub answered ${res.status} for ${path}`)
  }
  return res.json()
}

async function main() {
  const pins = parseSources(readFileSync(sourcesFile, 'utf8'))
  if (pins.length === 0) throw new Error('No pins found in skills/SOURCES.md.')
  const dates = new Map()
  const out = []
  for (const p of pins) {
    const key = `${p.repo}@${p.commit}`
    if (!dates.has(key)) dates.set(key, (await get(`/repos/${p.repo}/commits/${p.commit}`)).commit.committer.date)
    const since = dates.get(key)
    const list = await get(`/repos/${p.repo}/commits?path=${encodeURIComponent(p.folder)}&since=${encodeURIComponent(since)}&per_page=50`)
    const newer = list.filter((c) => c.sha !== p.commit && c.commit.committer.date >= since).map((c) => ({ sha: c.sha, date: c.commit.committer.date, message: c.commit.message.split('\n')[0] }))
    out.push({ ...p, behind: newer.length, newer })
  }
  return out
}

try {
  const rows = await main()
  if (json) console.log(JSON.stringify(rows, null, 2))
  else {
    for (const r of rows) {
      console.log(`${r.behind ? 'BEHIND' : 'ok    '}  ${r.local.padEnd(16)} ${r.repo}/${r.folder} @ ${r.commit.slice(0, 7)}${r.behind ? `  (${r.behind} newer commit${r.behind === 1 ? '' : 's'})` : ''}`)
      for (const c of r.newer) console.log(`          ${c.sha.slice(0, 7)} ${c.date.slice(0, 10)} ${c.message}`)
    }
    const behind = rows.filter((r) => r.behind)
    console.log(behind.length ? `\n${behind.length} of ${rows.length} built-in skills are behind. Copy the new files, update skills/SOURCES.md, run npm run e2e:starter-skills.` : `\nAll ${rows.length} built-in skills match upstream.`)
  }
  process.exit(rows.some((r) => r.behind) ? 1 : 0)
} catch (err) {
  console.error(`Could not check: ${err instanceof Error ? err.message : err}`)
  process.exit(2)
}
