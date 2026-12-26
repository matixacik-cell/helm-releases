// @ts-check
/** helm-sites CLI (for DeepSeek/Pi's bash tool). Run `helm-sites help`. */
import { CLI_HELP, ToolError, callSites, connection, parseCli } from './lib.mjs'

async function main() {
  const parsed = parseCli(process.argv.slice(2))
  if ('help' in parsed) {
    process.stdout.write(CLI_HELP + '\n')
    return
  }
  const result = await callSites(connection(process.env), parsed.command, parsed.args, process.cwd())
  process.stdout.write(JSON.stringify(result, null, 2) + '\n')
}

main().catch((err) => {
  process.stderr.write(`Error: ${err instanceof ToolError ? err.message : err instanceof Error ? err.stack || err.message : String(err)}\n`)
  process.exit(1)
})
