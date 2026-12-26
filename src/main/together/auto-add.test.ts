import { describe, expect, it } from 'vitest'
import { makeShare, renewShare } from './code'
import { acceptInvite, addCollaborator, addProof, addSentence, alreadyAdded, findGithubName, githubPath, isGithubUser, proofMatches } from './auto-add'
import { GH_MISSING, type GhRunner } from './github-publish'
import type { GitRunner } from './git'

const info = { repo: 'https://github.com/acme/site', branch: 'main' }
const ghOf = (table: (args: string[]) => { ok: boolean; stdout?: string; stderr?: string }): GhRunner & { calls: string[][] } => {
  const calls: string[][] = []
  const run = (async (_cwd: string, args: string[]) => {
    calls.push(args)
    const r = table(args)
    return { ok: r.ok, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
  }) as GhRunner & { calls: string[][] }
  run.calls = calls
  return run
}

describe('usernames', () => {
  it.each(['parker', 'Parker-H', 'a', 'x1', 'a'.repeat(39)])('accepts %s', (n) => expect(isGithubUser(n)).toBe(true))
  it.each(['', '-parker', 'parker-', 'pe--ter', 'pe ter', 'a'.repeat(40), 'parker;rm -rf /', '$(whoami)', 'x/../y', '@parker', 'pe_ter', 42, null])('refuses %s', (n) => expect(isGithubUser(n)).toBe(false))
})

describe('githubPath', () => {
  it('takes https and ssh GitHub URLs, nothing else', () => {
    expect(githubPath('https://github.com/morgan/site.git')).toBe('morgan/site')
    expect(githubPath('git@github.com:morgan/site.git')).toBe('morgan/site')
    expect(githubPath('https://gitlab.com/morgan/site')).toBeNull()
    expect(githubPath('/tmp/site.git')).toBeNull()
    expect(githubPath(null)).toBeNull()
    expect(githubPath('https://github.com/../..')).toBeNull()
  })
})

describe('the proof', () => {
  const { code } = makeShare(info)
  const next = renewShare(code).code
  it('checks only with the same code, nonce and username, and never carries the secret', () => {
    const proof = addProof(code, 'n1', 'parker')
    expect(proofMatches(code, 'n1', 'parker', proof)).toBe(true)
    expect(proofMatches(code, 'n2', 'parker', proof)).toBe(false)
    expect(proofMatches(code, 'n1', 'sam', proof)).toBe(false)
    expect(proof).not.toContain(code)
  })
  it('tells an old code from a new one', () => {
    expect(proofMatches(next, 'n1', 'parker', addProof(code, 'n1', 'parker'))).toBe(false)
    expect(proofMatches(code, 'n1', 'parker', addProof(next, 'n1', 'parker'))).toBe(false)
  })
  it('refuses junk', () => {
    for (const p of ['', 'abc', 42, null, 'z'.repeat(64)]) expect(proofMatches(code, 'n1', 'parker', p)).toBe(false)
  })
})

describe('adding someone', () => {
  it('runs exactly one PUT with push permission, with the name as one argument', async () => {
    const gh = ghOf(() => ({ ok: true, stdout: '{"id": 9}' }))
    expect(await addCollaborator(gh, '/', 'morgan/site', 'parker')).toBe('invited')
    expect(gh.calls).toEqual([['api', '-X', 'PUT', 'repos/morgan/site/collaborators/parker', '-f', 'permission=push']])
  })
  it('an empty answer means they were already on it', async () => {
    expect(await addCollaborator(ghOf(() => ({ ok: true })), '/', 'morgan/site', 'parker')).toBe('already')
  })
  it.each([
    [GH_MISSING, 'no-gh'],
    ['To get started with GitHub CLI, please run:  gh auth login', 'signed-out'],
    ['HTTP 401: Bad credentials', 'signed-out'],
    ['gh: Must have admin rights to Repository. (HTTP 403)', 'no-right'],
    ['HTTP 403: API rate limit exceeded', 'failed'],
    ['HTTP 422: Validation failed', 'failed'],
    ['dial tcp: lookup api.github.com: no such host', 'failed']
  ])('%s -> %s', async (stderr, want) => {
    expect(await addCollaborator(ghOf(() => ({ ok: false, stderr })), '/', 'morgan/site', 'parker')).toBe(want)
  })
  it('a 404 is told apart: no such person, or a repo this account cannot manage', async () => {
    const nobody = ghOf((a) => (a.includes('-X') ? { ok: false, stderr: 'HTTP 404' } : { ok: false, stderr: 'HTTP 404' }))
    expect(await addCollaborator(nobody, '/', 'morgan/site', 'ghost')).toBe('no-user')
    const notMine = ghOf((a) => (a.includes('-X') ? { ok: false, stderr: 'HTTP 404' } : { ok: true, stdout: '{}' }))
    expect(await addCollaborator(notMine, '/', 'morgan/site', 'parker')).toBe('no-right')
  })
})

describe('after the 24 hours', () => {
  it('looks people up and never adds anyone', async () => {
    const onRepo = ghOf(() => ({ ok: true }))
    expect(await alreadyAdded(onRepo, '/', 'morgan/site', 'parker')).toBe('already')
    expect(onRepo.calls.flat()).not.toContain('PUT')
    const pending = ghOf((a) => (a[1]!.startsWith('repos/morgan/site/invitations') ? { ok: true, stdout: '[{"invitee":{"login":"Parker"}}]' } : { ok: false, stderr: 'HTTP 404' }))
    expect(await alreadyAdded(pending, '/', 'morgan/site', 'parker')).toBe('invited')
    const stranger = ghOf((a) => (a[1]!.startsWith('repos/morgan/site/invitations') ? { ok: true, stdout: '[]' } : { ok: false, stderr: 'HTTP 404' }))
    expect(await alreadyAdded(stranger, '/', 'morgan/site', 'sam')).toBe('expired')
  })
})

describe('the friend accepting', () => {
  it('finds the invite for this repo and accepts only that one', async () => {
    const gh = ghOf((a) => (a[1] === 'user/repository_invitations?per_page=100' ? { ok: true, stdout: JSON.stringify([{ id: 1, repository: { full_name: 'x/other' } }, { id: 2, repository: { full_name: 'Morgan/Site' } }]) } : { ok: true }))
    expect(await acceptInvite(gh, '/', 'morgan/site')).toBe(true)
    expect(gh.calls[1]).toEqual(['api', '-X', 'PATCH', 'user/repository_invitations/2'])
  })
  it('no invite, no gh, a junk id: false', async () => {
    expect(await acceptInvite(ghOf(() => ({ ok: true, stdout: '[]' })), '/', 'morgan/site')).toBe(false)
    expect(await acceptInvite(ghOf(() => ({ ok: false, stderr: GH_MISSING })), '/', 'morgan/site')).toBe(false)
    expect(await acceptInvite(ghOf((a) => (a.includes('PATCH') ? { ok: true } : { ok: true, stdout: '[{"id":"1;x","repository":{"full_name":"morgan/site"}}]' })), '/', 'morgan/site')).toBe(false)
  })
})

describe('the friend name', () => {
  const git = (ok: boolean, stdout = ''): GitRunner => async () => ({ ok, stdout, stderr: '' })
  it('gh first, then the credential manager, and only a clean single name', async () => {
    expect(await findGithubName(ghOf(() => ({ ok: true, stdout: 'parker\n' })), git(false), '/')).toBe('parker')
    expect(await findGithubName(ghOf(() => ({ ok: false, stderr: GH_MISSING })), git(true, 'parkerh\n'), '/')).toBe('parkerh')
    expect(await findGithubName(ghOf(() => ({ ok: false, stderr: GH_MISSING })), git(true, 'one\ntwo\n'), '/')).toBeNull()
    expect(await findGithubName(ghOf(() => ({ ok: false })), git(false), '/')).toBeNull()
    expect(await findGithubName(ghOf(() => ({ ok: true, stdout: 'not a name;x' })), git(false), '/')).toBeNull()
  })
})

describe('the sentences', () => {
  it('are one plain sentence each, naming the owner, with no GitHub text', () => {
    expect(addSentence('expired', 'Morgan', 'parker')).toBe('This code stopped adding new people. Ask Morgan for a new one.')
    expect(addSentence('expired', '', 'parker')).toContain('your friend')
    for (const r of ['no-gh', 'signed-out', 'no-right', 'failed', 'no-user'] as const) {
      const s = addSentence(r, 'Morgan', 'parker')
      expect(s).not.toMatch(/HTTP|403|404|422|Validation|API/)
      expect(s.endsWith('.')).toBe(true)
    }
    expect(addSentence('no-user', 'Morgan', 'ghost')).toContain('ghost')
  })
})
