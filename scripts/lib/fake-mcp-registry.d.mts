export function startFakeRegistry(extra?: unknown[]): Promise<{ url: string; requests: number; close(): void }>
