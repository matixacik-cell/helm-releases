/**
 * Task monitor > Activity > Background: the commands a chat's brain is running
 * right now (a dev server it started, a long test run), found as descendants of
 * the brain's own child process. Stop ends that command and everything it
 * started. Only processes under that chat's brain can be listed or stopped.
 *
 * Through the native helper when it is there (native-procs.ts). Otherwise,
 * Mac: `ps -A -o pid=,ppid=,etime=,command=`. Windows: one PowerShell CIM query.
 */
import { execFile } from 'node:child_process'
import type { MonitorProcess } from '@shared/ipc'
import { helmToolsPath } from '../native-tools'
import { IS_WIN } from '../platform'
import { NativeProcs } from './native-procs'

const native = new NativeProcs(helmToolsPath)
export const stopNativeProcs = (): void => native.stop()

export interface ProcRow {
  pid: number
  ppid: number
  command: string
  /** Epoch ms, when known. */
  startedAt?: number
}

/** `ps` elapsed time "[[dd-]hh:]mm:ss" -> seconds. */
export function etimeSeconds(etime: string): number | undefined {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime.trim())
  if (!m) return undefined
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4])
}

export function parsePs(out: string, now = Date.now()): ProcRow[] {
  const rows: ProcRow[] = []
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    if (!m) continue
    const secs = etimeSeconds(m[3]!)
    rows.push({ pid: Number(m[1]), ppid: Number(m[2]), command: m[4]!.trim(), ...(secs !== undefined ? { startedAt: now - secs * 1000 } : {}) })
  }
  return rows
}

/** `Get-CimInstance Win32_Process | Select ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json`. */
export function parseCim(json: string): ProcRow[] {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return []
  }
  const list = Array.isArray(data) ? data : data ? [data] : []
  const rows: ProcRow[] = []
  for (const r of list as Record<string, unknown>[]) {
    const pid = Number(r.ProcessId)
    const ppid = Number(r.ParentProcessId)
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue
    // ConvertTo-Json writes dates as "/Date(1700000000000)/".
    const d = /Date\((\d+)/.exec(String(r.CreationDate ?? ''))
    rows.push({ pid, ppid, command: String(r.CommandLine ?? r.Name ?? '').trim(), ...(d ? { startedAt: Number(d[1]) } : {}) })
  }
  return rows
}

/** Helm's own helpers under a brain: never shown, never stopped. */
const INFRA = /helm-browser-mcp|helm-plan|[\\/]ripgrep[\\/]|[\\/]rg(\.exe)?\s|\bcaffeinate\b|conhost\.exe/i
/** The program's file name ("/bin/zsh -c x" -> "zsh", "\"C:\\Program Files\\Git\\bin\\bash.exe\" -c x" -> "bash"). */
export function programName(command: string): string {
  const first = command.startsWith('"') ? command.slice(1, command.indexOf('"', 1) > 0 ? command.indexOf('"', 1) : undefined) : (command.split(/\s+/)[0] ?? '')
  return (first.split(/[\\/]/).pop() ?? '').replace(/\.exe$/i, '').toLowerCase()
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'cmd', 'powershell', 'pwsh'])

/** The command a shell runs ("zsh -c -l 'npm run dev'" -> "npm run dev"), else the command itself. */
export function displayCommand(command: string): string {
  let inner = command
  if (SHELLS.has(programName(command))) {
    const m = /\s(?:-\w*c\w*|\/[cCsSdD](?:\s+\/[cC])?|-Command)\s+(['"]?)([\s\S]+)\1\s*$/.exec(command)
    if (m) inner = m[2]!
  }
  // Claude wraps commands: `source ~/.claude/shell-snapshots/x.sh && eval 'npm test' \< /dev/null && pwd -P >| /tmp/...`.
  const evald = /\beval\s+(['"])([\s\S]+?)\1/.exec(inner)?.[2] ?? inner
  return evald.replace(/\s*\\?<\s*\/dev\/null[\s\S]*$/, '').replace(/\s+/g, ' ').trim()
}

/**
 * The commands running under `rootPid`: each direct child of the brain is one
 * command it runs (Claude's Bash tool and Pi's bash both start a shell per
 * command; its whole tree is that command). Helm's own tools are left out.
 */
export function backgroundOf(rows: readonly ProcRow[], rootPid: number): MonitorProcess[] {
  return rows
    .filter((r) => r.ppid === rootPid && r.pid !== rootPid && !INFRA.test(r.command))
    .map((r) => toProcess(r, displayCommand(r.command)))
    .filter((p) => p.command.length > 0)
}

function toProcess(r: ProcRow, command: string): MonitorProcess {
  return { pid: r.pid, command: command || r.command, ...(r.startedAt !== undefined ? { startedAt: r.startedAt } : {}) }
}

/** Every pid under `pid` (children first), `pid` last. */
export function subtree(rows: readonly ProcRow[], pid: number): number[] {
  const out: number[] = []
  const walk = (p: number, depth: number) => {
    if (depth > 20) return
    for (const r of rows) if (r.ppid === p && r.pid !== p) walk(r.pid, depth + 1)
    out.push(p)
  }
  walk(pid, 0)
  return out
}

/** The process table now ([] when it cannot be read). */
export async function readProcessTable(): Promise<ProcRow[]> {
  return (await native.table()) ?? processTableFromOs()
}

/** From the OS itself: never starts the native helper (used while Helm is shutting everything down). */
export function processTableFromOs(): Promise<ProcRow[]> {
  return new Promise((resolve) => {
    if (IS_WIN) {
      const ps = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CreationDate,CommandLine | ConvertTo-Json -Compress"
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 10_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) =>
        resolve(err ? [] : parseCim(String(stdout)))
      )
      return
    }
    execFile('/bin/ps', ['-A', '-o', 'pid=,ppid=,etime=,command='], { timeout: 5_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => resolve(err ? [] : parsePs(String(stdout))))
  })
}

/** Stop one listed command (and what it started). False = not one of this brain's commands. */
export async function stopUnder(rootPid: number, pid: number, table: () => Promise<ProcRow[]> = readProcessTable): Promise<boolean> {
  const rows = await table()
  const allowed = new Set(backgroundOf(rows, rootPid).map((p) => p.pid))
  if (!allowed.has(pid)) return false
  const stopped = await native.killTree(rootPid, pid)
  if (stopped !== null) return stopped
  if (IS_WIN) {
    await new Promise<void>((r) => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => r()))
    return true
  }
  const pids = subtree(rows, pid)
  for (const p of pids) {
    try {
      process.kill(p, 'SIGTERM')
    } catch {
      // already gone
    }
  }
  setTimeout(() => {
    for (const p of pids) {
      try {
        process.kill(p, 0)
        process.kill(p, 'SIGKILL')
      } catch {
        // gone
      }
    }
  }, 2_000).unref?.()
  return true
}
