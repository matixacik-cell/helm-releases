/**
 * The OS scheduler: each enabled automation is registered with the computer
 * itself, so it runs even when Helm is closed. The OS starts Helm with
 * `--run-automation <id>` (a running Helm gets it through its single-instance lock).
 *
 * - Mac: a per-user LaunchAgent `~/Library/LaunchAgents/agency.codeza.helm.automation.<id>.plist`
 *   with StartCalendarInterval (launchd runs a calendar job missed during sleep once
 *   after waking). Its command checks Helm is still there; if Helm was deleted, the
 *   agent removes itself, so no orphan keeps firing.
 * - Windows: a per-user Task Scheduler task `\Tinihero\<id>` with "Wake the computer to
 *   run this task" and "Run as soon as possible after a scheduled start is missed".
 *   The uninstaller removes the folder (build/installer.nsh).
 *
 * Generation is pure (unit-tested on any OS); `sync` takes an injected runner.
 */
import { EDITION } from '@shared/edition'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { RUN_ARG, type CalendarSpec } from '@shared/automations'

export interface OsEntry {
  id: string
  name: string
  spec: CalendarSpec
}

export interface SyncResult {
  registered: number
  problems: string[]
}

export interface OsScheduler {
  kind: 'launchd' | 'task-scheduler'
  /** Make the OS match `entries` exactly (force = rewrite every entry). */
  sync(entries: OsEntry[], opts?: { force?: boolean }): Promise<SyncResult>
}

export type Runner = (command: string, args: string[], opts?: { input?: string }) => Promise<{ code: number; stdout: string; stderr: string }>

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
const full = (vals: number[] | null, count: number) => !vals || vals.length >= count

/* ================================================================ macOS: launchd */

export const LAUNCHD_PREFIX = 'agency.codeza.helm.automation.'
export const launchdLabel = (id: string) => `${LAUNCHD_PREFIX}${id}`

/** Most calendar entries one LaunchAgent may carry (more = "too complex"). */
const MAX_CALENDAR = 400

/**
 * The spec as launchd StartCalendarInterval dicts (a missing key = any). null =
 * every minute (StartInterval 60 instead). Cron's rule (day-of-month OR weekday
 * when both are set) becomes two sets of dicts.
 */
export function calendarDicts(spec: CalendarSpec): Record<string, number>[] | null {
  const mins = full(spec.minutes, 60) ? [undefined] : spec.minutes
  const hours = full(spec.hours, 24) ? [undefined] : spec.hours
  const months = full(spec.months, 12) ? [undefined] : spec.months!
  const dayRules: { Day?: number; Weekday?: number }[] = []
  if (spec.dom && spec.dow) {
    for (const d of spec.dom) dayRules.push({ Day: d })
    for (const w of spec.dow) dayRules.push({ Weekday: w })
  } else if (spec.dom) for (const d of spec.dom) dayRules.push({ Day: d })
  else if (spec.dow) for (const w of spec.dow) dayRules.push({ Weekday: w })
  else dayRules.push({})
  if (mins[0] === undefined && hours[0] === undefined && months[0] === undefined && dayRules.length === 1 && Object.keys(dayRules[0]!).length === 0) return null
  const total = mins.length * hours.length * months.length * dayRules.length
  if (total > MAX_CALENDAR) throw new Error(`This schedule needs ${total} start times; the Mac's scheduler takes at most ${MAX_CALENDAR}. Use a simpler schedule.`)
  const out: Record<string, number>[] = []
  for (const mo of months)
    for (const day of dayRules)
      for (const h of hours)
        for (const m of mins) {
          const d: Record<string, number> = {}
          if (m !== undefined) d.Minute = m
          if (h !== undefined) d.Hour = h
          if (day.Day !== undefined) d.Day = day.Day
          if (day.Weekday !== undefined) d.Weekday = day.Weekday
          if (mo !== undefined) d.Month = mo
          out.push(d)
        }
  return out
}

/**
 * The shell line the agent runs: start Helm if it is still installed; if Helm is
 * gone, remove this agent (file first, then unload itself).
 * $1 = Helm's executable, $2 = automation id, $3 = label, $4 = this plist.
 */
export const LAUNCHD_SCRIPT =
  'if [ -x "$1" ]; then exec "$1" ' + RUN_ARG + ' "$2"; fi; /bin/rm -f "$4"; /bin/launchctl bootout "gui/$(/usr/bin/id -u)/$3" 2>/dev/null; exit 0'

export function launchdPlist(entry: OsEntry, exe: string, plistPath: string): string {
  const label = launchdLabel(entry.id)
  const dicts = calendarDicts(entry.spec)
  const str = (s: string) => `<string>${xmlEscape(s)}</string>`
  const when =
    dicts === null
      ? '\t<key>StartInterval</key>\n\t<integer>60</integer>\n'
      : `\t<key>StartCalendarInterval</key>\n\t<array>\n${dicts
          .map((d) => `\t\t<dict>\n${Object.entries(d).map(([k, v]) => `\t\t\t<key>${k}</key>\n\t\t\t<integer>${v}</integer>\n`).join('')}\t\t</dict>\n`)
          .join('')}\t</array>\n`
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n<dict>\n' +
    `\t<key>Label</key>\n\t${str(label)}\n` +
    `\t<!-- Tinihero automation: ${xmlEscape(entry.name.replace(/--/g, '-'))} -->\n` +
    `\t<key>ProgramArguments</key>\n\t<array>\n\t\t${str('/bin/sh')}\n\t\t${str('-c')}\n\t\t${str(LAUNCHD_SCRIPT)}\n\t\t${str('helm-automation')}\n\t\t${str(exe)}\n\t\t${str(entry.id)}\n\t\t${str(label)}\n\t\t${str(plistPath)}\n\t</array>\n` +
    when +
    '\t<key>RunAtLoad</key>\n\t<false/>\n' +
    '\t<key>ProcessType</key>\n\t<string>Interactive</string>\n' +
    '\t<key>LimitLoadToSessionType</key>\n\t<string>Aqua</string>\n' +
    '</dict>\n</plist>\n'
  )
}

export interface LaunchdOptions {
  /** Default ~/Library/LaunchAgents. Tests: a temp folder. */
  dir?: string
  /** Helm's executable (…/Helm.app/Contents/MacOS/Helm). */
  exe: string
  /** Runs launchctl. Missing = files only (tests, "dry"). */
  run?: Runner
  uid?: number
}

export function launchdScheduler(o: LaunchdOptions): OsScheduler {
  const dir = o.dir ?? join(homedir(), 'Library', 'LaunchAgents')
  const uid = o.uid ?? (process.getuid?.() ?? 501)
  const domain = `gui/${uid}`
  const fileOf = (id: string) => join(dir, `${launchdLabel(id)}.plist`)
  const bootout = async (id: string) => {
    if (o.run) await o.run('/bin/launchctl', ['bootout', `${domain}/${launchdLabel(id)}`]).catch(() => undefined)
  }
  return {
    kind: 'launchd',
    async sync(entries, opts = {}) {
      mkdirSync(dir, { recursive: true })
      const want = new Map(entries.map((e) => [e.id, e]))
      const problems: string[] = []
      // Agents of automations that are gone or turned off.
      for (const f of readdirSync(dir)) {
        if (!f.startsWith(LAUNCHD_PREFIX) || !f.endsWith('.plist')) continue
        const id = f.slice(LAUNCHD_PREFIX.length, -'.plist'.length)
        if (want.has(id)) continue
        await bootout(id)
        rmSync(join(dir, f), { force: true })
      }
      let registered = 0
      for (const e of entries) {
        const file = fileOf(e.id)
        let text: string
        try {
          text = launchdPlist(e, o.exe, file)
        } catch (err) {
          problems.push(`${e.name}: ${err instanceof Error ? err.message : String(err)}`)
          continue
        }
        const same = existsSync(file) && readFileSync(file, 'utf8') === text
        if (same && !opts.force) {
          registered++
          continue
        }
        await bootout(e.id)
        writeFileSync(file, text)
        if (o.run) {
          const r = await o.run('/bin/launchctl', ['bootstrap', domain, file]).catch((err: unknown) => ({ code: 1, stdout: '', stderr: String(err) }))
          if (r.code !== 0) {
            problems.push(`${e.name}: the Mac did not accept its schedule (${(r.stderr || r.stdout).trim().slice(0, 160) || `code ${r.code}`}).`)
            continue
          }
        }
        registered++
      }
      return { registered, problems }
    }
  }
}

/* ================================================================ Windows: Task Scheduler */

export const TASK_PATH = `\\${EDITION.name}\\`
/** Where versions before the new name kept them; a sync moves them out. */
const OLD_TASK_PATH = '\\Helm\\'
/** Task Scheduler takes at most 48 triggers per task. */
const MAX_TRIGGERS = 48

const pad = (n: number) => String(n).padStart(2, '0')
const DAY_XML = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTH_XML = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** The <Triggers> children for a spec (calendar triggers in local time). */
export function taskTriggers(spec: CalendarSpec): string[] {
  const allMonths = full(spec.months, 12)
  const months = allMonths ? MONTH_XML : spec.months!.map((m) => MONTH_XML[m - 1]!)
  const rules: string[] = []
  const byMonth = (days: number[]) =>
    `<ScheduleByMonth><DaysOfMonth>${days.map((d) => `<Day>${d}</Day>`).join('')}</DaysOfMonth><Months>${months.map((m) => `<${m} />`).join('')}</Months></ScheduleByMonth>`
  if (spec.dom) rules.push(byMonth(spec.dom))
  if (spec.dow) {
    if (allMonths) rules.push(`<ScheduleByWeek><DaysOfWeek>${spec.dow.map((d) => `<${DAY_XML[d]} />`).join('')}</DaysOfWeek><WeeksInterval>1</WeeksInterval></ScheduleByWeek>`)
    else rules.push(`<ScheduleByMonthDayOfWeek><Weeks><Week>1</Week><Week>2</Week><Week>3</Week><Week>4</Week><Week>Last</Week></Weeks><DaysOfWeek>${spec.dow.map((d) => `<${DAY_XML[d]} />`).join('')}</DaysOfWeek><Months>${months.map((m) => `<${m} />`).join('')}</Months></ScheduleByMonthDayOfWeek>`)
  }
  if (!spec.dom && !spec.dow) rules.push(allMonths ? '<ScheduleByDay><DaysInterval>1</DaysInterval></ScheduleByDay>' : byMonth(range31()))
  const trig = (h: number, m: number, rule: string, repeat?: string) =>
    `<CalendarTrigger>${repeat ? `<Repetition><Interval>${repeat}</Interval><Duration>P1D</Duration><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>` : ''}<StartBoundary>2026-01-01T${pad(h)}:${pad(m)}:00</StartBoundary><Enabled>true</Enabled>${rule}</CalendarTrigger>`
  const times = spec.hours.length * spec.minutes.length
  if (times * rules.length <= MAX_TRIGGERS) return rules.flatMap((r) => spec.hours.flatMap((h) => spec.minutes.map((m) => trig(h, m, r))))
  // Many times a day: evenly spaced on the clock = one repeating trigger per day rule.
  const step = evenStep(spec.minutes, 60)
  if (step && full(spec.hours, 24)) return rules.map((r) => trig(0, spec.minutes[0]!, r, `PT${step}M`))
  const hstep = evenStep(spec.hours, 24)
  if (hstep && spec.minutes.length === 1) return rules.map((r) => trig(spec.hours[0]!, spec.minutes[0]!, r, `PT${hstep}H`))
  throw new Error(`This schedule needs ${times * rules.length} start times; Windows takes at most ${MAX_TRIGGERS}. Use a simpler schedule.`)
}

const range31 = () => Array.from({ length: 31 }, (_, i) => i + 1)

/** Values spaced exactly `step` apart covering the whole cycle (0, 15, 30, 45 -> 15). */
function evenStep(vals: number[], cycle: number): number | null {
  if (vals.length < 2) return null
  const step = vals[1]! - vals[0]!
  if (step <= 0 || cycle % step !== 0 || vals.length !== cycle / step) return null
  return vals.every((v, i) => v === vals[0]! + i * step) && vals[0]! < step ? step : null
}

export function taskXml(entry: OsEntry, exe: string): string {
  const triggers = taskTriggers(entry.spec)
  const hash = entryHash(entry, exe)
  return (
    '<?xml version="1.0" encoding="UTF-16"?>\n' +
    '<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">\n' +
    `  <RegistrationInfo><Author>Tinihero</Author><Description>Tinihero automation: ${xmlEscape(entry.name)} [helm:${hash}]</Description></RegistrationInfo>\n` +
    `  <Triggers>${triggers.join('')}</Triggers>\n` +
    '  <Principals><Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>\n' +
    '  <Settings>' +
    '<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>' +
    '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>' +
    '<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>' +
    '<AllowHardTerminate>true</AllowHardTerminate>' +
    '<StartWhenAvailable>true</StartWhenAvailable>' +
    '<RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>' +
    '<IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>' +
    '<AllowStartOnDemand>true</AllowStartOnDemand>' +
    '<Enabled>true</Enabled>' +
    '<Hidden>false</Hidden>' +
    '<RunOnlyIfIdle>false</RunOnlyIfIdle>' +
    '<WakeToRun>true</WakeToRun>' +
    '<ExecutionTimeLimit>PT2H</ExecutionTimeLimit>' +
    '<Priority>7</Priority>' +
    '</Settings>\n' +
    `  <Actions Context="Author"><Exec><Command>${xmlEscape(exe)}</Command><Arguments>${RUN_ARG} ${xmlEscape(entry.id)}</Arguments></Exec></Actions>\n` +
    '</Task>\n'
  )
}

export function entryHash(entry: OsEntry, exe: string): string {
  return createHash('sha256').update(JSON.stringify([entry.name, entry.spec, exe, 2])).digest('hex').slice(0, 12)
}

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`

/** One PowerShell script that makes the app's folder match the wanted tasks. Prints "ok <id>" / "fail <id> <why>". */
export function taskSyncScript(entries: { id: string; hash: string; xml: string }[], taskPath: string, force: boolean, oldPath?: string): string {
  const table = entries.map((e) => `  ${psQuote(e.id)} = @{ hash = ${psQuote(e.hash)}; xml = ${psQuote(Buffer.from(e.xml, 'utf8').toString('base64'))} }`).join('\n')
  return [
    "$ErrorActionPreference = 'Stop'",
    `$path = ${psQuote(taskPath)}`,
    `$force = $${force ? 'true' : 'false'}`,
    `$want = @{\n${table}\n}`,
    '$out = New-Object System.Collections.Generic.List[string]',
    '$existing = @(Get-ScheduledTask -TaskPath $path -ErrorAction SilentlyContinue)',
    'foreach ($t in $existing) {',
    '  if ($force -or -not $want.ContainsKey($t.TaskName)) {',
    '    try { Unregister-ScheduledTask -TaskName $t.TaskName -TaskPath $path -Confirm:$false } catch { $out.Add("fail " + $t.TaskName + " " + $_.Exception.Message) }',
    '  }',
    '}',
    'foreach ($id in $want.Keys) {',
    '  $cur = $existing | Where-Object { $_.TaskName -eq $id } | Select-Object -First 1',
    '  if ($cur -and -not $force -and ("" + $cur.Description).Contains("[helm:" + $want[$id].hash + "]")) { $out.Add("ok " + $id); continue }',
    '  try {',
    '    $xml = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($want[$id].xml))',
    '    Register-ScheduledTask -Xml $xml -TaskName $id -TaskPath $path -Force | Out-Null',
    '    $out.Add("ok " + $id)',
    '  } catch { $out.Add("fail " + $id + " " + $_.Exception.Message) }',
    '}',
    // The old folder: a task goes once its new one is in place (or nobody wants it), a running one next time. The folder goes when it is empty.
    ...(oldPath
      ? [
          `$old = ${psQuote(oldPath)}`,
          'foreach ($t in @(Get-ScheduledTask -TaskPath $old -ErrorAction SilentlyContinue)) {',
          '  $moved = $out.Contains("ok " + $t.TaskName) -or -not $want.ContainsKey($t.TaskName)',
          '  if ($moved -and ("" + $t.State) -ne "Running" -and ("" + $t.Description).Contains("[helm:")) {',
          '    try { Unregister-ScheduledTask -TaskName $t.TaskName -TaskPath $old -Confirm:$false } catch { }',
          '  }',
          '}',
          "try { $s = New-Object -ComObject Schedule.Service; $s.Connect(); $s.GetFolder('\\').DeleteFolder($old.Trim('\\'), 0) } catch { }"
        ]
      : []),
    '$out -join "`n"'
  ].join('\n')
}

export interface TaskSchedulerOptions {
  exe: string
  run: Runner
  /** Default \Tinihero\ (tests: their own folder). */
  taskPath?: string
}

/** Run a PowerShell script from a temp file (no 32k command-line limit, no quoting trouble). */
export async function runPowerShell(run: Runner, script: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const file = join(tmpdir(), `helm-ps-${process.pid}-${Date.now().toString(36)}.ps1`)
  // A BOM so Windows PowerShell 5 reads it as UTF-8.
  writeFileSync(file, `﻿${script}`, 'utf8')
  try {
    return await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file])
  } finally {
    rmSync(file, { force: true })
  }
}

export function taskScheduler(o: TaskSchedulerOptions): OsScheduler {
  const taskPath = o.taskPath ?? TASK_PATH
  return {
    kind: 'task-scheduler',
    async sync(entries, opts = {}) {
      const problems: string[] = []
      const wanted: { id: string; hash: string; xml: string }[] = []
      for (const e of entries) {
        try {
          wanted.push({ id: e.id, hash: entryHash(e, o.exe), xml: taskXml(e, o.exe) })
        } catch (err) {
          problems.push(`${e.name}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      const r = await runPowerShell(o.run, taskSyncScript(wanted, taskPath, opts.force === true, o.taskPath ? undefined : OLD_TASK_PATH))
      const lines = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
      const ok = new Set(lines.filter((l) => l.startsWith('ok ')).map((l) => l.slice(3)))
      for (const l of lines.filter((x) => x.startsWith('fail '))) {
        const [, id, ...why] = l.split(' ')
        const name = entries.find((e) => e.id === id)?.name ?? id
        problems.push(`${name}: Windows did not accept its schedule (${why.join(' ').slice(0, 160)}).`)
      }
      if (r.code !== 0 && lines.length === 0) problems.push(`Task Scheduler could not be reached (${r.stderr.trim().slice(0, 160) || `code ${r.code}`}).`)
      return { registered: wanted.filter((w) => ok.has(w.id)).length, problems }
    }
  }
}
