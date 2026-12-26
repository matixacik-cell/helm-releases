/**
 * What must be gone before an installer may replace Helm's files: anything Helm
 * started, and anything running out of its install folder, except Chromium's own
 * helpers (they end with Helm itself). Pure, so it can be tested on any computer.
 */
import { subtree, type ProcRow } from '../monitor/processes'

const CHROMIUM = /\s--type=|crashpad/i
const TABLE_QUERY = /Get-CimInstance Win32_Process|^\/bin\/ps\s/

function underDir(command: string, dir: string, platform: NodeJS.Platform): boolean {
  const c = command.replace(/^"/, '')
  if (platform === 'win32') return c.toLowerCase().startsWith(`${dir.toLowerCase()}\\`)
  return c.startsWith(`${dir}/`)
}

export function leftoverProcesses(rows: readonly ProcRow[], selfPid: number, installDir: string | null, platform: NodeJS.Platform = process.platform): ProcRow[] {
  const ignored = new Set<number>([selfPid])
  for (const r of rows) if (TABLE_QUERY.test(r.command)) for (const p of subtree(rows, r.pid)) ignored.add(p)
  const mine = new Set(subtree(rows, selfPid))
  return rows.filter((r) => {
    if (ignored.has(r.pid) || CHROMIUM.test(r.command)) return false
    return mine.has(r.pid) || (installDir !== null && underDir(r.command, installDir, platform))
  })
}
