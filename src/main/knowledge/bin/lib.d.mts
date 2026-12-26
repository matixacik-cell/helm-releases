/** Types for lib.mjs (plain JS so the tools run without a build step). */
export interface ToolDef {
  name: string
  command: string
  group: string
  description: string
  inputSchema: object
}
export declare const TOOLS: ToolDef[]
export declare function toolsFor(env: NodeJS.ProcessEnv): ToolDef[]
export declare class ToolError extends Error {}
export interface Connection {
  url: string
  token: string
  chat: string
}
export declare function connection(env: NodeJS.ProcessEnv): Connection
export declare function callKnowledge(conn: Connection, command: string, args?: object): Promise<{ text: string }>
export declare function toolCall(toolName: string, input: unknown): { command: string; args: Record<string, unknown> }
export declare const CLI_HELP: string
export type CliParse = { help: true } | { command: string; args: Record<string, unknown> }
export declare function parseCli(argv: string[]): CliParse
