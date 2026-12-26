// @ts-check
/**
 * helm-plan: the AI's short working plan (Pi's bash tool; Claude uses its own
 * TaskCreate / TaskUpdate). The plan lives in HELM_PLAN_FILE (one JSON file per
 * chat, Helm sets it). Every command prints the whole plan as a checklist; Helm
 * reads those lines back from the tool's output (src/main/plan/parse.ts) and
 * shows them in the task monitor. No network, no other files.
 *
 *   helm-plan set "Read the code" "Make the change" "Test it"
 *   helm-plan start 2        helm-plan done 2 [3 ...]     helm-plan add "One more"
 *   helm-plan undo 2         helm-plan remove 3           helm-plan clear     helm-plan show
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { formatPlan, applyPlanCommand, PLAN_HELP } from './plan-lib.mjs'

function load(file) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(data.items) ? data.items : []
  } catch {
    return []
  }
}

function save(file, items) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify({ items }, null, 1))
  renameSync(tmp, file)
}

function main() {
  const [command = 'show', ...args] = process.argv.slice(2)
  if (command === 'help' || command === '--help' || command === '-h') {
    process.stdout.write(PLAN_HELP + '\n')
    return
  }
  const file = process.env.HELM_PLAN_FILE
  if (!file) throw new Error('HELM_PLAN_FILE is not set (helm-plan only works inside Tinihero).')
  const before = load(file)
  const items = applyPlanCommand(before, command, args)
  if (items !== before) save(file, items)
  process.stdout.write(formatPlan(items) + '\n')
}

try {
  main()
} catch (err) {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`)
  process.exit(1)
}
