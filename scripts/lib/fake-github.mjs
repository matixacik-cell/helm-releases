/**
 * A stand-in for a private GitHub repo in tests (never github.com): `git http-backend` over HTTP,
 * refusing anyone who is not on the repo the way GitHub does (404, "Repository not found").
 * Each person's git points at it with a url.insteadOf in their scratch HOME, and says who they are in the path:
 *   [url "http://127.0.0.1:PORT/as/parker/"] insteadOf = https://github.com/
 * People and invitations live in one JSON state file, shared with scripts/lib/fake-gh.mjs (FAKE_GH_STATE).
 */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

export async function startFakeGithub({ root, stateFile }) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x')
    const m = /^\/as\/([^/]+)\/([^/]+)\/([^/.]+)(?:\.git)?(\/.*)$/.exec(url.pathname)
    const deny = () => res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Repository not found.\n')
    if (!m) return deny()
    const state = JSON.parse(readFileSync(stateFile, 'utf8'))
    if (!state.collaborators.includes(m[1])) return deny()
    const env = {
      ...process.env,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: '1',
      PATH_INFO: `/${m[2]}/${m[3]}.git${m[4]}`,
      REQUEST_METHOD: req.method,
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: req.headers['content-type'] ?? '',
      HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
      REMOTE_USER: m[1],
      REMOTE_ADDR: '127.0.0.1'
    }
    const cgi = spawn('git', ['http-backend'], { env })
    req.pipe(cgi.stdin)
    let head = Buffer.alloc(0)
    let sent = false
    cgi.stdout.on('data', (d) => {
      if (sent) return void res.write(d)
      head = Buffer.concat([head, d])
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) return
      const lines = head.subarray(0, end).toString().split('\r\n')
      const status = Number(lines.find((l) => /^Status:/i.test(l))?.split(' ')[1] ?? 200)
      const headers = {}
      for (const l of lines) {
        const i = l.indexOf(':')
        if (i > 0 && !/^Status/i.test(l)) headers[l.slice(0, i)] = l.slice(i + 1).trim()
      }
      res.writeHead(status, headers)
      res.write(head.subarray(end + 4))
      sent = true
    })
    cgi.on('close', () => res.end())
    cgi.on('error', () => res.destroy())
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { port: server.address().port, close: () => new Promise((r) => server.close(r)) }
}

/**
 * A stand-in for GitHub's public API + codeload for the skill market (never github.com). Every repo is
 * a real git repo at `<reposRoot>/<owner>/<repo>`, so a test changes a skill by committing to it.
 * Base URLs: `api` = HELM_GITHUB_API, `codeload` = HELM_GITHUB_CODELOAD. Answers the three calls Helm makes:
 *   GET {api}/repos/o/r                         -> { stargazers_count, owner: { login, type } } (`repoInfo['o/r']` = { stars, type })
 *   GET {api}/repos/o/r/commits/<ref>           (Accept: application/vnd.github.sha) -> the sha as text
 *   GET {api}/repos/o/r/commits?path=F&per_page=1 -> [{ sha, commit: { message, committer: { date } } }]
 *   GET {api}/repos/o/r/git/trees/<sha>?recursive=1 -> { sha, tree: [{ path, mode, type, sha, size }] }
 *   GET {raw}/o/r/<sha>/<path>                   -> one file at that commit
 *   GET {codeload}/o/r/tar.gz/<sha>              -> git archive, top folder "r-<sha>/"
 * `log` lists every request; `limit(true)` answers 403 with x-ratelimit-remaining: 0 like GitHub;
 * `slow({ api, raw, tarball })` delays those answers (ms) to prove the screen never waits for them.
 */
export async function startFakeGithubApi({ reposRoot, avatarsDir, repoInfo = {} }) {
  const { execFileSync } = await import('node:child_process')
  const { existsSync, readdirSync, readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const log = []
  let limited = false
  let delays = { api: 0, raw: 0, tarball: 0 }
  /** Bytes a second for every answer (0 = as fast as the disk), like a real connection. */
  let bandwidth = 0
  const git = (dir, args, opts = {}) => execFileSync('git', ['-C', dir, ...args], { maxBuffer: 256 * 1024 * 1024, ...opts })
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    log.push({ method: req.method, path: url.pathname, query: url.search })
    const kind = url.pathname.startsWith('/api/') ? 'api' : url.pathname.startsWith('/raw/') ? 'raw' : url.pathname.startsWith('/codeload/') ? 'tarball' : ''
    if (kind && delays[kind]) await new Promise((r) => setTimeout(r, delays[kind]))
    const send = (status, body, type = 'application/json', headers = {}) => {
      res.writeHead(status, { 'Content-Type': type, ...headers })
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body))
      if (!bandwidth || buf.length < 64 * 1024) return void res.end(buf)
      // Trickle it out at `bandwidth` bytes a second.
      let off = 0
      const step = () => {
        if (off >= buf.length) return void res.end()
        const chunk = buf.subarray(off, off + 64 * 1024)
        off += chunk.length
        res.write(chunk)
        setTimeout(step, (chunk.length / bandwidth) * 1000)
      }
      step()
    }
    let m = /^\/api\/repos\/([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (m) {
      if (limited) return send(403, JSON.stringify({ message: 'API rate limit exceeded' }), 'application/json', { 'x-ratelimit-remaining': '0' })
      if (!existsSync(join(reposRoot, m[1], m[2]))) return send(404, JSON.stringify({ message: 'Not Found' }))
      const info = repoInfo[`${m[1]}/${m[2]}`] ?? {}
      return send(200, JSON.stringify({ full_name: `${m[1]}/${m[2]}`, stargazers_count: info.stars ?? 0, owner: { login: m[1], type: info.type ?? 'User' } }))
    }
    m = /^\/api\/repos\/([^/]+)\/([^/]+)\/git\/trees\/([0-9a-f]{40})$/.exec(url.pathname)
    if (m) {
      if (limited) return send(403, JSON.stringify({ message: 'API rate limit exceeded' }), 'application/json', { 'x-ratelimit-remaining': '0' })
      const dir = join(reposRoot, m[1], m[2])
      if (!existsSync(dir)) return send(404, JSON.stringify({ message: 'Not Found' }))
      try {
        const root = git(dir, ['rev-parse', `${m[3]}^{tree}`], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
        const lines = git(dir, ['ls-tree', '-r', '-t', '-l', '--full-tree', m[3]]).toString().split('\n').filter(Boolean)
        const tree = lines.map((l) => {
          const [meta, path] = l.split('\t')
          const [mode, type, sha, size] = meta.split(/\s+/)
          return { path, mode, type, sha, ...(type === 'blob' ? { size: Number(size) } : {}) }
        })
        return send(200, JSON.stringify({ sha: root, tree, truncated: false }))
      } catch {
        return send(404, JSON.stringify({ message: 'Not Found' }))
      }
    }
    m = /^\/raw\/([^/]+)\/([^/]+)\/([0-9a-f]{40})\/(.+)$/.exec(url.pathname)
    if (m) {
      const dir = join(reposRoot, m[1], m[2])
      try {
        return send(200, git(dir, ['show', `${m[3]}:${decodeURIComponent(m[4])}`], { stdio: ['ignore', 'pipe', 'ignore'] }), 'text/plain')
      } catch {
        return send(404, '404: Not Found', 'text/plain')
      }
    }
    m = /^\/api\/repos\/([^/]+)\/([^/]+)\/commits(?:\/([^/]+))?$/.exec(url.pathname)
    if (m) {
      if (limited) return send(403, JSON.stringify({ message: 'API rate limit exceeded' }), 'application/json', { 'x-ratelimit-remaining': '0' })
      const dir = join(reposRoot, m[1], m[2])
      if (!existsSync(dir)) return send(404, JSON.stringify({ message: 'Not Found' }))
      if (m[3]) {
        try {
          return send(200, git(dir, ['rev-parse', '--verify', `${decodeURIComponent(m[3])}^{commit}`], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(), 'application/vnd.github.sha')
        } catch {
          return send(422, JSON.stringify({ message: 'No commit found for SHA' }))
        }
      }
      const path = url.searchParams.get('path') ?? ''
      const out = git(dir, ['log', '-1', '--format=%H%x00%B%x00%cI', ...(path ? ['--', path] : [])]).toString()
      if (!out.trim()) return send(200, '[]')
      const [sha, message, date] = out.split('\0')
      return send(200, JSON.stringify([{ sha, commit: { message: message.trim(), committer: { date: date.trim() } } }]))
    }
    // Owner avatars: a real image from `avatarsDir/<owner>.<png|jpg>` when a test brings one, else a lettered circle.
    m = /^\/avatars\/([A-Za-z0-9-]+)$/.exec(url.pathname)
    if (m) {
      const file = avatarsDir && existsSync(avatarsDir) ? readdirSync(avatarsDir).find((f) => f.replace(/\.[a-z]+$/, '').toLowerCase() === m[1].toLowerCase()) : undefined
      if (file) return send(200, readFileSync(join(avatarsDir, file)), file.endsWith('.png') ? 'image/png' : 'image/jpeg')
      const hue = [...m[1]].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)
      return send(200, `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="hsl(${hue} 45% 45%)"/><text x="32" y="43" font-family="Helvetica" font-size="30" text-anchor="middle" fill="#fff">${m[1][0].toUpperCase()}</text></svg>`, 'image/svg+xml')
    }
    m = /^\/codeload\/([^/]+)\/([^/]+)\/tar\.gz\/([0-9a-f]{40})$/.exec(url.pathname)
    if (m) {
      const dir = join(reposRoot, m[1], m[2])
      if (!existsSync(dir)) return send(404, 'Not Found', 'text/plain')
      try {
        return send(200, git(dir, ['archive', '--format=tar.gz', `--prefix=${m[2]}-${m[3]}/`, m[3]]), 'application/x-gzip')
      } catch {
        return send(404, 'Not Found', 'text/plain')
      }
    }
    send(404, JSON.stringify({ message: 'Not Found' }))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  return { api: `${base}/api`, raw: `${base}/raw`, codeload: `${base}/codeload`, avatars: `${base}/avatars`, log, limit: (on) => (limited = on), slow: (d) => {
      delays = { api: 0, raw: 0, tarball: 0, ...d }
      bandwidth = d.bandwidth ?? 0
    }, close: () => new Promise((r) => server.close(r)) }
}

/** Make or change a repo for startFakeGithubApi: write `files` ({ path: text }, null = delete) and commit them (at `date`, ISO, if given). Returns the new sha. */
export async function commitFiles(reposRoot, repo, files, message, date) {
  const { execFileSync } = await import('node:child_process')
  const { existsSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs')
  const { dirname, join } = await import('node:path')
  const dir = join(reposRoot, ...repo.split('/'))
  const when = date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: 'Fake', GIT_AUTHOR_EMAIL: 'fake@example.invalid', GIT_COMMITTER_NAME: 'Fake', GIT_COMMITTER_EMAIL: 'fake@example.invalid', ...when } }).toString().trim()
  mkdirSync(dir, { recursive: true })
  if (!existsSync(join(dir, '.git'))) git('init', '-q', '-b', 'main')
  for (const [p, text] of Object.entries(files)) {
    const full = join(dir, p)
    if (text === null) rmSync(full, { force: true })
    else {
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, text, typeof text === 'string' && p.endsWith('.sh') ? { mode: 0o755 } : undefined)
    }
  }
  git('add', '-A')
  git('-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', message)
  return git('rev-parse', 'HEAD')
}
