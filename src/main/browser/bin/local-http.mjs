// @ts-check
/**
 * What Helm's tools use to reach Helm: the local socket (Unix socket or named pipe) when Helm gave one,
 * and the ordinary 127.0.0.1 address when it did not or the socket cannot be opened. Zero dependencies.
 */
import { request } from 'node:http'

/** The connection itself failed, so nothing was sent and the port can be tried instead. */
export const socketDown = (/** @type {any} */ err) => ['ENOENT', 'ECONNREFUSED', 'ENOTSOCK', 'EACCES', 'EPERM', 'EBUSY'].includes(err?.code)

/**
 * A fetch that goes over `socket`, or plain fetch without one.
 * @param {string | undefined} socket
 * @param {typeof fetch} [tcp]
 * @returns {typeof fetch}
 */
export function socketFetch(socket, tcp = fetch) {
  if (!socket) return tcp
  return /** @type {typeof fetch} */ (
    async (input, init = {}) => {
      try {
        return await overSocket(socket, String(input), init)
      } catch (err) {
        if (socketDown(err)) return tcp(input, init)
        throw err
      }
    }
  )
}

/**
 * @param {string} socket
 * @param {string} url
 * @param {RequestInit} init
 * @returns {Promise<any>}
 */
function overSocket(socket, url, init) {
  const u = new URL(url)
  const body = init.body === undefined || init.body === null ? '' : String(init.body)
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: socket,
        path: u.pathname + u.search,
        method: init.method ?? 'GET',
        // The server checks this, exactly as it does on the port.
        headers: { ...(/** @type {Record<string, string>} */ (init.headers) ?? {}), host: u.host, 'content-length': Buffer.byteLength(body) },
        ...(init.signal ? { signal: init.signal } : {})
      },
      (res) => {
        const chunks = /** @type {Buffer[]} */ ([])
        res.on('data', (c) => chunks.push(c))
        res.on('error', reject)
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          const status = res.statusCode ?? 0
          resolve({ ok: status >= 200 && status < 300, status, statusText: res.statusMessage ?? '', text: async () => text, json: async () => JSON.parse(text) })
        })
      }
    )
    req.on('error', reject)
    req.end(body)
  })
}

/**
 * Where a node:http request goes: the socket when there is one.
 * @param {string | undefined} socket
 * @param {URL} u
 */
export function target(socket, u) {
  return socket ? { socketPath: socket, setHost: false, hostHeader: u.host } : { host: u.hostname, port: u.port, setHost: true, hostHeader: undefined }
}
