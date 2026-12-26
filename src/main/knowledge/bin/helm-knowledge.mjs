// @ts-check
/** helm-knowledge CLI (for DeepSeek/Pi's bash tool). Run `helm-knowledge help`. */
import { CLI_HELP, ToolError, callKnowledge, connection, parseCli } from './lib.mjs'

async function main() {
  const parsed = parseCli(process.argv.slice(2))
  if ('help' in parsed) {
    process.stdout.write(CLI_HELP + '\n')
    return
  }
  // `--note -`: the note's text comes from stdin (a heredoc).
  if (parsed.command === 'add' && parsed.args.note === '-') {
    let text = ''
    for await (const chunk of process.stdin) text += chunk
    parsed.args.note = text
  }
  const result = await callKnowledge(connection(process.env), parsed.command, parsed.args)
  process.stdout.write(result.text + '\n')
}

main().catch((err) => {
  const msg = err instanceof ToolError ? err.message : err instanceof Error ? err.stack || err.message : String(err)
  process.stderr.write(`Error: ${msg}\n`)
  process.exit(1)
})
