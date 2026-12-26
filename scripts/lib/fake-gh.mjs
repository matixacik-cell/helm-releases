#!/usr/bin/env node
// A stand-in for GitHub's `gh` in tests (HELM_GH_PATH): "signed in", and `repo create` makes a bare repo in $FAKE_GH_DIR
// and pushes to it, so the real git steps run. Never touches GitHub.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)

// FAKE_GH_STATE=<json file> (scripts/lib/fake-github.mjs): adding people to a repo, in that state file, never GitHub.
// Who is running: $HOME/.ghuser (missing = gh is not installed). The owner's `ownerMode` fakes GitHub's bad days.
if (process.env.FAKE_GH_STATE) {
  const file = process.env.FAKE_GH_STATE
  const state = JSON.parse(readFileSync(file, 'utf8'))
  const save = () => writeFileSync(file, JSON.stringify(state, null, 1))
  const userFile = join(process.env.HOME, '.ghuser')
  const fail = (text, code = 1) => (process.stderr.write(text), process.exit(code))
  if (!existsSync(userFile)) fail('HELM_GH_MISSING')
  const me = readFileSync(userFile, 'utf8').trim()
  state.log.push({ who: me, args })
  save()
  const isOwner = me === state.owner
  if (isOwner && state.ownerMode === 'no-gh') fail('HELM_GH_MISSING')
  if (isOwner && state.ownerMode === 'signed-out') fail('To get started with GitHub CLI, please run:  gh auth login')
  const path = args.find((a) => /^(repos|users|user)\b/.test(a)) ?? ''
  if (args[0] === 'auth') process.exit(0)
  if (path === 'user') (console.log(me), process.exit(0))
  const m = /^repos\/([^/]+\/[^/]+)\/(collaborators\/([^/?]+)|invitations)/.exec(path)
  if (m && args.includes('PUT')) {
    if (isOwner && state.ownerMode === 'no-right') fail('gh: Must have admin rights to Repository. (HTTP 403)')
    if (isOwner && state.ownerMode === 'refused') fail('gh: Validation Failed (HTTP 422)')
    if (isOwner && state.ownerMode === 'network') fail('Post https://api.github.com/: dial tcp: lookup api.github.com: no such host')
    const invitee = m[3]
    if (state.collaborators.includes(invitee)) process.exit(0)
    const id = (state.nextId = (state.nextId ?? 100) + 1)
    state.invitations.push({ id, invitee: { login: invitee }, repository: { full_name: m[1] } })
    save()
    console.log(JSON.stringify({ id, invitee: { login: invitee } }))
    process.exit(0)
  }
  if (m && m[3]) (state.collaborators.includes(m[3]) ? process.exit(0) : fail('gh: Not Found (HTTP 404)'))
  if (m) (console.log(JSON.stringify(state.invitations)), process.exit(0))
  if (/^users\//.test(path)) (state.noSuchUsers?.includes(path.slice(6)) ? fail('gh: Not Found (HTTP 404)') : process.exit(0))
  if (path === 'user/repository_invitations?per_page=100') {
    console.log(JSON.stringify(state.invitations.filter((i) => i.invitee.login === me)))
    process.exit(0)
  }
  const acc = /^user\/repository_invitations\/(\d+)$/.exec(path)
  if (acc && args.includes('PATCH')) {
    const i = state.invitations.findIndex((x) => String(x.id) === acc[1])
    if (i < 0) fail('gh: Not Found (HTTP 404)')
    state.collaborators.push(state.invitations[i].invitee.login)
    state.invitations.splice(i, 1)
    save()
    process.exit(0)
  }
  fail(`fake gh: unknown call ${args.join(' ')}`)
}
if (args[0] === 'auth' && args[1] === 'status') process.exit(0)
// The MCP tab's GitHub connector: `gh auth token` (FAKE_GH_TOKEN, or "signed out" when FAKE_GH_SIGNED_OUT=1).
if (args[0] === 'auth' && args[1] === 'token') {
  if (process.env.FAKE_GH_SIGNED_OUT === '1') (process.stderr.write('no oauth token found for github.com\n'), process.exit(1))
  console.log(process.env.FAKE_GH_TOKEN ?? 'gho_fakeGhTokenForHelmTests0000000000')
  process.exit(0)
}
if (args[0] === 'repo' && args[1] === 'create') {
  if (!args.includes('--private')) {
    console.error('fake gh: expected --private')
    process.exit(1)
  }
  const bare = join(process.env.FAKE_GH_DIR, `${args[2]}.git`)
  const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  git('init', '-q', '--bare', '-b', 'main', bare)
  git('remote', 'add', 'origin', bare)
  git('push', '-q', '-u', 'origin', 'HEAD')
  console.log(`https://github.com/fake/${args[2]}`)
  process.exit(0)
}
console.error(`fake gh: unknown command ${args.join(' ')}`)
process.exit(1)
