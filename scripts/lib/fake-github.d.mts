/** Types for fake-github.mjs (unit tests import it). */
export declare function startFakeGithub(o: { root: string; stateFile: string }): Promise<{ port: number; close(): Promise<void> }>
export interface FakeGithubApi {
  api: string
  raw: string
  codeload: string
  avatars: string
  log: { method: string; path: string; query: string }[]
  limit(on: boolean): void
  slow(d: { api?: number; raw?: number; tarball?: number; bandwidth?: number }): void
  close(): Promise<void>
}
export declare function startFakeGithubApi(o: { reposRoot: string; avatarsDir?: string; repoInfo?: Record<string, { stars?: number; type?: 'User' | 'Organization' }> }): Promise<FakeGithubApi>
export declare function commitFiles(reposRoot: string, repo: string, files: Record<string, string | null>, message: string, date?: string): Promise<string>
