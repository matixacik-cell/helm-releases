/**
 * Where Work together's live channel comes from: the environment first (the userData .env is
 * loaded into it by env-file.ts, and tests set it directly), then the public config baked at
 * package time (out/main/public-client-config.json, config/electron.vite.config.ts), else not set up.
 * A pair is used whole: a URL from one place never meets a key from another.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RealtimeConfig } from './realtime'

const valid = (url: string | undefined, key: string | undefined): RealtimeConfig | null => {
  const u = url?.trim() ?? ''
  const k = key?.trim() ?? ''
  return /^https?:\/\/\S+$/i.test(u) && k ? { url: u, key: k } : null
}

export function resolveTogetherConfig(env: Record<string, string | undefined>, baked: RealtimeConfig | null): RealtimeConfig | null {
  return valid(env.HELM_TOGETHER_URL, env.HELM_TOGETHER_KEY) ?? baked
}

/** The file next to the main bundle (missing or empty = this build has no channel). */
export function readBakedTogetherConfig(dir: string): RealtimeConfig | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, 'public-client-config.json'), 'utf8')) as { url?: string; key?: string }
    return valid(raw.url, raw.key)
  } catch {
    return null
  }
}
