import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runGit } from './git'
import { findGh, githubStatus, publishToGitHub, repoNameFor, type GhRunner } from './github-publish'

const scratch = mkdtempSync(join(tmpdir(), 'helm-publish-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

describe('gh', () => {
  it('finds it: the override, then Homebrew/PATH, then the Windows install folder', () => {
    expect(findGh({ HELM_GH_PATH: '/x/gh' })).toBe('/x/gh')
    expect(findGh({}, 'darwin', (p) => p === '/opt/homebrew/bin/gh')).toBe('/opt/homebrew/bin/gh')
    expect(findGh({ PATH: '', ProgramFiles: 'C:\\Program Files' }, 'win32', (p) => p === 'C:\\Program Files\\GitHub CLI\\gh.exe')).toBe('C:\\Program Files\\GitHub CLI\\gh.exe')
    expect(findGh({ PATH: '' }, 'win32', () => false)).toBeNull()
  })
  it('status: ready, not signed in, not installed', async () => {
    const run = (ok: boolean, stderr = ''): GhRunner => async () => ({ ok, stdout: '', stderr })
    expect(await githubStatus(run(true), '/')).toBe('ready')
    expect(await githubStatus(run(false, 'not logged in'), '/')).toBe('signed-out')
    expect(await githubStatus(run(false, 'HELM_GH_MISSING'), '/')).toBe('no-gh')
  })
  it('repo names GitHub accepts', () => {
    expect(repoNameFor('/Users/you/My Cool Site/')).toBe('My-Cool-Site')
    expect(repoNameFor('C:\\Users\\Parker Novák\\web stránka')).toBe('web-str-nka')
    expect(repoNameFor('/x/???')).toBe('helm-project')
  })
})

describe('publishToGitHub', () => {
  let n = 0
  const folder = () => {
    const d = join(scratch, `site${++n}`)
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'index.html'), '<h1>hi</h1>\n')
    writeFileSync(join(d, '.env'), 'SECRET=1\n')
    return d
  }
  const created: string[][] = []
  const gh = (fail = 0): GhRunner => {
    let left = fail
    return async (_cwd, args) => {
      created.push(args)
      if (left-- > 0) return { ok: false, stdout: '', stderr: 'GraphQL: Name already exists on this account' }
      return { ok: true, stdout: '', stderr: '' }
    }
  }
  it('a plain folder: first commit without secrets, then a PRIVATE repo named after it', async () => {
    const d = folder()
    const steps: string[] = []
    const { held } = await publishToGitHub({ workspace: d, git: runGit, gh: gh(), authorName: 'Parker', onStep: (s) => steps.push(s) })
    expect(held).toEqual(['.env'])
    const tracked = (await runGit(d, ['ls-files'])).stdout.trim().split('\n')
    expect(tracked).toEqual(['index.html'])
    expect(created.at(-1)).toEqual(['repo', 'create', d.split('/').pop(), '--private', '--source', '.', '--remote', 'origin', '--push'])
    expect(steps).toHaveLength(2)
  })
  it('a name that is taken: tries the next one', async () => {
    const d = folder()
    await publishToGitHub({ workspace: d, git: runGit, gh: gh(1), authorName: 'Parker', onStep: () => undefined })
    expect(created.at(-1)![2]).toBe(`${d.split('/').pop()}-2`)
  })
  it('GitHub refusing: a plain error', async () => {
    const d = folder()
    const no: GhRunner = async () => ({ ok: false, stdout: '', stderr: 'error: rate limited' })
    await expect(publishToGitHub({ workspace: d, git: runGit, gh: no, authorName: 'P', onStep: () => undefined })).rejects.toThrow('GitHub said no: rate limited')
  })
})
