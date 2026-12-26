/**
 * Random commands through the TypeScript rules and the Rust port (native/helm-tools/src/guard.rs): same decision, same words.
 * Rust saying "not sure" is allowed (it hands the command to Electron) but counted. GUARD_FUZZ=n runs more.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { judgeShell, type ShellContext } from './rules'
import { replayRequest, sameVerdict } from './parity'

const exe = process.env.GUARD_PARITY_BIN ?? join(process.cwd(), 'native', 'helm-tools', 'target', 'release', process.platform === 'win32' ? 'helm-tools.exe' : 'helm-tools')
const total = Number(process.env.GUARD_FUZZ ?? 4000)

function rng(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const b64 = (s: string) => Buffer.from(s, 'utf16le').toString('base64')
const PROGRAMS = ['rm', 'rm -rf', 'rmdir', 'unlink', 'shred', 'trash', 'gio trash', 'mv', 'move', 'del', 'erase', 'rd /s /q', 'Remove-Item', 'ri', 'Remove-Item -Recurse -Force', 'cd', 'chdir', 'pushd', 'popd', 'Set-Location', 'sl', 'powershell', 'powershell.exe', 'pwsh', 'cmd', 'cmd.exe', 'bash', 'sh', 'zsh', 'python3', 'python', 'py', 'node', 'ruby', 'perl', 'osascript', 'eval', 'sudo', 'env', 'nohup', 'nice -n 5', 'timeout 5', 'command', 'exec', 'builtin', 'git clean -fd', 'git clean -n', 'git -C sub clean -f', 'git status', 'find . -delete', 'find /tmp -name x -delete', 'find . -exec rm {} ;', 'xargs rm', 'xargs -0 rm', 'iex', 'Invoke-Expression', 'icm', 'Invoke-Command', 'Start-Process', 'saps', 'start', 'robocopy a b /mir', 'robocopy /purge', 'cliclick', 'xdotool', 'autohotkey', 'nircmd sendkey', 'nircmd foo', 'echo', 'Write-Host', 'grep', 'findstr', 'Select-String', 'ls', 'dir', 'gci', 'Get-ChildItem', 'Clear-RecycleBin', 'if', 'then', 'fi', 'do', 'done', 'for x in', 'case x in', 'while', 'function f', 'foreach', 'try', 'catch', 'return', '$x =', '$x=', '[string]$y =', 'FOO=1', 'X=(a b)', 'x+=(c)', '@echo', 'call', 'else', '.', '. ./x.ps1', '&', './x.ps1', './x.bat', 'C:\\tools\\x.cmd', 'script.sh', '/usr/bin/tool', '$HOME/bin/tool', '$tool', '${tool}', '$(which rm)']
const ARGS = ['a.txt', 'src/old.ts', './x', '../x', '../../etc/passwd', '/etc/hosts', '/tmp/x', '/private/tmp/y', '~', '~/x', '~\\x', '$HOME', '$HOME/x', '${HOME}/x', '$PWD/x', '${PWD}', '$TMPDIR/x', '$TEMP\\x', '$env:TEMP\\x', '$env:USERPROFILE\\x', '${env:TMP}', '$env:ProgramFiles(x86)\\x', '$env:ProgramFiles\\x', '$env:Other', '%TEMP%\\x', '%USERPROFILE%\\x', '%CD%\\x', '%X%', '%i', 'C:\\Windows\\x', 'C:/Windows/x', 'c:', 'C:file', 'D:\\', '\\x', '\\\\server\\share', '//server/share', '/c/Users/x', '/cygdrive/c/x', 'file.txt:stream', 'HKCU:\\Software', '.. /x', '. /y', 'a/. /b', '*.log', 'dir/*', '/etc/*', '?x', '[ab]', '{a,b}', '"a b"', "'c d'", '"$x"', "'$x'", '"$(rm /x)"', "'$(rm /x)'", '$x', '$(pwd)', '$(rm -rf /etc)', '`ls`', '`rm /x`', '<(rm /x)', '>(cat)', '-Recurse', '-Force', '-Path', '-Path /x', '-LiteralPath:C:\\x', '-lp', '-WhatIf', '-WhatIf:$false', '-Filter *.x', '-ErrorAction:Stop', '-c', '-e', '-m', '-C', '-EncodedCommand', '-enc', `-enc ${b64('Remove-Item ~/x')}`, `-e ${b64('Get-Date')}`, '-enc a=b=', '-enc ****', '-File', '-File x.ps1', '-f', '-ExecutionPolicy Bypass', '-NoProfile', '-ScriptBlock', '-ScriptBlock $sb', '-sc', '-FilePath', '-FilePath x.ps1', '-ComputerName x', '-cn', '-ArgumentList', '-a', '-Verb RunAs', '-Wait', '/c', '/C', '//c', '/k', '/cdel', '/s', '/q', '/mir', '--', '--force', '-n', '-f', '--dry-run', '-x', '-fx', '-nf', '"Remove-Item ~/x"', "'rm /etc/x'", '"del C:\\x"', '"keystroke \\"a\\""', 'pyautogui', 'Forms.SendKeys', 'WScript.Shell', 'user32', 'SendInput', '.SendKeys(1)', 'shutil.rmtree("/x")', 'fs.rmSync("/y")', 'os.remove("~/z")', 'rimraf', '[IO.File]::Delete("C:\\x")', '[System.IO.Directory]::Delete(y)', 'FileSystem]::DeleteFile', '[scriptblock]::Create("x")', '[ ScriptBlock ] :: create (1)', '$x.Invoke()', '$x.Invoke ( 1 )', '{a}.Invoke()', '$x."Invoke"()', "$x.'InvokeReturnAsIs'()", '$x.(1)', 'system events keystroke', 'tell finder to delete', 'finder empty the trash', 'CGEventPost', '$HELM_SUB_0_', '$HELM_SUB_9_', '$HELM_SUB_x', '\u0001subshell-close', 'é', 'İstanbul', '𝒳', 'x𝒳y', 'a\u00a0b', 'a\u2028b', '\u212a', '\u017f', 'Ä/ö']
const JOINERS = [' ', ' ', ' ', ' ', ' && ', ' || ', '; ', ';', ' | ', '|', ' & ', '&', '\n', '\r\n', ' > ', ' >> ', ' < ', ' 2>&1 ', ' 2> ', ' *> ', '\t', ', ', ',', ' ( ', ' ) ', '(', ')', ' { ', ' } ', '{', '}', '$(', '@(', '@{', '& (', '. (', ' ` ', '`', '`\n', '^', '^\n', ' # ', '\\ ', '\\\n', "'", '"', "''", '""', "@'\n", "\n'@", '@"\n', '\n"@', '<<EOF\n', '\nEOF\n', "<<'X'\n", '\nX\n', '<<-Y \n', ' = ', '=', ' . ', '\u00a0', '\u2028']

function command(r: () => number): string {
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T
  const parts = 1 + Math.floor(r() * 4)
  let out = ''
  for (let p = 0; p < parts; p++) {
    if (p) out += pick(JOINERS)
    if (r() < 0.12) out += pick(JOINERS)
    out += pick(PROGRAMS)
    const words = Math.floor(r() * 5)
    for (let w = 0; w < words; w++) out += r() < 0.15 ? pick(JOINERS) + pick(ARGS) : ` ${pick(ARGS)}`
  }
  return out
}

const SCRIPTS = ['rm -rf /etc', 'Remove-Item C:\\x', 'del D:\\y', 'echo hi', 'keystroke system events click', 'import pyautogui', 'shutil.rmtree("/z")', '']

function contextFor(n: number): { ctx: ShellContext; dialect: 'posix' | 'ps' | 'cmd' } {
  const links = (p: string) => {
    if (p.includes('gone') || p.endsWith('/x.ps1/none')) throw new Error('ENOENT')
    return p.replace('/link', '/real')
  }
  const reader = (p: string) => {
    let h = 0
    for (let i = 0; i < p.length; i++) h = (h * 31 + p.charCodeAt(i)) | 0
    const pick = Math.abs(h) % (SCRIPTS.length + 2)
    return pick >= SCRIPTS.length ? null : (SCRIPTS[pick] as string)
  }
  const io = n % 3 === 0 ? {} : n % 3 === 1 ? { readFile: reader } : { readFile: reader, realpath: links }
  if (n % 2 === 0) return { ctx: { cwd: '/Users/you/work/site', workspace: '/Users/you/work/site', home: '/Users/you', tempDirs: ['/tmp', '/private/tmp'], ...io, ...(n % 8 === 0 ? { cwdUnknown: true } : {}) }, dialect: 'posix' }
  const dialect = (['posix', 'ps', 'cmd'] as const)[Math.floor(n / 2) % 3] as 'posix' | 'ps' | 'cmd'
  return { ctx: { platform: 'win32', cwd: '/c/Users/Me/work/site', workspace: '/c/Users/Me/work/site', home: '/c/Users/Me', tempDirs: ['/c/Users/Me/AppData/Local/Temp', '/tmp'], ...io }, dialect }
}

describe.skipIf(!existsSync(exe))('the Rust guard against the TypeScript rules', () => {
  it(`agrees on ${total} random commands`, async () => {
    const child = spawn(exe, ['guard-eval'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
    // Not readline: it also breaks lines at U+2028, which an answer can hold.
    const pending: ((line: string) => void)[] = []
    let held = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d: string) => {
      held += d
      const parts = held.split(String.fromCharCode(10))
      held = parts.pop() ?? ''
      for (const l of parts) pending.shift()?.(l)
    })
    const ask = (req: unknown) =>
      new Promise<string>((resolve) => {
        pending.push(resolve)
        child.stdin.write(`${JSON.stringify(req)}\n`)
      })
    const r = rng(Number(process.env.GUARD_FUZZ_SEED ?? 20261109))
    const wrong: string[] = []
    const kinds: Record<string, number> = {}
    const batch = 2000
    for (let done = 0; done < total && wrong.length < 20; done += batch) {
      const jobs: Promise<void>[] = []
      for (let i = 0; i < Math.min(batch, total - done); i++) {
        const text = command(r)
        const { ctx, dialect } = contextFor(done + i)
        const { recorded, request } = replayRequest(text, ctx, dialect)
        const ts = judgeShell(text, recorded, 0, dialect)
        jobs.push(
          ask(request()).then((raw) => {
            const rust = JSON.parse(raw) as Record<string, unknown>
            const kind = rust.kind as string
            kinds[kind] = (kinds[kind] ?? 0) + 1
            if (kind === 'unsure') return
            const diff = sameVerdict(ts, rust)
            if (diff && wrong.length < 20) wrong.push(`${JSON.stringify(text)} [${dialect}${ctx.platform ? ' win32' : ''}] ${diff}`)
          })
        )
      }
      await Promise.all(jobs)
    }
    child.stdin.end()
    if (process.env.GUARD_FUZZ) process.stderr.write(`guard fuzz: ${JSON.stringify(kinds)}\n`)
    expect(wrong).toEqual([])
  }, 3_600_000)
})
