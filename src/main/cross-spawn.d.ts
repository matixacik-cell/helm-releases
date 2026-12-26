/** The part of `cross-spawn` 7 Helm uses (no @types/cross-spawn in the tree). */
declare module 'cross-spawn' {
  import type { ChildProcess, SpawnOptions } from 'node:child_process'
  export default function spawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess
}
