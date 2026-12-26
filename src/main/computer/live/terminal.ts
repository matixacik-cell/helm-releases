// Which terminal "a terminal" means on this Mac. Nothing is tied to one app:
// an application says so itself by declaring that it runs Unix executables.
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

// Info.plist is XML or binary. Both keep the role as readable ASCII.
async function runsShells(bundle: string) {
  const plist = await readFile(join(bundle, 'Contents/Info.plist'), 'latin1').catch(() => '')
  return /<string>Shell<\/string>|UShell(?![a-zA-Z])/.test(plist)
}

export interface TerminalUse { name: string; running: boolean; days: number; last: number }

// One in use now wins, then the one opened on most days lately.
export function byUse(apps: TerminalUse[]) {
  return apps.toSorted((a, b) => Number(b.running) - Number(a.running) || b.days - a.days || b.last - a.last).map(a => a.name)
}

async function usage(bundle: string, processes: string): Promise<TerminalUse> {
  const name = bundle.split('/').at(-1)!.slice(0, -4)
  const { stdout } = await run('/usr/bin/mdls', ['-name', 'kMDItemUsedDates', bundle], { timeout: 2000 }).catch(() => ({ stdout: '' }))
  const dates = [...stdout.matchAll(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d{4}/g)].map(m => Date.parse(m[0]))
  return { name, running: processes.includes(bundle + '/Contents/MacOS/'),
    days: dates.filter(at => Date.now() - at < 30 * 86_400_000).length, last: Math.max(0, ...dates) }
}

let known: string[] | undefined
let looking: Promise<string[]> | undefined
let nextLook = 0

/** Terminal apps, the one the user uses first. Later calls answer from the last look and refresh it behind. */
export function terminals(bundles: string[]): Promise<string[]> {
  if (known && Date.now() < nextLook) return Promise.resolve(known)
  nextLook = Date.now() + 60_000
  looking ??= (async () => {
    const shells = (await Promise.all(bundles.map(async b => await runsShells(b) ? b : ''))).filter(Boolean)
    const { stdout } = await run('/bin/ps', ['-axo', 'comm='], { timeout: 2000, maxBuffer: 1 << 22 }).catch(() => ({ stdout: '' }))
    return byUse(await Promise.all(shells.map(b => usage(b, stdout))))
  })().catch(() => known ?? []).then(list => known = list).finally(() => { looking = undefined })
  return known ? Promise.resolve(known) : looking
}
