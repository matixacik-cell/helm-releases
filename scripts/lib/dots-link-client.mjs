/**
 * A small client for the dot runner's link (src/runner/link.ts), for tests: pair with a code,
 * open the WebSocket, say hello, and wait for messages. Speaks both the phone's messages and the
 * desktop's (src/shared/dots-link.ts). Plain Node (global WebSocket, fetch).
 */

export async function pair(base, code, name = 'Test client') {
  const r = await fetch(`${base}/v1/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name }) })
  const j = await r.json()
  if (!j.ok) throw new Error(`pairing failed: ${j.why}`)
  return j
}

export class LinkClient {
  constructor(base, token, name = 'Test client') {
    this.base = base
    this.token = token
    this.name = name
    this.messages = []
    this.waiters = []
    this.n = 0
  }

  open() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${this.base.replace(/^http/, 'ws')}/v1/link`)
      this.ws = ws
      ws.onopen = () => ws.send(JSON.stringify({ k: 'hello', token: this.token, v: 1, name: this.name }))
      ws.onerror = (e) => reject(new Error(`socket error: ${e.message ?? e}`))
      ws.onclose = (e) => {
        this.closed = e.code
        for (const w of this.waiters) w.fail(new Error(`closed ${e.code}`))
        this.waiters = []
      }
      ws.onmessage = (e) => {
        const msg = JSON.parse(String(e.data))
        this.messages.push(msg)
        if (msg.k === 'hello') resolve(msg)
        for (const w of [...this.waiters]) {
          if (w.match(msg)) {
            this.waiters.splice(this.waiters.indexOf(w), 1)
            w.done(msg)
          }
        }
      }
    })
  }

  send(msg) {
    this.ws.send(JSON.stringify(msg))
  }

  /** The next message (or one already here, from `since`) that matches. */
  wait(match, ms = 15_000, since = 0) {
    const seen = this.messages.slice(since).find(match)
    if (seen) return Promise.resolve(seen)
    return new Promise((done, fail) => {
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.done !== ok)
        fail(new Error(`timed out waiting (${ms} ms)`))
      }, ms)
      const ok = (m) => {
        clearTimeout(t)
        done(m)
      }
      this.waiters.push({ match, done: ok, fail: (e) => (clearTimeout(t), fail(e)) })
    })
  }

  /** A desktop call (dots-call) and its result. */
  async call(method, ...args) {
    const id = `c${++this.n}`
    const since = this.messages.length
    this.send({ k: 'dots-call', id, method, args })
    const r = await this.wait((m) => m.k === 'dots-result' && m.id === id, 15_000, since)
    if (!r.ok) throw new Error(r.why)
    return r.result
  }

  /** A phone action answered with ack. */
  async act(msg) {
    const id = `a${++this.n}`
    const since = this.messages.length
    this.send({ ...msg, id })
    return this.wait((m) => m.k === 'ack' && m.id === id, 15_000, since)
  }

  close() {
    this.ws?.close()
  }
}

/** Keep a desktop's mirror of the dots' chats (dot-chat messages), like Helm's main does. */
export function mirrorOf(client) {
  const chats = new Map()
  let at = 0
  return {
    update() {
      for (; at < client.messages.length; at++) {
        const m = client.messages[at]
        if (m.k === 'dot-chat') {
          const prev = chats.get(m.chat)
          let items = m.items ?? prev?.items ?? []
          if (m.ops) {
            items = [...(prev?.items ?? [])]
            for (const op of m.ops) items.splice(op.at, op.del, ...op.items)
          }
          chats.set(m.chat, { head: m.head, items, rev: m.rev })
        } else if (m.k === 'dot-chat-gone') chats.delete(m.chat)
      }
      return chats
    }
  }
}
