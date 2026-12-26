/**
 * Work together's public client config: the ONE thing from a build environment that ships in
 * the app (Supabase project URL + publishable key; both are made to live in client apps).
 * config/electron.vite.config.ts writes it to out/main/public-client-config.json; release-check.mjs
 * allows those two values in that file only. Nothing else is ever read here: above all, no
 * DEEPSEEK_GATE_* and no .env file.
 */
export const PUBLIC_CONFIG_NAME = 'public-client-config.json'
/** The file's path in a release listing (inside app.asar, on any platform). */
export const PUBLIC_CONFIG_PATH = /(^|\/)app\.asar!\/out\/main\/public-client-config\.json$/

/** A publishable key (`sb_publishable_...`) or a legacy JWT whose role is `anon`. Never a secret / service_role key. */
export function isPublishableKey(key) {
  if (/^sb_publishable_[\w-]+$/.test(key)) return true
  const parts = key.split('.')
  if (parts.length !== 3) return false
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role === 'anon'
  } catch {
    return false
  }
}

/** Checks the pair and returns the file's whole content. Empty pair = this build has no channel. Errors never hold a value. */
export function publicClientConfig(env) {
  const url = (env.HELM_TOGETHER_URL ?? '').trim()
  const key = (env.HELM_TOGETHER_KEY ?? '').trim()
  if (!url && !key) return { url: '', key: '' }
  if (!url || !key) throw new Error('public config: HELM_TOGETHER_URL and HELM_TOGETHER_KEY must be set together.')
  if (!/^https:\/\/[^\s/]+\/?$/i.test(url)) throw new Error('public config: HELM_TOGETHER_URL must be an https project URL.')
  if (!isPublishableKey(key)) throw new Error('public config: HELM_TOGETHER_KEY is not a publishable key. Never bake a secret or service_role key.')
  return { url, key }
}
