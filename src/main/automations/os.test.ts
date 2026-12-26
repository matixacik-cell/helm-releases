import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { specOf, type Automation, type Schedule } from '@shared/automations'
import { calendarDicts, entryHash, launchdLabel, launchdPlist, launchdScheduler, LAUNCHD_SCRIPT, taskScheduler, taskSyncScript, taskTriggers, taskXml, type OsEntry, type Runner } from './os'
import { bestWake, parseWakeTimers, pmsetAppleScript, pmsetArgs } from './wake'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), 'helm-os-'))
  dirs.push(d)
  return d
}
const entry = (id: string, schedule: Schedule, name = 'Site check'): OsEntry => ({ id, name, spec: specOf(schedule) })
const EXE = '/Applications/Helm.app/Contents/MacOS/Helm'

describe('launchd (Mac)', () => {
  it('turns schedules into calendar entries', () => {
    expect(calendarDicts(specOf({ kind: 'weekdays', time: '8:05' }))).toEqual([1, 2, 3, 4, 5].map((w) => ({ Minute: 5, Hour: 8, Weekday: w })))
    expect(calendarDicts(specOf({ kind: 'daily', time: '7:30' }))).toEqual([{ Minute: 30, Hour: 7 }])
    expect(calendarDicts(specOf({ kind: 'minutes', every: 15 }))).toEqual([0, 15, 30, 45].map((m) => ({ Minute: m })))
    expect(calendarDicts(specOf({ kind: 'hours', every: 12 }))).toEqual([{ Minute: 0, Hour: 0 }, { Minute: 0, Hour: 12 }])
    expect(calendarDicts(specOf({ kind: 'minutes', every: 1 }))).toBeNull() // StartInterval 60
    // cron: the 1st of the month OR a Monday = both sets.
    expect(calendarDicts(specOf({ kind: 'cron', expr: '0 9 1 * 1' }))).toEqual([{ Minute: 0, Hour: 9, Day: 1 }, { Minute: 0, Hour: 9, Weekday: 1 }])
    expect(() => calendarDicts(specOf({ kind: 'cron', expr: '0-58 0-22 * * *' }))).toThrow(/at most/)
  })

  it('writes a valid plist that starts Tinihero with --run-automation and removes itself if Tinihero is gone', () => {
    const d = scratch()
    const file = join(d, `${launchdLabel('abc')}.plist`)
    const text = launchdPlist(entry('abc', { kind: 'weekdays', time: '8:00' }, 'Tom & Jerry <check>'), '/Applications/Helm Beta.app/Contents/MacOS/Helm', file)
    writeFileSync(file, text)
    expect(text).toContain('<string>agency.codeza.helm.automation.abc</string>')
    expect(text).toContain('Tom &amp; Jerry &lt;check&gt;')
    expect(text).toContain('<key>StartCalendarInterval</key>')
    expect(text).toContain('<key>RunAtLoad</key>\n\t<false/>')
    expect(LAUNCHD_SCRIPT).toContain('exec "$1" --run-automation "$2"')
    expect(LAUNCHD_SCRIPT).toMatch(/rm -f "\$4".*bootout/)
    if (process.platform === 'darwin') {
      expect(execFileSync('/usr/bin/plutil', ['-lint', file], { encoding: 'utf8' })).toMatch(/OK/)
      const json = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }))
      expect(json.ProgramArguments).toEqual(['/bin/sh', '-c', LAUNCHD_SCRIPT, 'helm-automation', '/Applications/Helm Beta.app/Contents/MacOS/Helm', 'abc', 'agency.codeza.helm.automation.abc', file])
      expect(json.StartCalendarInterval).toHaveLength(5)
      // The self-cleaning command really works: Helm missing -> the plist is removed.
      const gone = join(d, 'gone.plist')
      writeFileSync(gone, 'x')
      execFileSync('/bin/sh', ['-c', LAUNCHD_SCRIPT.replace('/bin/launchctl', 'true'), 'helm-automation', join(d, 'no-helm'), 'abc', 'x.y', gone])
      expect(existsSync(gone)).toBe(false)
    }
  })

  it('sync writes, updates and removes agents (dry: no launchctl, temp folder only)', async () => {
    const d = scratch()
    writeFileSync(join(d, 'com.other.app.plist'), 'not ours')
    const os = launchdScheduler({ dir: d, exe: EXE })
    expect(await os.sync([entry('a1', { kind: 'daily', time: '8:00' }), entry('b2', { kind: 'minutes', every: 1 })])).toEqual({ registered: 2, problems: [] })
    expect(readdirSync(d).sort()).toEqual(['agency.codeza.helm.automation.a1.plist', 'agency.codeza.helm.automation.b2.plist', 'com.other.app.plist'])
    // b2 paused, a1 rescheduled; a bad one is reported, not fatal.
    const r = await os.sync([entry('a1', { kind: 'daily', time: '9:00' }), entry('c3', { kind: 'cron', expr: '0-58 0-22 * * *' }, 'Busy')])
    expect(r.registered).toBe(1)
    expect(r.problems[0]).toMatch(/^Busy: .*at most/)
    expect(readdirSync(d).sort()).toEqual(['agency.codeza.helm.automation.a1.plist', 'com.other.app.plist'])
    expect(readFileSync(join(d, 'agency.codeza.helm.automation.a1.plist'), 'utf8')).toContain('<integer>9</integer>')
  })

  it('sync loads and unloads with launchctl in the user GUI domain', async () => {
    const d = scratch()
    const calls: string[] = []
    const run: Runner = async (cmd, args) => (calls.push([cmd, ...args].join(' ')), { code: 0, stdout: '', stderr: '' })
    const os = launchdScheduler({ dir: d, exe: EXE, run, uid: 501 })
    await os.sync([entry('a1', { kind: 'daily', time: '8:00' })])
    await os.sync([entry('a1', { kind: 'daily', time: '8:00' })]) // unchanged: nothing
    await os.sync([])
    const f = join(d, 'agency.codeza.helm.automation.a1.plist')
    expect(calls).toEqual([
      '/bin/launchctl bootout gui/501/agency.codeza.helm.automation.a1',
      `/bin/launchctl bootstrap gui/501 ${f}`,
      '/bin/launchctl bootout gui/501/agency.codeza.helm.automation.a1'
    ])
  })
})

describe('Task Scheduler (Windows)', () => {
  it('turns schedules into calendar triggers', () => {
    const wk = taskTriggers(specOf({ kind: 'weekdays', time: '8:00' }))
    expect(wk).toHaveLength(1)
    expect(wk[0]).toContain('<StartBoundary>2026-01-01T08:00:00</StartBoundary>')
    expect(wk[0]).toContain('<DaysOfWeek><Monday /><Tuesday /><Wednesday /><Thursday /><Friday /></DaysOfWeek>')
    const every5 = taskTriggers(specOf({ kind: 'minutes', every: 5 }))
    expect(every5).toHaveLength(1)
    expect(every5[0]).toContain('<Interval>PT5M</Interval><Duration>P1D</Duration>')
    expect(every5[0]).toContain('<ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>')
    expect(taskTriggers(specOf({ kind: 'hours', every: 2 }))).toHaveLength(12)
    expect(taskTriggers(specOf({ kind: 'cron', expr: '30 6 15 * *' }))[0]).toContain('<DaysOfMonth><Day>15</Day></DaysOfMonth>')
    expect(() => taskTriggers(specOf({ kind: 'cron', expr: '7,9,13 1-23 * * *' }))).toThrow(/at most 48/)
  })

  it('the task wakes the computer, runs missed starts, and starts Tinihero with --run-automation', () => {
    const x = taskXml(entry('a1', { kind: 'daily', time: '8:00' }, 'Leads & more'), 'C:\\Users\\m\\AppData\\Local\\Programs\\Helm\\Helm.exe')
    expect(x).toContain('<WakeToRun>true</WakeToRun>')
    expect(x).toContain('<StartWhenAvailable>true</StartWhenAvailable>')
    expect(x).toContain('<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>')
    expect(x).toContain('<LogonType>InteractiveToken</LogonType>')
    expect(x).toContain('<Command>C:\\Users\\m\\AppData\\Local\\Programs\\Helm\\Helm.exe</Command><Arguments>--run-automation a1</Arguments>')
    expect(x).toContain('Tinihero automation: Leads &amp; more [helm:')
    if (process.platform === 'darwin') {
      const f = join(scratch(), 't.xml')
      writeFileSync(f, x.replace('UTF-16', 'UTF-8'))
      execFileSync('/usr/bin/xmllint', ['--noout', f])
    }
  })

  it('one PowerShell script syncs the folder of the app; results are read back', async () => {
    const s = taskSyncScript([{ id: 'a1', hash: 'h1', xml: '<Task/>' }], "\\Helm's\\", false)
    expect(s).toContain("$path = '\\Helm''s\\'")
    expect(s).toContain("'a1' = @{ hash = 'h1'; xml = 'PFRhc2svPg==' }")
    expect(s).toContain('Unregister-ScheduledTask')
    expect(s).toContain('Register-ScheduledTask -Xml $xml -TaskName $id -TaskPath $path -Force')
    expect(s).not.toContain('$old')
    let script = ''
    const run: Runner = async (cmd, args) => {
      expect(cmd).toBe('powershell.exe')
      script = readFileSync(args.at(-1)!, 'utf8')
      return { code: 0, stdout: 'ok a1\nfail b2 Access is denied.\n', stderr: '' }
    }
    const os = taskScheduler({ exe: 'C:\\Helm.exe', run })
    const r = await os.sync([entry('a1', { kind: 'daily', time: '8:00' }), entry('b2', { kind: 'daily', time: '9:00' }, 'Other')])
    expect(script).toContain(entryHash(entry('a1', { kind: 'daily', time: '8:00' }), 'C:\\Helm.exe'))
    expect(script).toContain("$path = '\\Tinihero\\'")
    // Tasks from before the new name move over: the old one goes only after the new one is there.
    expect(script).toContain("$old = '\\Helm\\'")
    expect(script.indexOf('Register-ScheduledTask')).toBeLessThan(script.indexOf('-TaskPath $old -Confirm:$false'))
    expect(r).toEqual({ registered: 1, problems: ['Other: Windows did not accept its schedule (Access is denied.).'] })
  })
})

describe('wake from sleep', () => {
  const auto = (name: string, schedule: Schedule, enabled = true): Automation =>
    ({ id: name, name, prompt: 'x', workspace: null, brain: 'claude', model: '', effort: '', access: 'full', schedule, notify: { finished: true, needsYou: true }, enabled, createdAt: 0, updatedAt: 0 }) as Automation

  it('Mac: picks the one wake time that covers the most automations, a minute early', () => {
    expect(bestWake([])).toBeNull()
    expect(bestWake([auto('every 5', { kind: 'minutes', every: 5 })])).toBeNull()
    const w = bestWake([
      auto('A', { kind: 'weekdays', time: '8:00' }),
      auto('B', { kind: 'weekly', days: [1, 2, 3, 4, 5], time: '8:00' }),
      auto('C', { kind: 'daily', time: '6:00' }),
      auto('D', { kind: 'daily', time: '5:00' }, false)
    ])
    expect(w).toEqual({ days: 'MTWRF', time: '7:59', label: 'Weekdays at 7:59', covers: ['A', 'B'] })
    // Midnight wraps to the day before.
    expect(bestWake([auto('M', { kind: 'weekly', days: [1], time: '0:00' })])).toMatchObject({ days: 'U', time: '23:59' })
    expect(bestWake([auto('E', { kind: 'daily', time: '6:30' })])).toMatchObject({ days: 'MTWRFSU', label: 'Every day at 6:29' })
  })

  it('Mac: pmset runs only through the system admin prompt (never a password in Tinihero)', () => {
    const w = { days: 'MTWRF', time: '7:59', label: '', covers: [] }
    expect(pmsetArgs(w)).toEqual(['repeat', 'wakeorpoweron', 'MTWRF', '07:59:00'])
    expect(pmsetArgs(null)).toEqual(['repeat', 'cancel'])
    expect(pmsetAppleScript(w)).toBe('do shell script "/usr/bin/pmset repeat wakeorpoweron MTWRF 07:59:00" with administrator privileges with prompt "Tinihero wants to wake your Mac for your automations."')
  })

  it('Windows: reads "Allow wake timers" from powercfg', () => {
    const out = (ac: string, dc: string) =>
      `Power Setting GUID: bd3b718a-0680-4d9d-8ab2-e1d2b4ac806d  (Allow wake timers)\n  Possible Setting Index: 000\n  Possible Setting Friendly Name: Disable\n  Current AC Power Setting Index: 0x0000000${ac}\n  Current DC Power Setting Index: 0x0000000${dc}\n`
    expect(parseWakeTimers(out('1', '0'))).toBe('on')
    expect(parseWakeTimers(out('0', '1'))).toBe('off')
    expect(parseWakeTimers(out('2', '2'))).toBe('important')
    expect(parseWakeTimers('nothing')).toBe('unknown')
  })
})
