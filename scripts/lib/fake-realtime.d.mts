/** Types for fake-realtime.mjs (unit tests import it). */
export interface FakeRealtime {
  url: string
  port: number
  log: { topic: string; event: string; payload: Record<string, unknown>; ref?: string | null }[]
  rooms(): Record<string, Record<string, unknown>[]>
  sockets(): number
  dropAll(): void
  /** The server closes each live join of a topic (a real phx_close for the join that is current). */
  kick(topic: string): void
  offline(on: boolean): void
  close(): Promise<void>
}
export declare function startFakeRealtime(opts?: { port?: number; host?: string; key?: string | null }): Promise<FakeRealtime>
