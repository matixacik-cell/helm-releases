import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOTS_PAIR } from '@shared/dots-pairing'
import { PAIR_CODE_MS, PHONE_DEFAULT_PORT } from '@shared/phone-link'
import { findDotsPairTarget } from '../main/dots/discover'
import { PhoneDevices } from '../main/phone/devices'
import { PairRequests } from '../main/phone/dot-pair-requests'
import { PhoneServer } from '../main/phone/server'

let dir: string
let base: string
let now: number
let devices: PhoneDevices
let pairing: PairRequests
let server: PhoneServer
let allowed: boolean
const onPaired = vi.fn()

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'helm-dot-pair-'))
  now = Date.now()
  allowed = true
  onPaired.mockClear()
  devices = new PhoneDevices(join(dir, 'devices.json'), () => now)
  pairing = new PairRequests({ dataDir: dir, devices, now: () => now, verify: async (address, local) => allowed && address === '127.0.0.1' && local === '127.0.0.1' })
  server = new PhoneServer({ devices, pairingRequests: pairing, macName: () => 'Dots runner', onMessage: () => {}, onChange: () => {}, onPaired })
  base = `http://127.0.0.1:${await server.listen('127.0.0.1', 0)}`
})

afterEach(async () => {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

const post = (path: string, body: object, headers?: Record<string, string>) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body)
})

it('accepts a device by code, then lets it approve a named request without exposing a pairing secret', async () => {
  const hello = await (await fetch(`${base}/v1/hello`)).json()
  expect(hello).toMatchObject({ helm: true, dotsPairing: true })
  const { code } = devices.newCode()
  const mac = await (await post('/v1/pair', { code, name: 'Owner’s Mac' })).json()
  expect(mac).toMatchObject({ ok: true, mac: 'Dots runner' })
  const auth = { authorization: `Bearer ${mac.token}` }

  const request = await (await post(DOTS_PAIR.request, { name: 'Test iPhone' })).json()
  const { id, proof } = request
  expect(request).toMatchObject({ name: 'Test iPhone', address: '127.0.0.1', expiresAt: now + PAIR_CODE_MS })
  expect(await (await post(DOTS_PAIR.status, { id, proof })).json()).toEqual({ state: 'pending' })
  expect(devices.list()).toHaveLength(1)
  expect((await post(DOTS_PAIR.status, { id, proof: 'a'.repeat(43) })).status).toBe(410)
  expect(pairing.status(id, proof, '127.0.0.2')).toEqual({ state: 'expired' })
  expect((await fetch(`${base}${DOTS_PAIR.pending}`)).status).toBe(401)
  expect((await post(DOTS_PAIR.approve, { id })).status).toBe(401)
  const listed = await (await fetch(`${base}${DOTS_PAIR.pending}`, { headers: auth })).json()
  expect(listed).toEqual({ requests: [{ id, name: 'Test iPhone', address: '127.0.0.1', expiresAt: now + PAIR_CODE_MS }] })
  expect((await post(DOTS_PAIR.approve, { id }, auth)).status).toBe(200)
  expect((await post(DOTS_PAIR.approve, { id }, auth)).status).toBe(404)
  expect(pairing.list()).toEqual([])
  const result = await (await post(DOTS_PAIR.status, { id, proof })).json()
  expect(result).toMatchObject({ state: 'approved', mac: 'Dots runner' })
  expect(devices.check(result.token)?.name).toBe('Test iPhone')
  expect(await (await post(DOTS_PAIR.status, { id, proof })).json()).toEqual(result)
  expect(onPaired).toHaveBeenCalledTimes(2)
  const audit = join(dir, 'pair-approvals.jsonl')
  expect(readFileSync(audit, 'utf8').trim().split('\n').map((line) => JSON.parse(line))).toEqual([
    { at: now, id, name: 'Test iPhone', address: '127.0.0.1', approver: `paired device ${mac.device}` }
  ])
  expect(statSync(audit).mode & 0o777).toBe(0o600)
  expect(readFileSync(join(dir, 'devices.json'), 'utf8')).not.toContain(result.token)
  devices.remove(result.device)
  expect((await post(DOTS_PAIR.status, { id, proof })).status).toBe(410)
})

it('rejects an unverified peer and a browser-origin request, and expires unclaimed or unapproved requests', async () => {
  allowed = false
  expect((await post(DOTS_PAIR.request, { name: 'Unknown node' }, { 'x-forwarded-for': '100.82.3.4' })).status).toBe(403)
  allowed = true
  expect((await post(DOTS_PAIR.request, { name: 'Browser tab' }, { origin: 'https://example.com' })).status).toBe(403)
  expect(pairing.list()).toEqual([])
  const a = await (await post(DOTS_PAIR.request, { name: 'Expired request' })).json()
  const b = await (await post(DOTS_PAIR.request, { name: 'Never claimed' })).json()
  expect(pairing.approve(b.id, 'VM operator')).toBe(true)
  now += PAIR_CODE_MS
  expect(pairing.approve(a.id, 'VM operator')).toBe(false)
  expect(pairing.list()).toEqual([])
  for (const { id, proof } of [a, b]) expect((await post(DOTS_PAIR.status, { id, proof })).status).toBe(410)
  expect(devices.list()).toEqual([])
})

describe('Dots computer discovery', () => {
  const first = '100.80.1.1'
  const other = '100.80.1.2'
  const known = { host: first, port: 47871 }
  const responses = (...hosts: string[]) => vi.fn<typeof fetch>(async (url) => Response.json({
    helm: true, dotsPairing: hosts.includes(new URL(String(url)).hostname)
  }))

  it('uses the known endpoint before scanning peers', async () => {
    const peers = vi.fn(async () => [other])
    expect(await findDotsPairTarget(known, responses(first), peers)).toEqual(known)
    expect(peers).not.toHaveBeenCalled()
  })

  it('finds the only runner and needs an address when more than one answers', async () => {
    const peers = async () => [first, other]
    expect(await findDotsPairTarget(undefined, responses(other), peers)).toEqual({ host: other, port: PHONE_DEFAULT_PORT })
    await expect(findDotsPairTarget(undefined, responses(first, other), peers)).rejects.toThrow('More than one')
  })
})
