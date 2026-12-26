/**
 * The token history reader's thread: its own bundle (out/main/token-activity-worker.js),
 * so even a first read of gigabytes of transcripts never touches the main thread.
 * Posts only totals: the known days at once, the fresh days when done.
 */
import { parentPort, workerData } from 'node:worker_threads'
import { loadCache, recentDays, saveCache, scanTokens, type ScanStats, type TokenSources } from './scan'
import type { TokenDays } from '@shared/token-activity'

export type WorkerMessage = { type: 'cached'; days: TokenDays } | { type: 'done'; days: TokenDays; stats: ScanStats; ms: number }

const { cachePath, sources } = workerData as { cachePath: string; sources: TokenSources }
const start = Date.now()
const cache = loadCache(cachePath)
parentPort?.postMessage({ type: 'cached', days: recentDays(cache.days) } satisfies WorkerMessage)
const stats = scanTokens(cache, sources)
if (stats.changed) saveCache(cachePath, cache)
parentPort?.postMessage({ type: 'done', days: recentDays(cache.days), stats, ms: Date.now() - start } satisfies WorkerMessage)
