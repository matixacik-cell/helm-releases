import { execFile } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { PAIR_CODE_MS, type PairAnswer } from '@shared/phone-link'
import type { DotsPairRequest } from '@shared/dots-pairing'
import type { PhoneDevices } from './devices'
import { isTailscaleV4, tailscaleAddress } from './tailscale'

const execute = promisify(execFile)
const hash = (value: string): Buffer => createHash('sha256').update(value).digest()
const nameOf = (value: string): string => value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 60) || 'Unknown device'
const MAX_REQUESTS = 32
const MAX_FROM_ADDRESS = 3

type ApprovedDevice = Extract<PairAnswer, { ok: true }>

interface Request {
  view: DotsPairRequest
  proof: Buffer
  approved: boolean
  answer?: ApprovedDevice
}

/** Use the actual peer from the inbound socket, never forwarded headers. */
export async function tailnetPeer(address: string, local: string): Promise<boolean> {
  if (!isTailscaleV4(address) || local !== tailscaleAddress() || local === address) return false
  try {
    const { stdout } = await execute('tailscale', ['whois', '--json', address], { timeout: 2500, maxBuffer: 128 * 1024 })
    const answer = JSON.parse(stdout) as { Node?: { Addresses?: string[] } }
    return answer.Node?.Addresses?.some((ip) => ip.split('/')[0] === address) === true
  } catch {
    return false
  }
}

export class PairRequests {
  private readonly requests = new Map<string, Request>()
  private readonly checking = new Set<string>()

  constructor(private readonly o: {
    dataDir: string
    devices: PhoneDevices
    verify(address: string, local: string): Promise<boolean>
    now?: () => number
  }) {}

  private get now(): number { return this.o.now?.() ?? Date.now() }

  private purge(): void {
    for (const [id, r] of this.requests) if (r.view.expiresAt <= this.now) this.requests.delete(id)
  }

  async request(address: string, local: string, name: string): Promise<{ view: DotsPairRequest; proof: string } | { why: string }> {
    this.purge()
    if (this.requests.size + this.checking.size >= MAX_REQUESTS || this.checking.has(address) ||
        [...this.requests.values()].filter((r) => r.view.address === address).length >= MAX_FROM_ADDRESS) {
      return { why: 'Too many pairing requests. Wait for one to expire.' }
    }
    this.checking.add(address)
    try {
      if (!(await this.o.verify(address, local))) return { why: 'Connect this device to the same Tailscale network first.' }
      const id = randomBytes(5).toString('hex')
      const proof = randomBytes(32).toString('base64url')
      const view = { id, name: nameOf(name), address, expiresAt: this.now + PAIR_CODE_MS }
      this.requests.set(id, { view, proof: hash(proof), approved: false })
      return { view, proof }
    } finally {
      this.checking.delete(address)
    }
  }

  list(): DotsPairRequest[] {
    this.purge()
    return [...this.requests.values()].filter((r) => !r.approved).map((r) => r.view)
  }

  approve(id: string, approver: string): boolean {
    this.purge()
    const r = this.requests.get(id)
    if (!r || r.approved) return false
    const { name, address } = r.view
    appendFileSync(join(this.o.dataDir, 'pair-approvals.jsonl'), JSON.stringify({ at: this.now, id, name, address, approver }) + '\n', { mode: 0o600 })
    r.approved = true
    return true
  }

  status(id: string, proof: string, address: string): { state: 'expired' | 'pending' } | { state: 'approved'; answer: ApprovedDevice; first: boolean; name: string } {
    this.purge()
    const r = this.requests.get(id)
    if (!r || r.view.address !== address || !timingSafeEqual(hash(proof), r.proof)) return { state: 'expired' }
    if (!r.approved) return { state: 'pending' }
    const first = !r.answer
    r.answer ??= this.o.devices.add(r.view.name)
    if (!this.o.devices.check(r.answer.token)) return { state: 'expired' }
    return { state: 'approved', answer: r.answer, first, name: r.view.name }
  }
}
