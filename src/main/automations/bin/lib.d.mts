/** Types for lib.mjs (plain JS so the tool runs without a build step). */
export interface ToolDef {
  name: string
  description: string
  inputSchema: object
}
export declare const TOOL_NAME: 'propose_automation'
export declare const INSTRUCTIONS_TOOL: 'propose_instructions'
export declare const SETUP_TOOL: 'propose_setup'
export declare const TOOLS: ToolDef[]
export declare const SETUP_TOOL_DEF: ToolDef
export declare function toolsFor(env?: Record<string, string | undefined>): ToolDef[]
export declare function proposeSetup(input: unknown): string
export declare class ToolError extends Error {}
export declare function propose(input: unknown, now?: number): string
export declare function proposeInstructions(input: unknown): string
export declare const CLI_HELP: string
export declare function parseCli(argv: string[], stdinText?: string): { help: true } | { input: unknown; tool: 'propose_automation' | 'propose_instructions' | 'propose_setup' }
