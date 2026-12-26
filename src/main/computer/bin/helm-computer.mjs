// @ts-check
/**
 * helm-computer: Pi's (DeepSeek's) way to use the Mac's apps, through Helm.
 *   helm-computer apps
 *   helm-computer tree Notes
 *   helm-computer act '{"app":"Notes","actions":[{"do":"click","id":"e12"},{"do":"type","text":"hi"}]}'
 *   helm-computer shot Notes          (the user sees the picture; a model that sees pictures gets its file, others the app as text)
 * Prints what Helm answers; exits 1 when it did not work or was not allowed.
 */
import { ComputerToolError, callComputer, connection, inputFromArgs } from './lib.mjs'

const argv = process.argv.slice(2)
if (!argv.length || argv[0] === 'help' || argv[0] === '--help') {
  process.stdout.write(`helm-computer: use the user's Mac apps through Tinihero.
  helm-computer apps                     the open apps and their windows
  helm-computer tree <app>               the app as a short list of elements with ids (e12)
  helm-computer act '<json>'             {"app":"Notes","actions":[...]} up to 20 actions, prints what changed
  helm-computer shot [<app>]             a screenshot (you get its file if you can see pictures, else the app as text)
  helm-computer sign_in [<app>]          sign in on the open page with the user's saved login (you never see it)
Actions: click|double_click|right_click {id or x,y}; type {text, id?, replaces?, after?} (over or behind these words); key {keys:"cmd+s"};
scroll {dy, id?}; menu {path:["File","Save"]}; open_app|focus_app {app}; wait_for {id or label}; wait {ms}.
Never ask for or type a password or a card number.
`)
  process.exit(0)
}
try {
  const r = await callComputer(connection(process.env), 'pi', inputFromArgs(argv))
  process.stdout.write(`${r.text}\n`)
  process.exit(r.isError ? 1 : 0)
} catch (err) {
  process.stderr.write(`${err instanceof ComputerToolError || err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
}
