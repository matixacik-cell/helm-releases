/** What a test script needs to run on Windows too: the shortcut key, the home folder, and stand-in programs that start there. */
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const isWin = process.platform === 'win32'
export const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

/** Windows reads the home and temp folders from other names than HOME and TMPDIR. */
export const homeEnv = (home, tmp) => (isWin ? { USERPROFILE: home, TEMP: tmp, TMP: tmp } : {})

/** A small program `name` in `dir` that runs a Node script: a shell script, on Windows a .cmd like npm's own. Returns its path. */
export function nodeProgram(dir, name, script, args = []) {
  const path = join(dir, isWin ? `${name}.cmd` : name)
  const words = [process.execPath, script, ...args].map((a) => `"${a}"`).join(' ')
  writeFileSync(path, isWin ? `@echo off\r\n${words} %*\r\n` : `#!/bin/sh\nexec ${words} "$@"\n`)
  chmodSync(path, 0o755)
  return path
}

/** Windows: a real .exe that runs a Node script, for a stand-in of a program Helm starts itself (gh.exe). */
export function nodeExe(path, script) {
  mkdirSync(dirname(path), { recursive: true })
  const source = `${path}.cs`
  const text = (s) => `@"${s.replaceAll('"', '""')}"`
  writeFileSync(source, `using System; using System.Diagnostics;
class P { static int Main() {
  string line = Environment.CommandLine;
  int end = line[0] == '"' ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
  var start = new ProcessStartInfo(${text(process.execPath)}, ${text(`"${script}"`)} + (end < 0 ? "" : line.Substring(end)));
  start.UseShellExecute = false;
  using (var p = Process.Start(start)) { p.WaitForExit(); return p.ExitCode; }
} }`)
  const csc = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const r = spawnSync(csc, ['/nologo', `/out:${path}`, source], { encoding: 'utf8', timeout: 60_000, windowsHide: true })
  if (r.status !== 0) throw new Error(`could not build ${path}: ${r.error?.message ?? r.stdout}`)
  return path
}
