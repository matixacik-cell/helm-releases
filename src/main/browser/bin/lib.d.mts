/** Types for lib.mjs (plain JS so the tools run without a build step). */
export declare const REF: RegExp
export interface ToolDef {
  name: string
  command: string
  description: string
  inputSchema: object
}
export declare const TOOLS: ToolDef[]
export declare const CHROME_TOOLS: ToolDef[]
export declare const HANDOFF_TOOL: { name: string; description: string; inputSchema: object }
export declare function handoffOn(env: NodeJS.ProcessEnv): boolean
export declare function needsYou(conn: Connection, what: string, fetchImpl?: typeof fetch): Promise<{ state: string; say: string }>
export declare class ToolError extends Error {}
export interface Connection {
  url: string
  token: string
  chat?: string
}
export declare function connection(env: NodeJS.ProcessEnv): Connection
export declare function callBrowser(conn: Connection, command: string, args?: object, fetchImpl?: typeof fetch): Promise<any>
export declare function toolCall(toolName: string, input: unknown): { command: string; args: Record<string, unknown> }
export declare const CLI_HELP: string
export type CliParse = { help: true } | { command: string; args: Record<string, unknown>; json: boolean; screenshotPath?: string }
export declare function parseCli(argv: string[]): CliParse

export function toolsFor(env: NodeJS.ProcessEnv): { name: string; description: string; inputSchema: unknown }[]
export declare const MAX_BATCH: number
export declare const BATCH_TOOL: { name: string; description: string; inputSchema: object }
export interface BatchStep {
  tool: string
  command: string
  args: Record<string, unknown>
}
export declare function batchSteps(input: unknown, listed: { name: string }[]): BatchStep[]
export declare function runBatch(
  conn: Connection,
  steps: BatchStep[],
  call?: (conn: Connection, command: string, args: object) => Promise<any>
): Promise<{ tool: string; command: string; ok: boolean; result?: any; error?: string }[]>
export declare function formatPageText(
  p: { title: string; url: string; text: string; from: number; to: number; total: number; next: number | null },
  cli?: boolean
): string
