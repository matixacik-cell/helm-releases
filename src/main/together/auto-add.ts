/**
 * Adding a friend to the GitHub repo when they type a valid code. Electron-free: the service
 * supplies the runners. Helm only drives each person's own `gh`, never stores a token, and every
 * username is checked here and passed as one argument, never through a shell.
 *
 * The owner's Helm is the only judge (service.ts `judgeAdd`). What goes over the channel is a
 * username and a proof: an HMAC keyed with the code's secret, so the secret never travels and
 * the owner can tell which of its codes the friend holds.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { decodeShareCode, packRepo } from '@shared/together-code'
import { GH_MISSING, type GhRunner } from './github-publish'
import type { GitRunner } from './git'

export type AddResult = 'invited' | 'already' | 'expired' | 'no-gh' | 'signed-out' | 'no-right' | 'no-user' | 'failed'
export const ADD_RESULTS: readonly AddResult[] = ['invited', 'already', 'expired', 'no-gh', 'signed-out', 'no-right', 'no-user', 'failed']
export const isAddResult = (v: unknown): v is AddResult => ADD_RESULTS.includes(v as AddResult)
export const isGood = (r: AddResult): boolean => r === 'invited' || r === 'already'

/** GitHub's format: letters, digits and single hyphens, no hyphen at either end, at most 39 long. */
export function isGithubUser(name: unknown): name is string {
  return typeof name === 'string' && name.length <= 39 && /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9]))*$/.test(name)
}

/** "owner/name" for a GitHub repo URL (https or ssh), else null. */
export function githubPath(repo: string | null): string | null {
  const packed = packRepo(repo)
  if (!packed?.startsWith('gh:')) return null
  const path = packed.slice(3)
  const parts = path.split('/')
  return parts.length === 2 && parts.every((p) => p && !/^\.+$/.test(p)) ? path : null
}

const proofText = (invite: string | undefined, nonce: string, user: string) => ['helm-add-v1', invite ?? '', nonce, user].join('\n')

/** What the friend's Helm sends with a username (needs the code's secret and its invite). */
export function addProof(code: string, nonce: string, user: string): string {
  const { secret, info } = decodeShareCode(code)
  return createHmac('sha256', secret).update(proofText(info.invite, nonce, user)).digest('hex')
}

export function proofMatches(code: string, nonce: string, user: string, proof: unknown): boolean {
  if (typeof proof !== 'string' || proof.length !== 64) return false
  const want = Buffer.from(addProof(code, nonce, user))
  const got = Buffer.from(proof)
  return want.length === got.length && timingSafeEqual(want, got)
}

function classify(stderr: string): AddResult | 'not-found' {
  if (stderr === GH_MISSING) return 'no-gh'
  if (/rate limit|abuse|secondary/i.test(stderr)) return 'failed'
  if (/not logged in|gh auth login|HTTP 401/i.test(stderr)) return 'signed-out'
  if (/HTTP 403/i.test(stderr)) return 'no-right'
  if (/HTTP 404/i.test(stderr)) return 'not-found'
  return 'failed'
}

/** The owner's own gh adds them with permission to change files. Safe to repeat. */
export async function addCollaborator(gh: GhRunner, cwd: string, path: string, user: string): Promise<AddResult> {
  const r = await gh(cwd, ['api', '-X', 'PUT', `repos/${path}/collaborators/${user}`, '-f', 'permission=push'])
  // 201 + the invitation, or an empty 204: already on the repo.
  if (r.ok) return r.stdout.trim() ? 'invited' : 'already'
  const why = classify(r.stderr)
  if (why !== 'not-found') return why
  // GitHub says 404 for a person who does not exist and for a repo this account cannot manage.
  const who = await gh(cwd, ['api', `users/${user}`])
  if (who.ok) return 'no-right'
  const whyUser = classify(who.stderr)
  return whyUser === 'not-found' ? 'no-user' : whyUser
}

/** After the 24 hours: only someone GitHub already lists. Never adds anyone. */
export async function alreadyAdded(gh: GhRunner, cwd: string, path: string, user: string): Promise<AddResult> {
  if ((await gh(cwd, ['api', `repos/${path}/collaborators/${user}`])).ok) return 'already'
  const r = await gh(cwd, ['api', `repos/${path}/invitations?per_page=100`])
  if (r.ok && invitationsOf(r.stdout).some((i) => i.invitee?.login?.toLowerCase() === user.toLowerCase())) return 'invited'
  return 'expired'
}

interface Invitation {
  id?: unknown
  invitee?: { login?: string }
  repository?: { full_name?: string }
}

function invitationsOf(json: string): Invitation[] {
  try {
    const list = JSON.parse(json) as unknown
    return Array.isArray(list) ? (list as Invitation[]) : []
  } catch {
    return []
  }
}

/** The friend's own gh accepts the invite to this repo. False = not there (yet), or no gh. */
export async function acceptInvite(gh: GhRunner, cwd: string, path: string): Promise<boolean> {
  const r = await gh(cwd, ['api', 'user/repository_invitations?per_page=100'])
  if (!r.ok) return false
  const invite = invitationsOf(r.stdout).find((i) => i.repository?.full_name?.toLowerCase() === path.toLowerCase())
  if (!invite || !Number.isSafeInteger(invite.id)) return false
  return (await gh(cwd, ['api', '-X', 'PATCH', `user/repository_invitations/${invite.id}`])).ok
}

/** Their GitHub username: gh first, then what Git's credential manager knows. Null = ask them. */
export async function findGithubName(gh: GhRunner, git: GitRunner, cwd: string): Promise<string | null> {
  const r = await gh(cwd, ['api', 'user', '--jq', '.login'])
  const login = r.ok ? r.stdout.trim() : ''
  if (isGithubUser(login)) return login
  const gcm = await git(cwd, ['credential-manager', 'github', 'list'], { timeoutMs: 5_000 })
  const accounts = gcm.ok ? gcm.stdout.split(/\r?\n/).map((l) => l.trim()).filter(isGithubUser) : []
  // Several accounts: only they know which one.
  return accounts.length === 1 ? accounts[0]! : null
}

const who = (owner: string) => owner || 'your friend'

/** One plain sentence for every way it can end badly (GitHub's own words never reach anyone). */
export function addSentence(result: AddResult, owner: string, user: string): string {
  switch (result) {
    case 'expired':
      return `This code stopped adding new people. Ask ${who(owner)} for a new one.`
    case 'no-gh':
    case 'signed-out':
      return `Tinihero on ${owner ? `${owner}’s` : 'your friend’s'} computer needs the GitHub command-line tool, signed in, to add you. Ask them to set it up, then press Join again.`
    case 'no-right':
      return `${owner || 'Your friend'} cannot add people to this GitHub project. Ask whoever owns it to add you, then press Join again.`
    case 'no-user':
      return `GitHub has no account called ${user}. Check the name, then press Join again.`
    default:
      return 'GitHub did not add you just now. Press Join again in a minute.'
  }
}

export const ADD_UNREACHED = 'Tinihero could not reach the live channel to get you added. Check your internet connection, then press Join again.'
export const ADD_NOT_OPEN = 'Your friend’s Tinihero needs to be open to add you to the project. Ask them to open Tinihero, then press Join again.'
export const STILL_NO_ACCESS = 'Tinihero is still not allowed to download this project. Check you are signed in to GitHub with the right account, then press Join again.'
export const INVITE_NOT_ACCEPTED = 'Tinihero waited a few minutes and the invite on GitHub is still not accepted. Accept it, then press Join again.'
export const ACCEPT_LINE = 'Click Accept on the GitHub page that just opened. Tinihero carries on by itself.'
export const ASKING_LINE = 'Asking your friend’s Tinihero to add you on GitHub…'
