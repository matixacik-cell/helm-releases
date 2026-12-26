/**
 * The native save-point photo (helm-tools git-snapshot) must give the very tree `git add -A` + write-tree
 * gives on the same kept index, in every shape of folder a chat can have. Needs the built helm-tools
 * (HELM_TOOLS_BIN or native/helm-tools/target/release); skipped without it.
 */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findRepo, GIT, HELM_INDEX, repoPlace, snapshotTree } from './checkpoints'

process.env.GIT_CONFIG_COUNT = '1'
process.env.GIT_CONFIG_KEY_0 = 'core.autocrlf'
process.env.GIT_CONFIG_VALUE_0 = 'false'

const exe = process.env.HELM_TOOLS_BIN ?? join(__dirname, '..', '..', 'native', 'helm-tools', 'target', 'release', process.platform === 'win32' ? 'helm-tools.exe' : 'helm-tools')
const have = existsSync(exe)
if (have) process.env.HELM_TOOLS_BIN = exe

const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' }
const sh = (cwd: string, ...args: string[]) => execFileSync(GIT, args, { cwd, env, encoding: 'utf8' })
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  delete process.env.HELM_SNAPSHOT_GIT
})

function repo(): string {
  const d = mkdtempSync(join(tmpdir(), 'helm-snap-'))
  dirs.push(d)
  sh(d, 'init', '-q', '-b', 'main')
  return d
}
const write = (d: string, rel: string, text: string) => {
  mkdirSync(join(d, rel, '..'), { recursive: true })
  writeFileSync(join(d, rel), text)
}

/** The tree git makes with `add -A` on a fresh copy of the kept index, and the one the native tool makes. */
async function both(dir: string): Promise<{ git: string; native: string }> {
  const r = (await findRepo(dir))!
  const place = (await repoPlace(r.root))!
  const kept = join(place.gitDir, HELM_INDEX)
  // The native tool first (it keeps the index for next time), then git on a copy of the same index.
  const native = await snapshotTree(r)
  const copy = join(place.gitDir, 'helm-index-git')
  if (existsSync(kept)) writeFileSync(copy, readFileSync(kept))
  else rmSync(copy, { force: true })
  const g = { ...env, GIT_INDEX_FILE: copy }
  execFileSync(GIT, ['add', '-A', '--', r.spec], { cwd: r.root, env: g })
  const git = execFileSync(GIT, ['write-tree'], { cwd: r.root, env: g, encoding: 'utf8' }).trim()
  return { git, native }
}

describe.skipIf(!have)('native save-point photo = git add -A', () => {
  it('a plain folder: tracked, new, ignored, nested folders, deleted, then edits', async () => {
    const d = repo()
    write(d, 'a.txt', 'one\n')
    write(d, 'src/b.ts', 'export const b = 1\n')
    write(d, '.gitignore', 'dist/\n*.log\n')
    write(d, 'dist/out.js', 'built\n')
    write(d, 'notes.log', 'ignored\n')
    sh(d, 'add', '-A')
    sh(d, 'commit', '-q', '-m', 'start')
    write(d, 'src/new.ts', 'new\n')
    write(d, '.hidden', 'dot\n')
    write(d, 'deep/er/x.md', '# x\n')
    let r = await both(d)
    expect(r.native).toBe(r.git)
    // A second photo of the same folder is the same tree, from the kept index this time.
    r = await both(d)
    expect(r.native).toBe(r.git)
    // Edits of every kind.
    write(d, 'a.txt', 'one\ntwo\n')
    rmSync(join(d, 'src', 'b.ts'))
    write(d, 'src/same-size.ts', 'ab\n')
    r = await both(d)
    expect(r.native).toBe(r.git)
    // A same-size edit made right after the photo (the racy case): still seen.
    write(d, 'src/same-size.ts', 'cd\n')
    r = await both(d)
    expect(r.native).toBe(r.git)
  })

  it('a tracked file that becomes ignored stays in the photo; a nested repo is one gitlink; a subfolder spec', async () => {
    const d = repo()
    write(d, 'keep.txt', 'tracked\n')
    write(d, 'site/index.html', '<h1>hi</h1>\n')
    sh(d, 'add', '-A')
    sh(d, 'commit', '-q', '-m', 'start')
    write(d, '.gitignore', 'keep.txt\n')
    const nested = join(d, 'site', 'lib')
    mkdirSync(nested, { recursive: true })
    sh(nested, 'init', '-q', '-b', 'main')
    write(nested, 'x.txt', 'x\n')
    sh(nested, 'add', '-A')
    sh(nested, 'commit', '-q', '-m', 'inner')
    let r = await both(d)
    expect(r.native).toBe(r.git)
    // Only the chat's subfolder.
    write(d, 'other/o.txt', 'outside\n')
    write(d, 'site/about.html', 'about\n')
    const sub = join(d, 'site')
    r = await both(sub)
    expect(r.native).toBe(r.git)
  })

  it.skipIf(process.platform === 'win32')('executable bits and symlinks', async () => {
    const d = repo()
    write(d, 'run.sh', '#!/bin/sh\necho hi\n')
    chmodSync(join(d, 'run.sh'), 0o755)
    symlinkSync('run.sh', join(d, 'link'))
    let r = await both(d)
    expect(r.native).toBe(r.git)
    chmodSync(join(d, 'run.sh'), 0o644)
    r = await both(d)
    expect(r.native).toBe(r.git)
  })

  it('an edit in the same second as the last photo, with the time set back, is still seen', async () => {
    const d = repo()
    write(d, 'f.txt', 'aa\n')
    let r = await both(d)
    expect(r.native).toBe(r.git)
    // Same size, same mtime as the kept index knows: only the racy rule (file not older than the index) catches it.
    const place = (await repoPlace(d))!
    const idx = join(place.gitDir, HELM_INDEX)
    const now = new Date()
    utimesSync(idx, now, now)
    write(d, 'f.txt', 'bb\n')
    utimesSync(join(d, 'f.txt'), now, now)
    r = await both(d)
    expect(r.native).toBe(r.git)
    const blob = execFileSync(GIT, ['cat-file', '-p', `${r.native}:f.txt`], { cwd: d, encoding: 'utf8' })
    expect(blob).toBe('bb\n')
  })
})
