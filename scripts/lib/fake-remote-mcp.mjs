/**
 * A remote MCP server for tests, with its own sign-in server on the same address, so Helm's sign-in runs end to end
 * with nothing real: streamable HTTP MCP (initialize, tools/list, tools/call) behind a bearer token, the 401 +
 * `WWW-Authenticate: resource_metadata` of the MCP spec, protected resource metadata (RFC 9728), authorization server
 * metadata (RFC 8414) with PKCE S256, dynamic client registration (RFC 7591), an authorize page that approves at once
 * (a 302 to the loopback; or, with `approve: false`, waits until `approve()` is called) and a token endpoint with refresh.
 *
 *   const s = await startFakeRemoteMcp({ tools: ['search', 'create_page'] })
 *   s.url            -> http://127.0.0.1:<port>/mcp
 *   s.log            -> every request: { method, path, auth, rpc }
 *   s.issued         -> tokens handed out
 *
 * `auth: 'key'` wants `Authorization: Bearer <key>` (a pasted key, no sign-in server); `auth: 'none'` is open.
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

export async function startFakeRemoteMcp(opts = {}) {
  const tools = (opts.tools ?? ['search', 'fetch']).map((name) => ({ name, description: `Fake remote tool ${name}`, inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }))
  const auth = opts.auth ?? 'oauth'
  const log = []
  const clients = new Map()
  const codes = new Map()
  const tokens = new Set(opts.key ? [opts.key] : [])
  const refresh = new Map()
  const pending = []
  const s = {
    url: '',
    origin: '',
    log,
    issued: [],
    calls: [],
    /** Expire every access token now (the next MCP call gets 401, Helm must refresh). */
    expireAll: () => tokens.clear(),
    /** With approve:false, finish the waiting sign-ins. */
    approve: () => pending.splice(0).forEach((f) => f()),
    pendingCount: () => pending.length,
    close: () => undefined
  }
  const json = (res, code, body, headers = {}) => {
    res.writeHead(code, { 'content-type': 'application/json', ...headers })
    res.end(JSON.stringify(body))
  }
  const issue = (client) => {
    const access = `fake-at-${randomBytes(8).toString('hex')}`
    const r = `fake-rt-${randomBytes(8).toString('hex')}`
    tokens.add(access)
    refresh.set(r, client)
    s.issued.push(access)
    return { access_token: access, token_type: 'Bearer', expires_in: opts.expiresIn ?? 3600, refresh_token: r, scope: 'mcp' }
  }
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      const u = new URL(req.url, s.origin)
      const entry = { method: req.method, path: u.pathname, auth: req.headers.authorization ?? null, rpc: null }
      log.push(entry)
      const form = () => Object.fromEntries(new URLSearchParams(raw))
      if (u.pathname === '/.well-known/oauth-protected-resource' || u.pathname === '/.well-known/oauth-protected-resource/mcp') {
        return json(res, 200, { resource: s.url, authorization_servers: [s.origin], scopes_supported: ['mcp'] })
      }
      if (u.pathname === '/.well-known/oauth-authorization-server') {
        return json(res, 200, {
          issuer: s.origin,
          authorization_endpoint: `${s.origin}/authorize`,
          token_endpoint: `${s.origin}/token`,
          registration_endpoint: `${s.origin}/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: opts.noPkce ? undefined : ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
          authorization_response_iss_parameter_supported: true
        })
      }
      if (u.pathname === '/register' && req.method === 'POST') {
        const body = JSON.parse(raw || '{}')
        const id = `client-${clients.size + 1}`
        clients.set(id, body)
        return json(res, 201, { client_id: id, redirect_uris: body.redirect_uris, token_endpoint_auth_method: 'none' })
      }
      if (u.pathname === '/authorize') {
        const q = Object.fromEntries(u.searchParams)
        if (!clients.has(q.client_id) || q.response_type !== 'code' || q.code_challenge_method !== 'S256' || !q.code_challenge || q.resource !== s.url) {
          res.writeHead(400, { 'content-type': 'text/plain' })
          return res.end('bad authorize request')
        }
        const code = `code-${randomBytes(6).toString('hex')}`
        codes.set(code, { client: q.client_id, challenge: q.code_challenge, redirect: q.redirect_uri })
        const back = new URL(q.redirect_uri)
        back.searchParams.set('code', code)
        back.searchParams.set('state', q.state)
        back.searchParams.set('iss', s.origin)
        if (opts.approve === false) {
          // Waits for the test: then it calls the loopback itself, like a browser finally following the redirect.
          pending.push(() => void fetch(back).catch(() => undefined))
          res.writeHead(200, { 'content-type': 'text/html' })
          return res.end('<p>Fake sign-in page. Waiting.</p>')
        }
        res.writeHead(302, { location: back.toString() })
        return res.end()
      }
      if (u.pathname === '/token' && req.method === 'POST') {
        const f = form()
        if (f.grant_type === 'authorization_code') {
          const c = codes.get(f.code)
          codes.delete(f.code)
          const challenge = createHash('sha256').update(f.code_verifier ?? '').digest('base64url')
          if (!c || c.client !== f.client_id || c.challenge !== challenge || c.redirect !== f.redirect_uri || f.resource !== s.url) return json(res, 400, { error: 'invalid_grant' })
          return json(res, 200, issue(f.client_id))
        }
        if (f.grant_type === 'refresh_token') {
          const client = refresh.get(f.refresh_token)
          if (!client) return json(res, 400, { error: 'invalid_grant' })
          refresh.delete(f.refresh_token)
          return json(res, 200, issue(client))
        }
        return json(res, 400, { error: 'unsupported_grant_type' })
      }
      if (u.pathname === '/mcp') {
        if (req.method !== 'POST') {
          res.writeHead(405)
          return res.end()
        }
        if (auth !== 'none') {
          const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
          if (!bearer || !tokens.has(bearer)) {
            const www = auth === 'oauth' ? { 'www-authenticate': `Bearer resource_metadata="${s.origin}/.well-known/oauth-protected-resource/mcp"` } : {}
            return json(res, 401, { error: 'invalid_token' }, www)
          }
        }
        let msg
        try {
          msg = JSON.parse(raw)
        } catch {
          return json(res, 400, { error: 'bad json' })
        }
        entry.rpc = msg.method ?? null
        if (msg.id === undefined) {
          res.writeHead(202)
          return res.end()
        }
        const reply = (result) => json(res, 200, { jsonrpc: '2.0', id: msg.id, result }, { 'mcp-session-id': 'fake-session' })
        if (msg.method === 'initialize') return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-remote', version: '1' } })
        if (msg.method === 'tools/list') return reply({ tools })
        if (msg.method === 'tools/call') {
          s.calls.push({ name: msg.params?.name, args: msg.params?.arguments ?? {}, auth: req.headers.authorization ?? null })
          return reply({ content: [{ type: 'text', text: `fake-remote ${msg.params?.name} answered: ${JSON.stringify(msg.params?.arguments ?? {})}` }] })
        }
        return json(res, 200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no' } })
      }
      res.writeHead(404)
      res.end()
    })
  })
  await new Promise((r) => server.listen(opts.port ?? 0, '127.0.0.1', r))
  s.origin = `http://127.0.0.1:${server.address().port}`
  s.url = `${s.origin}/mcp`
  s.close = () => new Promise((r) => (server.closeAllConnections?.(), server.close(() => r())))
  return s
}
