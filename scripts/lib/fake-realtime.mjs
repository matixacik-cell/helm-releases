/**
 * A tiny fake Supabase Realtime server for tests (no account, no network, nothing stored).
 * Speaks the subset Helm's client uses (src/main/together/realtime.ts): Phoenix JSON
 * messages (vsn 1.0.0) over a hand-rolled WebSocket at /realtime/v1/websocket:
 *
 *   phx_join            -> phx_reply ok, then presence_state (the room's current people). A second join
 *                          of a topic on one socket replaces the first: phx_close for the OLD join
 *                          follows the new join's reply, like the real server.
 *   presence track      -> presence_diff {joins: new meta, leaves: old meta} to everyone in the room
 *   presence untrack    -> presence_diff {leaves}
 *   broadcast           -> relayed to the OTHERS in the room (config broadcast.self = false)
 *   phx_leave / socket close -> the socket's presence leaves; phx_leave also gets phx_close
 *   heartbeat (topic "phoenix") -> phx_reply ok
 *
 * Controls for tests: offline(true) drops every socket and refuses new ones (an outage),
 * offline(false) lets them back; dropAll() drops sockets once (a blip); kick(topic) closes a join on the
 * server's side (a real phx_close for the join that is live); log = every message in.
 *
 * Like the real server on vsn 1.0.0, nothing it sends carries a join_ref; phx_close says which join it
 * means with ref = that join's ref.
 * A wrong ?apikey= is refused with 401 when `key` is given.
 *
 *   node scripts/lib/fake-realtime.mjs [port]     (run it by hand)
 */
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

export function startFakeRealtime({ port = 0, host = '127.0.0.1', key = null } = {}) {
  const sockets = new Set()
  /** topic -> Map<socket, { key, meta }> */
  const rooms = new Map()
  const log = []
  let down = false

  const server = createServer((_req, res) => res.writeHead(404).end())
  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (down) return socket.end('HTTP/1.1 503 Service Unavailable\r\n\r\n')
    if (url.pathname !== '/realtime/v1/websocket') return socket.end('HTTP/1.1 404 Not Found\r\n\r\n')
    if (key && url.searchParams.get('apikey') !== key) return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}${GUID}`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.setNoDelay(true)
    const conn = { socket, buf: Buffer.alloc(0), frag: [], topics: new Map() }
    sockets.add(conn)
    socket.on('data', (d) => {
      conn.buf = Buffer.concat([conn.buf, d])
      readFrames(conn)
    })
    const gone = () => {
      if (!sockets.delete(conn)) return
      for (const topic of [...conn.topics.keys()]) part(conn, topic)
    }
    socket.on('close', gone)
    socket.on('error', gone)
  })

  function readFrames(conn) {
    for (;;) {
      const b = conn.buf
      if (b.length < 2) return
      const fin = (b[0] & 0x80) !== 0
      const op = b[0] & 0x0f
      const masked = (b[1] & 0x80) !== 0
      let len = b[1] & 0x7f
      let off = 2
      if (len === 126) {
        if (b.length < 4) return
        len = b.readUInt16BE(2)
        off = 4
      } else if (len === 127) {
        if (b.length < 10) return
        len = Number(b.readBigUInt64BE(2))
        off = 10
      }
      const maskAt = off
      if (masked) off += 4
      if (b.length < off + len) return
      const data = Buffer.from(b.subarray(off, off + len))
      if (masked) for (let i = 0; i < data.length; i++) data[i] ^= b[maskAt + (i % 4)]
      conn.buf = b.subarray(off + len)
      if (op === 0x8) {
        try {
          conn.socket.end(frame(Buffer.from([0x03, 0xe8]), 0x8))
        } catch {
          // gone
        }
        conn.socket.destroy()
        return
      }
      if (op === 0x9) {
        send(conn.socket, data, 0xa)
        continue
      }
      if (op === 0x1 || op === 0x0) {
        conn.frag.push(data)
        if (!fin) continue
        const text = Buffer.concat(conn.frag).toString('utf8')
        conn.frag = []
        let msg
        try {
          msg = JSON.parse(text)
        } catch {
          continue
        }
        log.push(msg)
        handle(conn, msg)
      }
    }
  }

  function frame(payload, op = 0x1) {
    const len = payload.length
    const head = len < 126 ? Buffer.from([0x80 | op, len]) : len < 65536 ? Buffer.alloc(4) : Buffer.alloc(10)
    if (len >= 126 && len < 65536) {
      head[0] = 0x80 | op
      head[1] = 126
      head.writeUInt16BE(len, 2)
    } else if (len >= 65536) {
      head[0] = 0x80 | op
      head[1] = 127
      head.writeBigUInt64BE(BigInt(len), 2)
    }
    return Buffer.concat([head, payload])
  }
  function send(socket, payload, op = 0x1) {
    try {
      socket.write(frame(Buffer.isBuffer(payload) ? payload : Buffer.from(payload), op))
    } catch {
      // gone
    }
  }
  const out = (conn, msg) => send(conn.socket, JSON.stringify(msg))
  const reply = (conn, msg, response = {}) => out(conn, { topic: msg.topic, event: 'phx_reply', payload: { status: 'ok', response }, ref: msg.ref ?? null })
  /** phx_close for one join of a topic: ref = that join's ref, the only way the real server names it. */
  const closed = (conn, topic, joinRef) => out(conn, { topic, event: 'phx_close', payload: {}, ref: joinRef ?? null })
  const room = (topic) => {
    if (!rooms.has(topic)) rooms.set(topic, new Map())
    return rooms.get(topic)
  }
  const stateOf = (topic) => {
    const s = {}
    for (const { key: k, meta } of room(topic).values()) if (meta) (s[k] ??= { metas: [] }).metas.push(meta)
    return s
  }
  const toRoom = (topic, msg, except = null) => {
    for (const c of room(topic).keys()) if (c !== except) out(c, msg)
  }
  const diff = (topic, k, joins, leaves) =>
    toRoom(topic, { topic, event: 'presence_diff', payload: { joins: joins ? { [k]: { metas: [joins] } } : {}, leaves: leaves ? { [k]: { metas: [leaves] } } : {} }, ref: null })

  function part(conn, topic) {
    const r = room(topic)
    const sub = r.get(conn)
    conn.topics.delete(topic)
    r.delete(conn)
    if (sub?.meta) diff(topic, sub.key, null, sub.meta)
    if (r.size === 0) rooms.delete(topic)
  }

  function handle(conn, msg) {
    const { topic, event, payload = {} } = msg
    if (topic === 'phoenix') {
      if (event === 'heartbeat') reply(conn, msg)
      return
    }
    if (event === 'phx_join') {
      const replaced = conn.topics.get(topic)
      if (replaced !== undefined) part(conn, topic)
      const k = payload?.config?.presence?.key || `anon-${randomBytes(4).toString('hex')}`
      conn.topics.set(topic, msg.join_ref ?? msg.ref)
      room(topic).set(conn, { key: k, meta: null })
      reply(conn, msg, { postgres_changes: [] })
      if (replaced !== undefined) closed(conn, topic, replaced)
      out(conn, { topic, event: 'presence_state', payload: stateOf(topic), ref: null })
      return
    }
    const sub = room(topic).get(conn)
    if (!sub) {
      out(conn, { topic, event: 'phx_reply', payload: { status: 'error', response: { reason: 'unmatched topic' } }, ref: msg.ref ?? null })
      return
    }
    if (event === 'phx_leave') {
      const joinRef = conn.topics.get(topic)
      part(conn, topic)
      reply(conn, msg)
      closed(conn, topic, joinRef)
      return
    }
    if (event === 'presence' && payload.event === 'track') {
      const old = sub.meta
      sub.meta = { ...(payload.payload ?? {}), phx_ref: randomBytes(6).toString('base64url') }
      reply(conn, msg)
      diff(topic, sub.key, sub.meta, old)
      return
    }
    if (event === 'presence' && payload.event === 'untrack') {
      const old = sub.meta
      sub.meta = null
      reply(conn, msg)
      if (old) diff(topic, sub.key, null, old)
      return
    }
    if (event === 'broadcast') {
      toRoom(topic, { topic, event: 'broadcast', payload, ref: null }, conn)
      reply(conn, msg)
      return
    }
    reply(conn, msg)
  }

  const dropAll = () => {
    for (const c of [...sockets]) c.socket.destroy()
  }

  /** The server closes each live join of a topic (a real phx_close for the join that is current). */
  const kick = (topic) => {
    for (const c of [...room(topic).keys()]) {
      const joinRef = c.topics.get(topic)
      part(c, topic)
      closed(c, topic, joinRef)
    }
  }

  return new Promise((resolve) =>
    server.listen(port, host, () => {
      const a = server.address()
      resolve({
        url: `http://${host}:${a.port}`,
        port: a.port,
        log,
        /** People per room right now: { topic: [meta...] }. */
        rooms: () => Object.fromEntries([...rooms.keys()].map((t) => [t, Object.values(stateOf(t)).flatMap((e) => e.metas)])),
        sockets: () => sockets.size,
        dropAll,
        kick,
        offline: (on) => {
          down = !!on
          if (down) dropAll()
        },
        close: () =>
          new Promise((r) => {
            dropAll()
            server.close(() => r())
          })
      })
    })
  )
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await startFakeRealtime({ port: Number(process.argv[2] ?? 0) })
  console.log(`fake realtime at ${s.url}`)
}
