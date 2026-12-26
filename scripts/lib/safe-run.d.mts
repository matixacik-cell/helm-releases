export function realHome(): string
export function forbiddenRoots(home?: string, own?: string): string[]
export function freshHome(): string
export function sanitizeEnv(env: Record<string, string | undefined>, home?: string): { env: Record<string, string>; removed: string[] }
export function refusal(o: { env: Record<string, string | undefined>; cwd?: string; realModel?: boolean; cage?: object; home?: string }): string | null
export function assertSafeRun(o: { env: Record<string, string | undefined>; cwd?: string; realModel?: boolean; cage?: object; home?: string }): void
export function guardRun(env: Record<string, string | undefined>, o: { scratch: string; cwd?: string; realModel?: boolean }): void
