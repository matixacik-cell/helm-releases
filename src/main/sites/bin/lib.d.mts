/** Types for lib.mjs (plain JS so the tools run without a build step). */
export interface ToolDef {
  name: string
  command: string
  description: string
  inputSchema: object
}
export declare const TOOLS: ToolDef[]
export declare class ToolError extends Error {}
export declare function connection(env: NodeJS.ProcessEnv): { url: string; token: string }
export declare function callSites(conn: { url: string; token: string }, command: string, args: object, cwd: string, fetchImpl?: typeof fetch): Promise<any>
export declare function toolCall(name: string, input: unknown): { command: string; args: Record<string, unknown> }
export declare const CLI_HELP: string
export declare function parseCli(argv: string[]): { help: true } | { command: string; args: Record<string, unknown> }
