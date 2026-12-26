/** Types for web-lib.mjs (plain JS so the tool runs without a build step). */
export declare const USER_AGENT: string
export declare const DEFAULT_MAX: number
export declare const WEB_HELP: string
export declare class WebError extends Error {}
export type WebCli = { help: true } | { command: 'fetch'; urls: string[]; max: number; raw: boolean } | { command: 'search'; query: string; max: number }
export declare function parseWebCli(argv: string[]): WebCli
export declare function normalizeUrl(raw: string): string
export declare function decodeEntities(text: string): string
export declare function htmlToMarkdown(html: string, baseUrl: string): { title: string; markdown: string }
export declare function capText(text: string, max: number): string
export interface FetchOpts {
  fetchImpl?: typeof fetch
  max?: number
  raw?: boolean
}
export declare function getText(url: string, o?: { fetchImpl?: typeof fetch; headers?: Record<string, string>; method?: string; body?: string }): Promise<{ status: number; ok: boolean; type: string; url: string; text: string; headers: Headers }>
export declare function githubRepo(raw: string): { owner: string; repo: string; rest: string[] } | undefined
export declare function platformsFromAssets(names: string[]): string[]
export declare function cleanReadmeHtml(md: string): string
export declare function readmeExcerpt(md: string, max?: number): string
export declare function githubRepoReport(owner: string, repo: string, o?: FetchOpts): Promise<string>
export declare function fetchPage(url: string, opts?: FetchOpts): Promise<string>
export declare function parseDuckDuckGo(html: string): { title: string; url: string; snippet: string }[]
export declare function searchWeb(query: string, o?: { fetchImpl?: typeof fetch; wait?: () => Promise<void>; limit?: number }): Promise<string>
