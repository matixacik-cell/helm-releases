import { describe, expect, it } from 'vitest'
import { backgroundOf, displayCommand, etimeSeconds, parseCim, parsePs, programName, subtree, stopUnder } from './processes'

const NOW = 1_700_000_000_000

describe('task monitor: the commands a brain runs', () => {
  it('parses ps (Mac) and the CIM JSON (Windows)', () => {
    expect(etimeSeconds('05:07')).toBe(307)
    expect(etimeSeconds('1-02:03:04')).toBe(93784)
    expect(etimeSeconds('nope')).toBeUndefined()
    const rows = parsePs('  100     1   10:00 /opt/homebrew/bin/claude -p\n  200   100   00:12 /bin/zsh -c -l source x && eval \'npm run dev\' \\< /dev/null\n bad line\n', NOW)
    expect(rows).toEqual([
      { pid: 100, ppid: 1, command: '/opt/homebrew/bin/claude -p', startedAt: NOW - 600_000 },
      { pid: 200, ppid: 100, command: "/bin/zsh -c -l source x && eval 'npm run dev' \\< /dev/null", startedAt: NOW - 12_000 }
    ])
    const cim = parseCim(JSON.stringify([{ ProcessId: 7, ParentProcessId: 3, CreationDate: '/Date(1700000000000)/', CommandLine: '"C:\\Program Files\\Git\\bin\\bash.exe" -c "npm run dev"' }]))
    expect(cim).toEqual([{ pid: 7, ppid: 3, command: '"C:\\Program Files\\Git\\bin\\bash.exe" -c "npm run dev"', startedAt: 1_700_000_000_000 }])
    expect(parseCim('{"ProcessId":1,"ParentProcessId":0,"CommandLine":null,"Name":"System"}')).toEqual([{ pid: 1, ppid: 0, command: 'System' }])
    expect(parseCim('not json')).toEqual([])
  })

  it('shows what each of the brain\'s shells runs, never Tinihero\'s own tools', () => {
    expect(programName('"C:\\Program Files\\Git\\bin\\bash.exe" -c "x"')).toBe('bash')
    expect(programName('/bin/zsh -c x')).toBe('zsh')
    expect(displayCommand("/bin/zsh -c -l source /Users/you/.claude/shell-snapshots/s.sh && eval 'npm run dev' \\< /dev/null && pwd -P >| /tmp/x")).toBe('npm run dev')
    expect(displayCommand('"C:\\Program Files\\Git\\bin\\bash.exe" -c "npm test"')).toBe('npm test')
    expect(displayCommand('/bin/bash -c python3 -m http.server 8000')).toBe('python3 -m http.server 8000')
    expect(displayCommand('node server.js')).toBe('node server.js')
    const rows = [
      { pid: 10, ppid: 1, command: 'claude' },
      { pid: 11, ppid: 10, command: "/bin/zsh -c eval 'npm run dev'", startedAt: NOW },
      { pid: 12, ppid: 11, command: 'node vite' },
      { pid: 13, ppid: 10, command: '/Applications/Helm.app/x/helm-browser-mcp.mjs' },
      { pid: 14, ppid: 10, command: '/x/vendor/ripgrep/arm64-darwin/rg --files' },
      { pid: 15, ppid: 99, command: 'not ours' }
    ]
    expect(backgroundOf(rows, 10)).toEqual([{ pid: 11, command: 'npm run dev', startedAt: NOW }])
    expect(subtree(rows, 11)).toEqual([12, 11])
  })

  it('Stop only works on one of this brain\'s commands', async () => {
    const rows = [
      { pid: 10, ppid: 1, command: 'claude' },
      { pid: 999_999_1, ppid: 10, command: 'sleep 100' }
    ]
    expect(await stopUnder(10, 4242, async () => rows)).toBe(false)
    expect(await stopUnder(77, 999_999_1, async () => rows)).toBe(false)
    // An allowed pid that is already gone: still "stopped" (kill errors are ignored).
    expect(await stopUnder(10, 999_999_1, async () => rows)).toBe(true)
  })
})
