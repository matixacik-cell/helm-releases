import { describe, expect, it } from 'vitest'
import { GIT_MISSING, cloneArgs, findGitWindows, gitEnv, githubSignInNeeded, gitProblem, type GitRunner } from './git'

describe('finding git on Windows', () => {
  const at = (exe: string) => (p: string) => p === exe
  it('PATH first', () => {
    expect(findGitWindows({ Path: 'C:\\tools;D:\\Git\\cmd', ProgramFiles: 'C:\\Program Files' }, at('D:\\Git\\cmd\\git.exe'))).toBe('D:\\Git\\cmd\\git.exe')
  })
  it('a fresh install that is not on PATH yet: the default folders', () => {
    expect(findGitWindows({ Path: 'C:\\tools', ProgramFiles: 'C:\\Program Files' }, at('C:\\Program Files\\Git\\cmd\\git.exe'))).toBe('C:\\Program Files\\Git\\cmd\\git.exe')
    expect(findGitWindows({ Path: '', LOCALAPPDATA: 'C:\\Users\\Parker Novák\\AppData\\Local' }, at('C:\\Users\\Parker Novák\\AppData\\Local\\Programs\\Git\\cmd\\git.exe'))).toBe('C:\\Users\\Parker Novák\\AppData\\Local\\Programs\\Git\\cmd\\git.exe')
  })
  it('not installed: null (and it is asked again next time)', () => {
    expect(findGitWindows({ Path: 'C:\\tools', ProgramFiles: 'C:\\Program Files' }, () => false)).toBeNull()
  })
})

describe('clone and sign-in', () => {
  it('Windows clones with long paths on', () => {
    expect(cloneArgs('r', 'main', 'f', 'win32').slice(0, 3)).toEqual(['-c', 'core.longpaths=true', 'clone'])
    expect(cloneArgs('r', 'main', 'f', 'darwin')[0]).toBe('clone')
  })
  const runner = (stdout: string, ok = true): GitRunner => async () => ({ ok, stdout, stderr: '' })
  it('a sign-in is expected only on Windows, for GitHub, when the credential manager has no account', async () => {
    expect(await githubSignInNeeded(runner(''), '/c', 'https://github.com/a/b', 'win32')).toBe(true)
    expect(await githubSignInNeeded(runner('parker\n'), '/c', 'https://github.com/a/b', 'win32')).toBe(false)
    expect(await githubSignInNeeded(runner('', false), '/c', 'https://github.com/a/b', 'win32')).toBe(false)
    expect(await githubSignInNeeded(runner(''), '/c', 'https://github.com/a/b', 'darwin')).toBe(false)
    expect(await githubSignInNeeded(runner(''), '/c', 'file:///x/y.git', 'win32')).toBe(false)
  })
  it('background git can never open a sign-in window; a click can', () => {
    expect(gitEnv({}).GCM_INTERACTIVE).toBe('false')
    expect(gitEnv({}, true).GCM_INTERACTIVE).toBeUndefined()
  })
  it('cancelled or missing sign-in vs. no access', () => {
    expect(gitProblem('fatal: could not read Username for https://github.com: terminal prompts disabled')).toBe('sign-in')
    expect(gitProblem('fatal: Cannot prompt because user interactivity has been disabled.')).toBe('sign-in')
    expect(gitProblem('remote: Permission to a/b.git denied to parker.')).toBe('permission')
  })
  it('the marker for no git is not a git problem word', () => {
    expect(gitProblem(GIT_MISSING)).toBe('other')
  })
})
