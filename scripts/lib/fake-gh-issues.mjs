#!/usr/bin/env node
// A stand-in for GitHub's `gh` in the dots test (HELM_GH_PATH): `gh api repos/<o>/<r>/issues...` lists the issues in
// $FAKE_GH_ISSUES (a JSON file the test edits), and every other command is only written to that file's log. Never GitHub.
import { readFileSync, writeFileSync } from 'node:fs'

const file = process.env.FAKE_GH_ISSUES
const args = process.argv.slice(2)
if (!file) {
  process.stderr.write('FAKE_GH_ISSUES is not set')
  process.exit(1)
}
const state = JSON.parse(readFileSync(file, 'utf8'))
state.log.push(args)
writeFileSync(file, JSON.stringify(state, null, 1))
if (args[0] === 'auth') process.exit(0)
if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+\/issues/.test(args[1] ?? '')) {
  const repo = /^repos\/([^/]+\/[^/?]+)/.exec(args[1])[1]
  if (repo !== state.repo) {
    process.stderr.write('gh: Not Found (HTTP 404)')
    process.exit(1)
  }
  const open = [...state.issues].sort((a, b) => b.number - a.number)
  process.stdout.write(JSON.stringify(open.map((i) => ({ number: i.number, title: i.title, html_url: `https://github.com/${repo}/issues/${i.number}`, user: { login: i.by ?? 'jess' }, ...(i.pr ? { pull_request: {} } : {}) }))))
  process.exit(0)
}
process.stdout.write(`fake gh: ${args.slice(0, 3).join(' ')} done\n`)
