import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { WikiEvent, WikiPage } from '@shared/wiki'
import { KnowledgeStore } from '../knowledge/store'
import { knowledgeAdapter, wikiBaseId, type WikiKnowledge } from './knowledge-adapter'
import { estimateRun, findModules, pickSources, planWiki } from './planner'
import { outlineOf, parseWrittenPage, WRITER_MARK, writerTask } from './prompts'
import { insideWorkspace, scanWorkspace, skipReason, type ScannedFile } from './scanner'
import { WikiService } from './service'
import { wikiId } from './store'
import { exportDir, exportWiki, pagesToUpdate, relinkForExport, treeOrder } from './update'
import type { WikiWriter, WriteJob } from './writers'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@t' }
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' })
function scratch(prefix = 'helm-wiki-'): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  dirs.push(d)
  return d
}
function put(root: string, files: Record<string, string | Buffer>): void {
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(root, p, '..'), { recursive: true })
    writeFileSync(join(root, p), body)
  }
}
const f = (path: string, bytes = 2000): ScannedFile => ({ path, bytes })

/** A small web app, like the user's client sites. */
function fixtureRepo(): string {
  const d = scratch()
  sh(d, 'init', '-q', '-b', 'main')
  put(d, {
    'README.md': '# Bakery site\nA site for a bakery.\n',
    'package.json': '{"name":"bakery","scripts":{"dev":"next dev"}}\n',
    '.gitignore': 'node_modules\n.next\nsecret-notes.txt\n',
    '.env': 'STRIPE_KEY=sk_live_secret\n',
    '.env.local': 'X=1\n',
    'secret-notes.txt': 'ignored by gitignore\n',
    'app/page.tsx': 'export default function Page() { return <main>Hello</main> }\n',
    'app/layout.tsx': 'export default function Layout({ children }) { return children }\n',
    'app/api/orders/route.ts': 'export async function POST() { return Response.json({ ok: true }) }\n',
    'components/Hero.tsx': 'export function Hero() { return <h1>Fresh bread</h1> }\n',
    'components/Menu.tsx': 'export function Menu() { return <ul /> }\n',
    'lib/db.ts': 'export const db = {}\n',
    'lib/prices.ts': 'export const prices = { bread: 3 }\n',
    'public/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]),
    'node_modules/react/index.js': 'module.exports = {}\n',
    'dist/out.js': 'built\n',
    'data/blob.txt': Buffer.from([65, 0, 66]),
    'package-lock.json': '{}\n'
  })
  sh(d, 'add', '-A')
  sh(d, 'commit', '-q', '-m', 'first version')
  return d
}

describe('scanner', () => {
  it('skips dependencies, build output, secrets, binaries and lock files', () => {
    expect(skipReason('node_modules/react/index.js')).toBe('dependency-or-build')
    expect(skipReason('packages/web/node_modules/x/a.js')).toBe('dependency-or-build')
    expect(skipReason('dist/app.js')).toBe('dependency-or-build')
    expect(skipReason('.next/server/page.js')).toBe('dependency-or-build')
    expect(skipReason('src/app.min.js')).toBe('dependency-or-build')
    expect(skipReason('.env')).toBe('secret')
    expect(skipReason('.env.production')).toBe('secret')
    expect(skipReason('config/server.pem')).toBe('secret')
    expect(skipReason('id_ed25519')).toBe('secret')
    expect(skipReason('logo.PNG')).toBe('binary')
    expect(skipReason('game.rbxl')).toBe('binary')
    expect(skipReason('package-lock.json')).toBe('lock')
    expect(skipReason('.helm/wiki/index.md')).toBe('helm')
    expect(skipReason('src/app.ts')).toBeUndefined()
    expect(skipReason('.env.example')).toBe('secret') // never even the example: names only come from code
    expect(skipReason('README.md')).toBeUndefined()
  })

  it('a git repo: respects .gitignore and the rules, finds HEAD and branch', async () => {
    const d = fixtureRepo()
    put(d, { 'lib/new-untracked.ts': 'export const fresh = 1\n' })
    const scan = await scanWorkspace(d)
    const paths = scan.files.map((x) => x.path)
    expect(scan.isRepo).toBe(true)
    expect(scan.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(scan.branch).toBe('main')
    expect(paths).toContain('app/page.tsx')
    expect(paths).toContain('lib/new-untracked.ts')
    expect(paths).not.toContain('secret-notes.txt')
    expect(paths.some((p) => p.startsWith('node_modules'))).toBe(false)
    expect(paths).not.toContain('.env')
    expect(paths).not.toContain('.env.local')
    expect(paths).not.toContain('public/logo.png')
    expect(paths).not.toContain('data/blob.txt') // zero byte = binary
    expect(paths).not.toContain('dist/out.js')
    expect(paths).not.toContain('package-lock.json')
    expect(scan.skipped).toBeGreaterThan(3)
  })

  it('not a repo: a plain walk with the same rules', async () => {
    const d = scratch()
    put(d, { 'main.py': 'print(1)\n', '.venv/lib/x.py': 'x\n', 'node_modules/a.js': 'a\n', '.env': 'K=1\n', 'pkg/util.py': 'def f(): pass\n' })
    const scan = await scanWorkspace(d)
    expect(scan.isRepo).toBe(false)
    expect(scan.commit).toBeNull()
    expect(scan.files.map((x) => x.path).sort()).toEqual(['main.py', 'pkg/util.py'])
  })

  it('insideWorkspace refuses escapes', () => {
    expect(insideWorkspace('/p/site', 'src/a.ts')).toBe(true)
    expect(insideWorkspace('/p/site', '../other/a.ts')).toBe(false)
    expect(insideWorkspace('/p/site', 'src/../../x')).toBe(false)
    expect(insideWorkspace('/p/site', '')).toBe(false)
  })
})

describe('planner', () => {
  it('plans the fixed pages plus one per main folder for a web app', () => {
    const files = [f('README.md'), f('package.json'), f('app/page.tsx'), f('app/layout.tsx'), f('app/api/orders/route.ts'), f('components/Hero.tsx'), f('components/Menu.tsx'), f('lib/db.ts'), f('lib/prices.ts')]
    const pages = planWiki({ files, language: 'en', hasHistory: true, name: 'bakery' })
    expect(pages.map((p) => p.id)).toEqual(['overview', 'how-to-run', 'architecture', 'module-app', 'module-components', 'module-lib', 'data-and-apis', 'glossary', 'recent-changes'])
    expect(pages.filter((p) => p.parent === 'architecture').map((p) => p.title)).toEqual(['app', 'components', 'lib'])
    expect(pages.find((p) => p.id === 'overview')!.sources).toContain('README.md')
    expect(pages.find((p) => p.id === 'how-to-run')!.sources).toContain('package.json')
    expect(pages.find((p) => p.id === 'data-and-apis')!.sources).toContain('app/api/orders/route.ts')
    expect(pages.find((p) => p.id === 'recent-changes')!.sources).toEqual([])
    for (const p of pages) expect(p.status).toBe('planned')
  })

  it('looks inside src/ when it holds most of the code (an Electron app like Tinihero)', () => {
    const files = [
      f('package.json'),
      f('README.md'),
      ...['index.ts', 'chats.ts', 'git.ts'].map((n) => f(`src/main/${n}`)),
      ...['App.tsx', 'Sidebar.tsx', 'Chat.tsx'].map((n) => f(`src/renderer/${n}`)),
      ...['types.ts', 'ipc.ts'].map((n) => f(`src/shared/${n}`)),
      f('src/preload/index.ts'),
      f('src/preload/api.ts'),
      f('scripts/build.mjs'),
      f('scripts/e2e.mjs'),
      f('docs/PLAN.md'),
      f('docs/HANDOFF.md')
    ]
    const mods = findModules(files).map((m) => m.path)
    expect(mods).toEqual(['scripts', 'src/main', 'src/preload', 'src/renderer', 'src/shared'])
    expect(mods).not.toContain('docs')
  })

  it('a python project without git history: no Recent changes, Slovak titles', () => {
    const files = [f('pyproject.toml'), f('engine/__init__.py'), f('engine/leads.py'), f('engine/models.py'), f('cli/main.py'), f('cli/args.py'), f('tests/test_leads.py'), f('tests/test_cli.py')]
    const pages = planWiki({ files, language: 'sk', hasHistory: false, name: 'leads' })
    expect(pages.map((p) => p.id)).not.toContain('recent-changes')
    expect(pages[0]!.title).toBe('Prehľad')
    expect(pages.map((p) => p.id)).toContain('module-engine')
    expect(pages.map((p) => p.id)).not.toContain('module-tests')
  })

  it('a tiny folder with only top-level files still gets a sensible wiki', () => {
    const pages = planWiki({ files: [f('index.html'), f('style.css'), f('script.js')], language: 'en', hasHistory: false, name: 'site' })
    expect(pages.map((p) => p.id)).toEqual(['overview', 'how-to-run', 'architecture', 'glossary'])
    expect(pages[0]!.sources.length).toBeGreaterThan(0)
  })

  it('pickSources ranks readme/entry files first, skips tests and keeps to the byte budget', () => {
    const picked = pickSources([f('src/util/strings.test.ts'), f('src/index.ts'), f('README.md'), f('src/huge.ts', 200_000), f('src/a.ts')], 3, 50_000)
    expect(picked[0]).toBe('README.md')
    expect(picked).toContain('src/index.ts')
    expect(picked).not.toContain('src/huge.ts')
    expect(picked).not.toContain('src/util/strings.test.ts')
  })

  it('estimateRun grows with pages and shrinks with parallel writers', () => {
    const pages = planWiki({ files: [f('README.md'), f('a/x.ts'), f('a/y.ts'), f('b/x.ts'), f('b/y.ts')], language: 'en', hasHistory: true, name: 'x' })
    const one = estimateRun(pages, [f('README.md')], 1)
    const four = estimateRun(pages, [f('README.md')], 4)
    expect(one.tokens).toBeGreaterThan(pages.length * 4000)
    expect(four.minutes).toBeLessThan(one.minutes)
  })
})

describe('writer prompt and its answer', () => {
  const page: WikiPage = { id: 'overview', title: 'Overview', goal: 'What it is.', sources: ['README.md'], cites: ['README.md'], status: 'planned' }
  it('the task names the page, its files, language and the two parts', () => {
    const t = writerTask(page, { name: 'bakery', language: 'sk', pages: [page], outline: 'app/ (3 files)' })
    expect(t.startsWith(WRITER_MARK)).toBe(true)
    expect(t).toContain('- README.md')
    expect(t).toContain('Slovak')
    expect(t).toContain('## Pre vývojárov')
    expect(t).toMatch(/Never copy secret values/)
  })
  it('parseWrittenPage strips a fence and chatter, and keeps only real cited files', () => {
    const raw = 'Here is the page:\n\n```markdown\n# Bakery\n\nSee [the app](app/page.tsx) and `lib/db.ts:3` and [x](src/missing.ts) and [web](https://x.y).\n```'
    const w = parseWrittenPage(raw, new Set(['app/page.tsx', 'lib/db.ts']))
    expect(w.markdown.startsWith('# Bakery')).toBe(true)
    expect(w.title).toBe('Bakery')
    expect(w.cites).toEqual(['app/page.tsx', 'lib/db.ts'])
  })
  it('outlineOf lists folders with counts', () => {
    expect(outlineOf(['a.ts', 'src/x.ts', 'src/main/y.ts', 'src/main/z.ts'])).toBe('src/ (3 files)\n  src/main/ (2 files)\n(top level: 1 file)')
  })
})

describe('incremental update + export', () => {
  const p = (id: string, cites: string[], extra: Partial<WikiPage> = {}): WikiPage => ({ id, title: id, goal: '', sources: [], cites, status: 'done', ...extra })
  const pages = [p('overview', ['README.md']), p('architecture', ['src/a.ts', 'src/b.ts']), p('module-src', ['src/b.ts'], { parent: 'architecture' }), p('glossary', []), p('recent-changes', [])]

  it('rewrites only pages citing a changed file, plus Recent changes', () => {
    expect(pagesToUpdate(pages, ['src/b.ts']).map((x) => x.id)).toEqual(['architecture', 'module-src', 'recent-changes'])
    expect(pagesToUpdate(pages, ['README.md']).map((x) => x.id)).toEqual(['overview', 'recent-changes'])
    expect(pagesToUpdate(pages, [])).toEqual([])
    expect(pagesToUpdate(pages, null)).toHaveLength(pages.length)
  })

  it('treeOrder puts children under their parent', () => {
    expect(treeOrder(pages).map(({ page, depth }) => `${depth}:${page.id}`)).toEqual(['0:overview', '0:architecture', '1:module-src', '0:glossary', '0:recent-changes'])
  })

  it('relinks cited files for the export folder only', () => {
    expect(relinkForExport('[a](src/a.ts) [b](./src/b.ts#L3) [w](https://x) [o](other.md)', new Set(['src/a.ts', 'src/b.ts']))).toBe('[a](../../src/a.ts) [b](../../src/b.ts#L3) [w](https://x) [o](other.md)')
  })

  it('exportWiki writes .helm/wiki and nothing else in the project', () => {
    const d = scratch()
    put(d, { 'src/a.ts': 'x\n' })
    const before = readdirSync(d).sort()
    const out = exportWiki({ version: 1, id: 'x', dir: d, name: 'x', language: 'en', options: { autoUpdate: false, autoExport: true, citation: true }, commit: null, pages: [p('overview', ['src/a.ts']), p('glossary', [], { status: 'failed' })] }, (id) => (id === 'overview' ? '# Overview\n[a](src/a.ts)\n' : null))
    expect(out).toBe(exportDir(d))
    expect(readdirSync(d).sort()).toEqual([...before, '.helm'].sort())
    expect(readdirSync(join(d, '.helm'))).toEqual(['wiki'])
    expect(readdirSync(out).sort()).toEqual(['index.md', 'overview.md'])
    expect(readFileSync(join(out, 'overview.md'), 'utf8')).toContain('](../../src/a.ts)')
  })
})

/** A fake page writer: answers each task with a page citing its first source. */
function fakeWriter(opts: { delayMs?: number; fail?: (job: WriteJob) => boolean } = {}): WikiWriter & { jobs: WriteJob[]; cancelled: string[] } {
  const jobs: WriteJob[] = []
  const cancelled: string[] = []
  const waiting = new Map<string, (e: Error) => void>()
  return {
    jobs,
    cancelled,
    async write(job) {
      jobs.push(job)
      await new Promise<void>((res, rej) => {
        waiting.set(job.key, rej)
        setTimeout(res, opts.delayMs ?? 1)
      })
      waiting.delete(job.key)
      if (opts.fail?.(job)) throw new Error('model said no')
      const title = /^Page: (.+)$/m.exec(job.task)![1]!
      const src = /^- (\S+\.\w+)$/m.exec(job.task)?.[1]
      return `# ${title}\n\nPlain words about ${title}.${src ? ` See [${src}](${src}).` : ''}\n\n## For builders\n\nDetails.\n`
    },
    async cancel(key) {
      cancelled.push(key)
      waiting.get(key)?.(new Error('Stopped.'))
    }
  }
}

describe('WikiService', () => {
  function service(writer: WikiWriter) {
    const root = scratch('helm-wiki-home-')
    const events: WikiEvent[] = []
    const knowledge = stubKnowledge()
    const s = new WikiService({ root: () => root, writer, knowledge, emit: (e) => events.push(e) })
    return { s, root, events, knowledge }
  }

  it('generates every planned page, saves markdown, publishes to knowledge search', async () => {
    const d = fixtureRepo()
    const w = fakeWriter()
    const { s, root, events, knowledge } = service(w)
    const est = await s.estimate(d)
    expect(est.files).toBeGreaterThan(5)
    expect(est.pages[0]!.title).toBe('Overview')
    await s.generate({ dir: d, language: 'en', options: { autoUpdate: false, autoExport: false, citation: true }, brain: { brain: 'deepseek' } })
    await s.idle()
    const st = await s.get(d)
    expect(st.run).toBeNull()
    expect(st.wiki!.pages.every((p) => p.status === 'done')).toBe(true)
    expect(st.lastNote).toMatch(/^Wrote (\d+) of \1 pages\.$/)
    expect(st.wiki!.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(existsSync(join(root, wikiId(d), 'pages', 'overview.md'))).toBe(true)
    expect(s.page(d, 'overview')).toContain('Plain words about Overview')
    expect(w.jobs.every((j) => j.brain.brain === 'deepseek' && j.dir === d)).toBe(true)
    expect(knowledge.calls.at(-1)).toMatchObject({ op: 'publish', pages: st.wiki!.pages.length })
    expect(events.some((e) => e.type === 'state' && e.state.run?.phase === 'writing')).toBe(true)
    expect(existsSync(exportDir(d))).toBe(false) // Auto Export is off
    expect(s.search(d, 'plain words about overview')[0]!.pageId).toBe('overview')
    expect(s.list()).toMatchObject([{ dir: d, done: st.wiki!.pages.length, running: false }])
  })

  it('Citation: the real adapter publishes the pages as a knowledge base attached to the workspace, and removes it', async () => {
    const d = fixtureRepo()
    const kroot = scratch('helm-wiki-knowledge-')
    const store = new KnowledgeStore({ root: kroot })
    try {
      const knowledge = knowledgeAdapter({ syncFolder: (x) => store.syncFolder(x), removeFolder: (id) => store.remove(id) })
      const root = scratch('helm-wiki-home-')
      const s = new WikiService({ root: () => root, writer: fakeWriter(), knowledge, emit: () => undefined })
      await s.generate({ dir: d, language: 'en', options: { autoUpdate: false, autoExport: false, citation: true }, brain: { brain: 'deepseek' } })
      await s.idle()
      const st = await s.get(d)
      expect(st.indexed).toBe(true)
      const id = wikiBaseId(wikiId(d))
      const base = store.get(id)
      expect(base.name).toBe(`Repo Wiki: ${st.wiki!.name}`)
      expect(base.sources).toHaveLength(st.wiki!.pages.length)
      // A chat in that workspace (or a folder inside it) can search it.
      expect(store.basesFor('any-chat', join(d, 'src')).map((b) => b.id)).toContain(id)
      const hits = store.search('plain words about overview', [id])
      expect(hits[0]).toMatchObject({ baseId: id, title: 'Overview' })
      // Citation off: the base goes away.
      await s.setOptions(d, { citation: false })
      expect(store.list().some((b) => b.id === id)).toBe(false)
      expect((await s.get(d)).indexed).toBe(false)
    } finally {
      store.close()
    }
  })

  it('Auto Update: after a commit, rewrites only the pages citing changed files', async () => {
    const d = fixtureRepo()
    const w = fakeWriter()
    const { s, events } = service(w)
    await s.generate({ dir: d, language: 'en', options: { autoUpdate: true, autoExport: true, citation: true }, brain: { brain: 'claude' } })
    await s.idle()
    expect(existsSync(join(exportDir(d), 'index.md'))).toBe(true) // Auto Export on
    expect((await s.update(d)).note).toMatch(/No new commits/)
    const cites = (await s.get(d)).wiki!.pages.filter((p) => p.cites.includes('lib/db.ts')).map((p) => p.title)
    expect(cites.length).toBeGreaterThan(0)
    put(d, { 'lib/db.ts': 'export const db = { orders: [] }\n' })
    sh(d, 'commit', '-qam', 'orders table')
    w.jobs.length = 0
    await s.autoTick()
    const rewritten = w.jobs.map((j) => j.title).sort()
    expect(rewritten).toEqual([...cites, 'Recent changes'].sort())
    const auto = events.find((e) => e.type === 'auto-updated')
    expect(auto).toMatchObject({ type: 'auto-updated', dir: d })
    expect((await s.get(d)).lastNote).toMatch(/^Updated \d+ pages?\.$/)
    expect((await s.get(d)).wiki!.commit).toBe(sh(d, 'rev-parse', 'HEAD').trim())
  })

  it('a commit touching no cited file rewrites only Recent changes', async () => {
    const d = fixtureRepo()
    const w = fakeWriter()
    const { s } = service(w)
    await s.generate({ dir: d, language: 'en', options: { autoUpdate: true, autoExport: false, citation: true }, brain: { brain: 'claude' } })
    await s.idle()
    put(d, { 'notes/todo.txt': 'buy flour\n' })
    sh(d, 'add', '-A')
    sh(d, 'commit', '-qm', 'notes')
    w.jobs.length = 0
    const r = await s.update(d)
    expect(r.updated).toEqual(['Recent changes'])
  })

  it('Stop keeps written pages and marks the rest planned', async () => {
    const d = fixtureRepo()
    const w = fakeWriter({ delayMs: 400 })
    const { s } = service(w)
    await s.generate({ dir: d, language: 'en', options: { autoUpdate: false, autoExport: false, citation: false }, brain: { brain: 'claude' } })
    for (let i = 0; i < 200 && !(await s.get(d)).run?.writing.length; i++) await new Promise((r) => setTimeout(r, 5))
    await s.cancel(d)
    const st = await s.get(d)
    expect(st.run).toBeNull()
    expect(st.lastNote).toMatch(/^Stopped: \d+ of \d+ pages written\.$/)
    expect(st.wiki!.pages.some((p) => p.status === 'planned')).toBe(true)
    expect(st.wiki!.pages.some((p) => p.status === 'writing')).toBe(false)
    expect(w.cancelled.length).toBeGreaterThan(0)
  })

  it('a failed page is marked and can be regenerated alone', async () => {
    const d = fixtureRepo()
    let failGlossary = true
    const w = fakeWriter({ fail: (j) => failGlossary && j.title === 'Glossary' })
    const { s } = service(w)
    await s.generate({ dir: d, language: 'en', options: { autoUpdate: false, autoExport: false, citation: true }, brain: { brain: 'claude' } })
    await s.idle()
    let st = await s.get(d)
    expect(st.wiki!.pages.find((p) => p.id === 'glossary')).toMatchObject({ status: 'failed', error: 'model said no' })
    expect(st.lastNote).toMatch(/1 page failed/)
    failGlossary = false
    w.jobs.length = 0
    await s.regeneratePage(d, 'glossary')
    await s.idle()
    st = await s.get(d)
    expect(w.jobs.map((j) => j.title)).toEqual(['Glossary'])
    expect(st.wiki!.pages.find((p) => p.id === 'glossary')!.status).toBe('done')
    expect(st.wiki!.pages.find((p) => p.id === 'glossary')!.error).toBeUndefined()
  })

  it('Citation off unpublishes; Auto Export on copies at once', async () => {
    const d = fixtureRepo()
    const { s, knowledge } = service(fakeWriter())
    await s.generate({ dir: d, language: 'en', options: { autoUpdate: false, autoExport: false, citation: true }, brain: { brain: 'claude' } })
    await s.idle()
    await s.setOptions(d, { citation: false })
    expect(knowledge.calls.at(-1)).toMatchObject({ op: 'unpublish' })
    await s.setOptions(d, { autoExport: true })
    expect(existsSync(join(exportDir(d), 'overview.md'))).toBe(true)
  })
})

/** Records what would have been indexed (`calls`). */
export function stubKnowledge(): WikiKnowledge & { calls: { op: 'publish' | 'unpublish'; wikiId: string; pages?: number }[] } {
  const calls: { op: 'publish' | 'unpublish'; wikiId: string; pages?: number }[] = []
  return {
    calls,
    async publish(input) {
      calls.push({ op: 'publish', wikiId: input.wikiId, pages: input.pages.length })
      return { indexed: false }
    },
    async unpublish(input) {
      calls.push({ op: 'unpublish', wikiId: input.wikiId })
    }
  }
}
