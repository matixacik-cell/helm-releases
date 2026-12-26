// @ts-check
/**
 * helm-automation: Pi's way to suggest a scheduled automation (and, with
 * `propose-instructions`, new Helm instructions) (Claude gets the same
 * tool over MCP: helm-automation-mcp). Creates nothing; Helm shows a card.
 *   helm-automation propose <<'JSON'
 *   {"name": "...", "prompt": "...", "schedule": {"kind": "weekdays", "time": "8:00"}}
 *   JSON
 */
import { CLI_HELP, INSTRUCTIONS_TOOL, SETUP_TOOL, ToolError, parseCli, propose, proposeInstructions, proposeSetup } from './lib.mjs'
import { DOT_NAME } from '../../browser/bin/names.mjs'

async function readStdin() {
  if (process.stdin.isTTY) return ''
  let text = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) text += chunk
  return text
}

try {
  const argv = process.argv.slice(2)
  const needsStdin = (argv[0] === 'propose' || argv[0] === 'propose-instructions' || argv[0] === 'propose-setup') && argv.length === 1
  const parsed = parseCli(argv, needsStdin ? await readStdin() : '')
  if ('help' in parsed) process.stdout.write(CLI_HELP + '\n')
  else if (parsed.tool === SETUP_TOOL && process.env.HELM_DOT !== '1') throw new ToolError(`propose-setup is only for a ${DOT_NAME.dot}’s own chat.`)
  else process.stdout.write((parsed.tool === INSTRUCTIONS_TOOL ? proposeInstructions(parsed.input) : parsed.tool === SETUP_TOOL ? proposeSetup(parsed.input) : propose(parsed.input)) + '\n')
} catch (err) {
  process.stderr.write(`Error: ${err instanceof ToolError || err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
}
