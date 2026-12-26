/// <reference path="./cross-spawn.d.ts" />
/**
 * Start a connector's program by the name its maker gives it. On Windows `npx` is `npx.cmd`, which a plain
 * spawn cannot start ("not found"), so there it goes through cross-spawn, as in Claude Code and Pi.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import crossSpawn from 'cross-spawn'
import { IS_WIN } from './platform'

export function spawnProgram(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  return IS_WIN ? crossSpawn(command, args, options) : spawn(command, args, options)
}
