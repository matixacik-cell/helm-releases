/**
 * Reading public GitHub repos with no key. The anonymous API allows 60 calls an hour per address, so
 * the market spends one call per repo per day (its newest commit) and one per installed skill per day
 * (the newest commit that touched its folder). Files come from codeload tarballs, which are not counted.
 *
 * Listing never downloads a repo: one tree listing per repo, then each SKILL.md from raw.githubusercontent.com
 * (not counted against the API limit). Install downloads only that skill's files, the same way.
 *
 * Test knobs: HELM_GITHUB_API, HELM_GITHUB_RAW, HELM_GITHUB_CODELOAD, HELM_GITHUB_AVATARS point at a fake server
 * (never github.com).
 */
type Env = Record<string, string | undefined>

export interface GithubEndpoints {
  api: string
  codeload: string
  /** Owner avatars (publisher logos): `<avatars>/<owner>?s=64`, the image the repo's owner.avatar_url points at. */
  avatars?: string
  /** Single files at a commit: `<raw>/<owner>/<repo>/<sha>/<path>`. */
  raw?: string
  /** Only the release-time snapshot script sets this (a higher limit); the app never sends a token. */
  token?: string
}

export function githubEndpoints(env: Env = process.env): GithubEndpoints {
  return {
    api: (env.HELM_GITHUB_API?.trim() || 'https://api.github.com').replace(/\/+$/, ''),
    codeload: (env.HELM_GITHUB_CODELOAD?.trim() || 'https://codeload.github.com').replace(/\/+$/, ''),
    avatars: (env.HELM_GITHUB_AVATARS?.trim() || 'https://avatars.githubusercontent.com').replace(/\/+$/, ''),
    raw: (env.HELM_GITHUB_RAW?.trim() || 'https://raw.githubusercontent.com').replace(/\/+$/, '')
  }
}

export interface FolderCommit {
  sha: string
  message: string
  date?: string
}

export class GithubError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message)
  }
}

const TIMEOUT_MS = 30_000
const HEADERS = { 'User-Agent': 'Tinihero-skill-market', 'X-GitHub-Api-Version': '2022-11-28' }

let token: string | undefined
async function get(url: string, accept: string): Promise<Response> {
  let res: Response
  try {
    res = await fetch(url, { headers: { ...HEADERS, Accept: accept, ...(token && url.includes('/repos/') ? { Authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'follow' })
  } catch {
    throw new GithubError('Tinihero could not reach GitHub. Check the internet connection and try again.', 0)
  }
  if (res.ok) return res
  if ((res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0') {
    throw new GithubError('GitHub asks Tinihero to slow down for a while. Tinihero shows what it read last time.', res.status)
  }
  if (res.status === 404) throw new GithubError('GitHub says that repo or folder is not there any more.', 404)
  throw new GithubError(`GitHub answered ${res.status}. Try again in a few minutes.`, res.status)
}

const isSha = (s: string) => /^[0-9a-f]{40}$/.test(s)

/** The newest commit of the repo's default branch. */
export async function headCommit(e: GithubEndpoints, repo: string): Promise<string> {
  const res = await get(`${e.api}/repos/${repo}/commits/HEAD`, 'application/vnd.github.sha')
  const sha = (await res.text()).trim()
  if (!isSha(sha)) throw new GithubError('GitHub sent something Tinihero did not expect.', 200)
  return sha
}

/** The newest commit that touched `folder` on the default branch. */
export async function folderCommit(e: GithubEndpoints, repo: string, folder: string): Promise<FolderCommit> {
  const res = await get(`${e.api}/repos/${repo}/commits?${folder ? `path=${encodeURIComponent(folder)}&` : ''}per_page=1`, 'application/vnd.github+json')
  const list = (await res.json()) as { sha?: string; commit?: { message?: string; committer?: { date?: string } } }[]
  const top = Array.isArray(list) ? list[0] : undefined
  if (!top?.sha || !isSha(top.sha)) throw new GithubError('GitHub says that folder is not there any more.', 404)
  return { sha: top.sha, message: (top.commit?.message ?? '').split('\n')[0]!.trim(), ...(top.commit?.committer?.date ? { date: top.commit.committer.date } : {}) }
}

/** A GitHub owner's avatar as a data: URL (no API call: the avatars host is not rate-limited). Null when missing. */
export async function ownerAvatar(e: GithubEndpoints, owner: string): Promise<string | null> {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) || !e.avatars) return null
  let res: Response
  try {
    res = await fetch(`${e.avatars}/${owner}?s=64`, { headers: HEADERS, signal: AbortSignal.timeout(10_000), redirect: 'follow' })
  } catch {
    return null
  }
  const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim()
  if (!res.ok || !/^image\/(png|jpeg|gif|webp|svg\+xml)$/.test(type)) return null
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length === 0 || buf.length > 200_000) return null
  return `data:${type};base64,${buf.toString('base64')}`
}

export interface RepoInfo {
  stars: number
  /** "Organization" -> company, "User" -> person. */
  ownerKind: 'company' | 'person'
}

/** Stars and who owns it (one API call; cached with the catalog for a day). */
export async function repoInfo(e: GithubEndpoints, repo: string): Promise<RepoInfo> {
  const res = await get(`${e.api}/repos/${repo}`, 'application/vnd.github+json')
  const j = (await res.json()) as { stargazers_count?: number; owner?: { type?: string } }
  return { stars: typeof j.stargazers_count === 'number' ? j.stargazers_count : 0, ownerKind: j.owner?.type === 'Organization' ? 'company' : 'person' }
}

/** The commit a branch, tag or sha points at. */
export async function refCommit(e: GithubEndpoints, repo: string, ref: string): Promise<string> {
  const res = await get(`${e.api}/repos/${repo}/commits/${encodeURIComponent(ref)}`, 'application/vnd.github.sha')
  const sha = (await res.text()).trim()
  if (!isSha(sha)) throw new GithubError('GitHub sent something Tinihero did not expect.', 200)
  return sha
}

/** Use a token for API calls (the snapshot script only). */
export function useToken(t: string | undefined): void {
  token = t?.trim() || undefined
}

export interface TreeEntry {
  /** Repo path, "/"-separated. */
  path: string
  type: 'blob' | 'tree'
  /** Git object id: a file's blob sha, a folder's tree sha (changes when anything inside does). */
  sha: string
  /** Executable file. */
  exec: boolean
  size: number
}

/** Every file and folder at a commit, in one API call (no file contents). */
export async function repoTree(e: GithubEndpoints, repo: string, sha: string): Promise<{ root: string; entries: TreeEntry[] }> {
  const res = await get(`${e.api}/repos/${repo}/git/trees/${sha}?recursive=1`, 'application/vnd.github+json')
  const j = (await res.json()) as { sha?: string; truncated?: boolean; tree?: { path?: string; type?: string; sha?: string; mode?: string; size?: number }[] }
  if (!Array.isArray(j.tree)) throw new GithubError('GitHub sent something Tinihero did not expect.', 200)
  const entries: TreeEntry[] = []
  for (const t of j.tree) {
    if (typeof t.path !== 'string' || typeof t.sha !== 'string' || (t.type !== 'blob' && t.type !== 'tree')) continue
    if (t.mode === '120000' || t.mode === '160000') continue // links and submodules: never followed
    entries.push({ path: t.path, type: t.type, sha: t.sha, exec: t.mode === '100755', size: typeof t.size === 'number' ? t.size : 0 })
  }
  return { root: j.sha ?? sha, entries }
}

const MAX_FILE = 25 * 1024 * 1024

/** One file at a commit (raw.githubusercontent.com: no API call). */
export async function rawFile(e: GithubEndpoints, repo: string, sha: string, path: string): Promise<Buffer> {
  const res = await get(`${e.raw}/${repo}/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`, 'application/octet-stream')
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_FILE) throw new GithubError('A file in that skill is too big.', 200)
  return buf
}

/** Run `work` over `items`, at most `n` at a time, keeping their order. */
export async function pool<T, R>(items: readonly T[], n: number, work: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await work(items[i]!)
      }
    })
  )
  return out
}
