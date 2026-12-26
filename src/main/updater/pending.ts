/**
 * A silent installer runs after Helm has gone, so nobody can hear it fail. Helm
 * writes this note just before starting one; the next start compares versions
 * and knows whether the install happened.
 */
import { readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { compareVersions } from './verify'

export interface PendingInstall {
  from: string
  to: string
  /** Epoch ms. */
  at: number
  /** Mac: the .app it goes into; Windows: the folder of Helm.exe. The new version must start from here. */
  installPath?: string
}

/** The installer can still be working when someone reopens Helm right away. */
const GRACE_MS = 2 * 60 * 1000

const file = (workDir: string) => join(workDir, 'pending-install.json')

export function writePending(workDir: string, p: PendingInstall): void {
  mkdirSync(workDir, { recursive: true })
  writeFileSync(file(workDir), JSON.stringify(p))
}

export function readPending(workDir: string): PendingInstall | null {
  try {
    const o = JSON.parse(readFileSync(file(workDir), 'utf8')) as Partial<PendingInstall>
    return typeof o.from === 'string' && typeof o.to === 'string' && typeof o.at === 'number' && (o.installPath === undefined || typeof o.installPath === 'string')
      ? (o as PendingInstall)
      : null
  } catch {
    return null
  }
}

export function clearPending(workDir: string): void {
  rmSync(file(workDir), { force: true })
}

export function pendingOutcome(p: PendingInstall, current: string, now: number): 'installed' | 'failed' | 'too-soon' {
  if (compareVersions(current, p.to) >= 0) return 'installed'
  return now - p.at < GRACE_MS ? 'too-soon' : 'failed'
}
