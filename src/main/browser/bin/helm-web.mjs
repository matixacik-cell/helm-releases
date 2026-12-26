// @ts-check
/** helm-web CLI (for DeepSeek/Pi's bash tool): read the web fast. Run `helm-web help`. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WEB_HELP, WebError, fetchPage, parseWebCli, searchWeb } from './web-lib.mjs'

/** Searches at least 1.5 s apart, across processes (a stamp file in the temp folder). */
async function spacedOut() {
  const dir = join(tmpdir(), 'helm-web')
  const stamp = join(dir, 'last-search')
  let last = 0
  try {
    last = Number(readFileSync(stamp, 'utf8')) || 0
  } catch {
    // first search
  }
  const wait = last + 1500 - Date.now()
  if (wait > 0) await new Promise((r) => setTimeout(r, Math.min(wait, 1500)))
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(stamp, String(Date.now()))
  } catch {
    // best effort
  }
}

async function main() {
  const parsed = parseWebCli(process.argv.slice(2))
  if ('help' in parsed) {
    process.stdout.write(WEB_HELP + '\n')
    return
  }
  if (parsed.command === 'search') {
    process.stdout.write((await searchWeb(parsed.query, { wait: spacedOut })) + '\n')
    return
  }
  // Several pages at once; one failing page does not hide the others.
  const pages = await Promise.all(
    parsed.urls.map((u) => fetchPage(u, { max: parsed.max, raw: parsed.raw }).catch((err) => `# ${u}\n\nError: ${err instanceof WebError ? err.message : String(err)}`))
  )
  process.stdout.write(pages.join('\n\n---\n\n') + '\n')
  if (pages.every((p) => /\n\nError: /.test(p))) process.exitCode = 1
}

main().catch((err) => {
  const msg = err instanceof WebError ? err.message : err instanceof Error ? err.stack || err.message : String(err)
  process.stderr.write(`Error: ${msg}\n`)
  process.exit(1)
})
