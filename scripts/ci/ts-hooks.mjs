/**
 * Lets plain Node (24, --experimental-transform-types) load Helm's own sources: @shared/... and imports without an ending.
 * No npm packages: the one the computer service pulls in (tldts, for saved logins, which Windows does not have) is
 * replaced by one that throws as soon as anything uses it.
 */
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

const shared = new URL('../../src/shared/', import.meta.url)
const noLogins = 'data:text/javascript,const no=()=>{throw new Error("tldts is not here: saved logins are not part of this check")};export const getDomain=no,getHostname=no,getPublicSuffix=no,parse=no'
registerHooks({
  resolve(name, context, next) {
    if (name === 'tldts') return { url: noLogins, shortCircuit: true }
    const at = name.startsWith('@shared/') ? new URL(name.slice(8), shared) : /^\.\.?\//.test(name) && context.parentURL?.startsWith('file:') ? new URL(name, context.parentURL) : null
    if (at && !/\.(?:m?[jt]s|json)$/.test(at.pathname)) {
      for (const end of ['.ts', '/index.ts']) if (existsSync(fileURLToPath(at.href + end))) return { url: at.href + end, shortCircuit: true }
    }
    return next(name, context)
  }
})
