import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const exe = join(__dirname, '../../../build/computer/Tinihero Computer.app/Contents/MacOS/tinihero-computer')
export function probe(input: object) {
  return JSON.parse(execFileSync(exe, ['--probe-fixture'], { input: JSON.stringify(input), encoding: 'utf8', env: { PATH: '/usr/bin:/bin' }, timeout: 5000 }))
}

const path = '/fixture/discord/app-0.0.427/Discord.app'
export const ghost = { name: 'Discord', bundle: 'com.hnc.Discord', path, executable: path + '/Contents/MacOS/Discord', regular: true, pid: -1 }
export const real = { ...ghost, pid: 79337, executable: path + '/Contents/MacOS/Discord' }
export const helpers = ['Discord Helper', 'Discord Helper (Renderer)', 'AutoFill (Discord)'].map((name, i) =>
  ({ name, bundle: 'com.hnc.Discord.helper.' + i, pid: 80300 + i, regular: false }))
const workspace = [ghost, ...helpers]
const owners = Array.from({ length: 6 }, (_, i) => ({ pid: real.pid, name: real.name, layer: i, visible: i === 0 }))
export const processFact = (app: typeof real, lookup: object | null = app) =>
  ({ ...ghost, ...lookup, processPid: app.pid, executable: app.executable, alive: true, lookup })
// A numeric NSRunningApplication lookup returns the same -1 as the workspace.
// The window server and the process table alone supply the valid number.
const processes = [...helpers.map(lookup => ({ ...lookup, processPid: lookup.pid, alive: true, lookup })), processFact(real, ghost)]
export function lookup(query: string, override: object = {}) {
  const input = JSON.stringify({ workspace, owners, processes, ...override })
  return JSON.parse(execFileSync(exe, ['--lookup-fixture', query], { input, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' }, timeout: 5000 }))
}
