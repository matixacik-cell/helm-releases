// "Can see images" on the user's own server, on the bundled Pi against the fake server: what really reaches the server,
// and what the person is told.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
// @ts-expect-error plain JS test server
import { startFakeOpenAI } from '../../../../scripts/lib/fake-openai.mjs'
import { createPiEngine } from './index'

const NAME = 'fake-vision'
const MODEL = 'helm-custom/' + NAME
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const cleanup: (() => void)[] = []
afterEach(() => { for (const f of cleanup.splice(0).reverse()) f() })

/** One message with a pasted picture per entry of `switches`, in ONE chat, the switch set before each. */
async function chat(switches: boolean[], key?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-pic-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const picture = join(dir, 'image.png')
  writeFileSync(picture, Buffer.from(PICTURE, 'base64'))
  const server = await startFakeOpenAI({ model: NAME })
  cleanup.push(() => server.close())
  let images = switches[0]!
  const engine = createPiEngine({
    agentDir: join(dir, 'pi'), env: { HOME: dir, PATH: '' },
    providers: {
      key: (p) => (p === 'custom' ? key : undefined),
      custom: () => ({ baseUrl: server.url, model: NAME, ...(images ? { images: true } : {}) }),
      launcher: () => ({ launcher: { kind: 'node', path: join(process.cwd(), 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js') }, nodePath: process.execPath })
    }
  })
  const events: EngineEvent[] = []
  const c = await engine.startChat({ chatId: 'ZZ-TEST', model: MODEL, ...(key ? { keyModel: MODEL } : {}), projectDir: dir, access: 'full' }, (e) => events.push(e))
  try {
    for (const on of switches) {
      images = on
      await c.send({ text: 'see picture', attachments: [picture] })
    }
  } finally { await c.dispose() }
  const posts = (server.log as { method: string; body?: string }[]).filter((r) => r.method === 'POST').map((r) => r.body!)
  return {
    sent: posts.map((b) => b.split(PICTURE).length - 1),
    answers: events.flatMap((e) => (e.type === 'message-done' ? [e.text] : [])),
    notes: events.flatMap((e) => (e.type === 'computer-note' ? [e.message] : []))
  }
}

describe.each([['without a key', undefined], ['with a key', 'ZZ-TEST-own-server-key']])('your own server %s', (_name, key) => {
  it('switch on: the picture is sent, and nothing is said about it', async () => {
    expect(await chat([true], key)).toEqual({ sent: [1], answers: ['PICTURE: yes'], notes: [] })
  }, 60_000)

  it('switch off: the picture is not sent, and the person is told', async () => {
    const r = await chat([false], key)
    expect([r.sent, r.answers]).toEqual([[0], ['PICTURE: no']])
    expect(r.notes).toEqual(['Your picture was not sent, because "Can see images" is off for your server. If its model can see pictures, turn that on in Settings > Subscriptions and send your message again.'])
  }, 60_000)

  it('switched on in an open chat: the next message carries its picture, and the earlier one too', async () => {
    const r = await chat([false, true], key)
    expect([r.sent, r.answers]).toEqual([[0, 2], ['PICTURE: no', 'PICTURE: yes']])
    expect(r.notes).toHaveLength(1)
  }, 60_000)

  it('switched off in an open chat: no picture is sent any more', async () => {
    const r = await chat([true, false], key)
    expect([r.sent, r.answers]).toEqual([[1, 0], ['PICTURE: yes', 'PICTURE: no']])
    expect(r.notes).toHaveLength(1)
  }, 60_000)
})
