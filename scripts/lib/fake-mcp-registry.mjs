/**
 * A stand-in for GitHub's MCP registry (api.mcp.github.com/v0.1/servers) for e2e:connectors: the
 * real response shape, paged by `limit` + `cursor`, serving 48 invented entries plus any `extra` entries a test adds (a server on the fake
 * remote MCP, say). `requests` counts calls, so a test can prove Helm asks at most once a day.
 */
import { createServer } from 'node:http'

export async function startFakeRegistry(extra = []) {
  // One duplicate of a featured server exercises the filter. The rest span two pages.
  const fixture = Array.from({ length: 48 }, (_, i) => ({
    server: {
      name: i ? `io.github.example/library-${i}` : 'io.github.upstash/context7',
      title: i ? `Library ${i}` : 'Context7',
      description: `Search the books on shelf ${i + 1}.`,
      remotes: [{ type: 'streamable-http', url: `https://library-${i}.example.com/mcp` }]
    },
    _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true, updatedAt: new Date(Date.UTC(2026, 8, i + 1)).toISOString() } }
  }))
  const all = [...extra, ...fixture]
  const reg = { url: '', requests: 0, close: () => undefined }
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    if (u.pathname !== '/v0.1/servers') return res.writeHead(404).end()
    reg.requests++
    const limit = Math.min(100, Number(u.searchParams.get('limit') ?? 30))
    const start = Number(u.searchParams.get('cursor') ?? 0)
    const page = all.slice(start, start + limit)
    const next = start + limit < all.length ? String(start + limit) : null
    res.writeHead(200, { 'content-type': 'application/json', 'x-ratelimit-limit': '10' })
    res.end(JSON.stringify({ servers: page, metadata: { count: page.length, ...(next ? { nextCursor: next } : {}), total: all.length } }))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  reg.url = `http://127.0.0.1:${server.address().port}/v0.1/servers`
  reg.close = () => server.close()
  return reg
}
