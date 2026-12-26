import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { BadCommandError } from '../../main/browser/commands'
import { judgeDotCommand } from '@shared/dot-gate'
import { DOT_NAME } from '@shared/edition'

const execute = promisify(execFile)
const MAX_OUTPUT = 48_000

// Share only the work folder between the browser's user and its terminal. The
// terminal has its own network and process namespaces and cannot read browser logins.
const ENTER = `set -eu
user="$1"; home="$2"; command="$3"
mount -t tmpfs -o mode=0700 tmpfs /mnt
mkdir /mnt/files
mount --bind "$home/files" /mnt/files
mount -t tmpfs -o mode=0711 tmpfs "$home"
mkdir "$home/files"
mount --bind /mnt/files "$home/files"
exec /usr/sbin/runuser -u "$user" -- env -i HOME="$home" USER="$user" LOGNAME="$user" PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8 /bin/sh -c 'cd "$HOME/files" && exec /bin/sh -c "$1"' helm-dot "$command"
`

export async function provisionTerminal(user: string, home: string): Promise<void> {
  await execute('sudo', ['-n', '-H', '-u', user, '--', '/bin/mkdir', '-p', `${home}/files`], { timeout: 5000 })
}

export async function runDotTerminal(
  user: string,
  home: string,
  input: unknown,
  ask: (card: { title: string; detail: string }, signal: AbortSignal) => Promise<boolean | string>,
  signal: AbortSignal
): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
  if (typeof input !== 'string' || !input.trim() || input.length > 12_000) throw new BadCommandError('Give one Linux command, up to 12,000 characters.')
  const card = judgeDotCommand(input) ?? (/\b(rm|rmdir|unlink|shred)\b|\bfind\b[^\n]*\s-delete\b/.test(input)
    ? { title: `Delete files on this ${DOT_NAME.Dot}’s computer?`, detail: input.slice(0, 1200) }
    : null)
  if (card && await ask(card, signal) !== true) throw new BadCommandError('The owner did not approve this command.')
  const args = ['-n', '--', '/usr/bin/timeout', '-k', '2s', '30s', '/usr/bin/unshare', '--mount', '--propagation', 'private',
    '--net', '--pid', '--fork', '--mount-proc', '--kill-child=SIGKILL', '--', '/bin/sh', '-c', ENTER, 'helm-dot', user, home, input]
  try {
    const { stdout, stderr } = await execute('sudo', args, { maxBuffer: MAX_OUTPUT, signal })
    return { stdout, stderr, exitCode: 0 }
  } catch (error) {
    if (signal.aborted) throw new BadCommandError('The turn was stopped.')
    const result = error as { stdout?: string; stderr?: string; code?: unknown }
    if (result.code === 124) throw new BadCommandError('The command ran for 30 seconds and was stopped.')
    if (result.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new BadCommandError('The command produced too much output. Limit its output and try again.')
    if (typeof result.code !== 'number') throw new BadCommandError(`The ${DOT_NAME.Dot}’s Linux terminal could not start.`)
    return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', exitCode: result.code }
  }
}
