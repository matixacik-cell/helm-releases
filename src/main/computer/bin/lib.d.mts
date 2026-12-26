export declare function toolDescription(platform: NodeJS.Platform): string
export declare const TOOL: { name: string; description: string; inputSchema: Record<string, unknown> }
export declare class ComputerToolError extends Error {}
export declare function connection(env: NodeJS.ProcessEnv): { url: string; token: string; chat: string; images?: boolean }
export declare function callComputer(
  c: { url: string; token: string; chat: string; images?: boolean },
  brain: 'claude' | 'pi',
  input: unknown
): Promise<{ text: string; title: string; isError: boolean; image?: { path: string; mime: string } }>
export declare function inputFromArgs(argv: string[]): Record<string, unknown>
