/**
 * Waking the computer for automations.
 *
 * - Mac: waking from sleep needs root. Only when the user turns on "Wake my Mac for
 *   automations" does Helm ask macOS to run `pmset repeat wakeorpoweron <days> <time>`
 *   through the system's OWN administrator prompt (osascript "with administrator
 *   privileges"); Helm never sees or stores the password. macOS keeps ONE repeating
 *   wake, so Helm picks the time that covers the most automations (one minute early).
 *   Turning it off runs `pmset repeat cancel` the same way.
 * - Windows: each task has "Wake the computer to run this task"; Windows only
 *   honours it when the power plan's "Allow wake timers" is on. Helm reads it
 *   (`powercfg`), read-only.
 */
import { clock, parseTime, specOf, type Automation, type WakeStatus, type WakeTime } from '@shared/automations'
import type { Runner } from './os'

export type WakeControl =
  | {
      kind: 'mac'
      best(automations: Automation[]): WakeTime | null
      /** null = cancel the repeating wake. */
      apply(wake: WakeTime | null): Promise<void>
    }
  | { kind: 'windows'; windowsStatus(): Promise<Extract<WakeStatus, { kind: 'windows' }>> }

/** pmset's day letters, Sunday first (like Date.getDay()). */
const PMSET_DAYS = ['U', 'M', 'T', 'W', 'R', 'F', 'S']
const ORDER = 'MTWRFSU'

const letters = (days: number[]) => [...new Set(days.map((d) => PMSET_DAYS[d]!))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).join('')

function daysLabel(l: string): string {
  if (l === 'MTWRFSU') return 'Every day'
  if (l === 'MTWRF') return 'Weekdays'
  if (l === 'SU') return 'Weekends'
  const names: Record<string, string> = { M: 'Mon', T: 'Tue', W: 'Wed', R: 'Thu', F: 'Fri', S: 'Sat', U: 'Sun' }
  return l.split('').map((c) => names[c]).join(', ')
}

/**
 * The one wake time that serves the most enabled automations with a fixed time
 * of day (ties: the earliest). Woken a minute early so the run starts on time.
 */
export function bestWake(automations: Automation[]): WakeTime | null {
  const groups = new Map<string, { days: number[]; h: number; m: number; names: string[] }>()
  for (const a of automations) {
    if (!a.enabled) continue
    let spec
    try {
      spec = specOf(a.schedule)
    } catch {
      continue
    }
    if (spec.hours.length !== 1 || spec.minutes.length !== 1 || spec.dom || spec.months) continue
    let days = spec.dow ?? [0, 1, 2, 3, 4, 5, 6]
    let h = spec.hours[0]!
    let m = spec.minutes[0]! - 1
    if (m < 0) {
      m = 59
      h -= 1
    }
    if (h < 0) {
      h = 23
      days = days.map((d) => (d + 6) % 7)
    }
    const key = `${letters(days)} ${h}:${m}`
    const g = groups.get(key) ?? { days, h, m, names: [] }
    g.names.push(a.name)
    groups.set(key, g)
  }
  let best: { days: number[]; h: number; m: number; names: string[] } | null = null
  for (const g of groups.values()) {
    if (!best || g.names.length > best.names.length || (g.names.length === best.names.length && g.h * 60 + g.m < best.h * 60 + best.m)) best = g
  }
  if (!best) return null
  const d = letters(best.days)
  return { days: d, time: clock(best.h, best.m), label: `${daysLabel(d)} at ${clock(best.h, best.m)}`, covers: best.names }
}

/** The pmset arguments (root needed). */
export function pmsetArgs(wake: WakeTime | null): string[] {
  if (!wake) return ['repeat', 'cancel']
  const t = parseTime(wake.time)!
  return ['repeat', 'wakeorpoweron', wake.days, `${String(t.h).padStart(2, '0')}:${String(t.m).padStart(2, '0')}:00`]
}

/** The AppleScript that asks macOS for the admin password and runs pmset. */
export function pmsetAppleScript(wake: WakeTime | null): string {
  const cmd = ['/usr/bin/pmset', ...pmsetArgs(wake)].join(' ')
  const why = wake ? 'Tinihero wants to wake your Mac for your automations.' : 'Tinihero wants to stop waking your Mac for automations.'
  return `do shell script "${cmd}" with administrator privileges with prompt "${why}"`
}

export function macWake(run: Runner | null): WakeControl {
  return {
    kind: 'mac',
    best: bestWake,
    async apply(wake) {
      if (!run) throw new Error('Waking the Mac is not available in this test run.')
      const r = await run('/usr/bin/osascript', ['-e', pmsetAppleScript(wake)])
      if (r.code !== 0) {
        if (/-128|cancel/i.test(r.stderr)) throw new Error('You cancelled the password prompt, so nothing changed.')
        throw new Error(`macOS did not accept it: ${r.stderr.trim().slice(0, 160) || `code ${r.code}`}`)
      }
    }
  }
}

/** powercfg's "Allow wake timers" (AC value): 0 off, 1 on, 2 important wake timers only. */
export function parseWakeTimers(powercfgOutput: string): 'on' | 'off' | 'important' | 'unknown' {
  const vals = [...powercfgOutput.matchAll(/:\s*0x([0-9a-f]{8})\s*$/gim)].map((m) => parseInt(m[1]!, 16))
  if (vals.length < 2) return 'unknown'
  const ac = vals[vals.length - 2]!
  return ac === 1 ? 'on' : ac === 0 ? 'off' : ac === 2 ? 'important' : 'unknown'
}

export function windowsWake(run: Runner): WakeControl {
  return {
    kind: 'windows',
    async windowsStatus() {
      const r = await run('powercfg.exe', ['/query', 'SCHEME_CURRENT', 'SUB_SLEEP', 'RTCWAKE']).catch(() => ({ code: 1, stdout: '', stderr: '' }))
      return { kind: 'windows', wakeTimers: r.code === 0 ? parseWakeTimers(r.stdout) : 'unknown' }
    }
  }
}
