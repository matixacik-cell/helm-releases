import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { updateFailureSentence, updateFailureShowsCard, type UpdateFailure } from '@shared/update-failure'
import { CHECK_EVERY_MS } from './index'
import { leftoverProcesses } from './leftovers'
import { createUpdateLog } from './log'
import { clearPending, pendingOutcome, readPending, writePending } from './pending'

describe('update failures', () => {
  it('has its own sentence for each kind, and only "check" mentions the internet', () => {
    const kinds: UpdateFailure[] = ['check', 'download', 'signature', 'changed', 'location', 'install']
    expect(new Set(kinds.map(updateFailureSentence)).size).toBe(kinds.length)
    expect(kinds.filter((k) => /internet/i.test(updateFailureSentence(k)))).toEqual(['check'])
  })
  it('stays quiet when the server is just unreachable', () => {
    expect(updateFailureShowsCard('check')).toBe(false)
    expect(updateFailureShowsCard('install')).toBe(true)
  })
  it('checks every hour', () => expect(CHECK_EVERY_MS).toBe(3_600_000))
})

describe('update log', () => {
  it('writes the raw reason once, however often it repeats', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'helm-upd-log-')), 'sub', 'update.log')
    const log = createUpdateLog(path, () => new Date(0))
    log.write('download: EPERM rename')
    log.write('download: EPERM rename')
    expect(readFileSync(path, 'utf8')).toBe('1970-01-01T00:00:00.000Z download: EPERM rename\n')
  })
})

describe('pending install note', () => {
  it('round-trips and clears', () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-upd-pending-'))
    writePending(dir, { from: '0.1.5', to: '0.1.7', at: 5 })
    expect(readPending(dir)).toEqual({ from: '0.1.5', to: '0.1.7', at: 5 })
    clearPending(dir)
    expect(readPending(dir)).toBeNull()
  })
  it('tells installed, failed and "reopened while it still runs" apart', () => {
    const p = { from: '0.1.5', to: '0.1.7', at: 0 }
    expect(pendingOutcome(p, '0.1.7', 1)).toBe('installed')
    expect(pendingOutcome(p, '0.1.5', 1000)).toBe('too-soon')
    expect(pendingOutcome(p, '0.1.5', 10 * 60 * 1000)).toBe('failed')
  })
})

describe('leftoverProcesses', () => {
  const win = 'C:\\Users\\p\\AppData\\Local\\Programs\\Helm'
  const rows = [
    { pid: 10, ppid: 1, command: `"${win}\\Helm.exe"` },
    { pid: 11, ppid: 10, command: `"${win}\\Helm.exe" --type=renderer` },
    { pid: 12, ppid: 10, command: `"${win}\\resources\\helm-tools.exe" serve` },
    { pid: 13, ppid: 10, command: 'C:\\Windows\\System32\\cmd.exe /c npm run dev' },
    { pid: 14, ppid: 13, command: 'node server.js' },
    { pid: 20, ppid: 1, command: `"${win}\\resources\\dictation\\helm-dictate.exe"` },
    { pid: 30, ppid: 1, command: 'C:\\Games\\Roblox.exe' },
    { pid: 40, ppid: 10, command: 'powershell.exe -Command Get-CimInstance Win32_Process | x' },
    { pid: 41, ppid: 40, command: 'conhost.exe 0x4' }
  ]
  it('finds what Tinihero started and what runs from its folder, and nothing else', () => {
    expect(leftoverProcesses(rows, 10, win, 'win32').map((r) => r.pid).sort()).toEqual([12, 13, 14, 20])
  })
  it('matches the Mac bundle by path', () => {
    const mac = [
      { pid: 2, ppid: 1, command: '/Applications/Helm.app/Contents/Frameworks/Helm Helper.app/Contents/MacOS/Helm Helper cli.js' },
      { pid: 3, ppid: 1, command: '/Applications/Helmet.app/Contents/MacOS/Helmet' }
    ]
    expect(leftoverProcesses(mac, 1000, '/Applications/Helm.app', 'darwin').map((r) => r.pid)).toEqual([2])
  })
})
