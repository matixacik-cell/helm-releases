export interface FakeRemoteMcp {
  url: string
  origin: string
  log: { method: string; path: string; auth: string | null; rpc: string | null }[]
  issued: string[]
  calls: { name: string; args: Record<string, unknown>; auth: string | null }[]
  expireAll(): void
  approve(): void
  pendingCount(): number
  close(): Promise<void>
}
export function startFakeRemoteMcp(opts?: { tools?: string[]; auth?: 'oauth' | 'key' | 'none'; key?: string; approve?: boolean; noPkce?: boolean; expiresIn?: number; port?: number }): Promise<FakeRemoteMcp>
