/**
 * Health check for the offline dot: GET <gate>/models with the bearer token,
 * 2 s timeout. 200 = online. Anything else = offline with a short plain reason.
 * The token is only ever sent in the Authorization header, never returned.
 */
import type { EngineHealth } from '@shared/engine'
import { MSG_BAD_KEY, MSG_NO_KEY, MSG_UNREACHABLE } from './errors'

export const HEALTH_TIMEOUT_MS = 2000

export interface GateHealthInput {
  gateUrl: string
  token: string | undefined
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

function errorCode(err: unknown): string | undefined {
  let e: unknown = err
  for (let i = 0; i < 4 && e && typeof e === 'object'; i++) {
    const code = (e as { code?: unknown }).code
    if (typeof code === 'string') return code
    e = (e as { cause?: unknown }).cause
  }
  return undefined
}

export async function checkGateHealth(input: GateHealthInput): Promise<EngineHealth> {
  const checkedAt = Date.now()
  const token = input.token?.trim()
  if (!token) return { ok: false, detail: MSG_NO_KEY, checkedAt }

  const doFetch = input.fetchImpl ?? fetch
  const url = `${input.gateUrl.replace(/\/+$/, '')}/models`
  try {
    const res = await doFetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(input.timeoutMs ?? HEALTH_TIMEOUT_MS)
    })
    // Drain the body so the socket is released; we do not need its content.
    await res.arrayBuffer().catch(() => undefined)
    if (res.status === 200) return { ok: true, checkedAt }
    if (res.status === 401 || res.status === 403) return { ok: false, detail: MSG_BAD_KEY, checkedAt }
    return { ok: false, detail: `DeepSeek's gate answered with an error (${res.status}).`, checkedAt }
  } catch (err) {
    const name = (err as { name?: unknown } | undefined)?.name
    const code = errorCode(err)
    if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, detail: MSG_UNREACHABLE, checkedAt }
    if (code === 'ECONNREFUSED') {
      return { ok: false, detail: "DeepSeek's gate isn't answering (connection refused).", checkedAt }
    }
    return { ok: false, detail: MSG_UNREACHABLE, checkedAt }
  }
}
