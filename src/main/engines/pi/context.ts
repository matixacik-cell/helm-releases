/**
 * Starter context for a Pi chat: Helm's instructions + the project's own
 * CLAUDE.md (or AGENTS.md) (Pi's own context-file discovery is off via --no-context-files).
 *
 * A CLAUDE.md that only says `@AGENTS.md` (Claude Code's import syntax) would be
 * useless to Pi, so whole-line `@relative/path` imports inside the project are
 * inlined, one level deep.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { buildStarterContext } from '@shared/starter-note'

const MAX_FILE_BYTES = 64 * 1024

function readSmallFile(path: string): string | undefined {
  try {
    const st = statSync(path)
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return undefined
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

function insideDir(dir: string, file: string): boolean {
  try {
    const rel = relative(realpathSync(dir), realpathSync(file))
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  } catch {
    return false
  }
}

/** The project's CLAUDE.md (else AGENTS.md) with whole-line @imports inlined, or undefined if there is none. */
export function readProjectClaudeMd(projectDir: string): string | undefined {
  const main = readSmallFile(join(projectDir, 'CLAUDE.md')) ?? readSmallFile(join(projectDir, 'AGENTS.md'))
  if (main === undefined) return undefined
  return main
    .split('\n')
    .map((line) => {
      const m = /^\s*@(\S+)\s*$/.exec(line)
      if (!m || !m[1]) return line
      const target = resolve(projectDir, m[1])
      if (!insideDir(projectDir, target)) return line
      const imported = readSmallFile(target)
      return imported === undefined ? line : imported.trim()
    })
    .join('\n')
}

/** Helm's instructions (the user's file, else the default) + extra sections + the project's CLAUDE.md / AGENTS.md. */
export function buildPiSystemPrompt(projectDir: string, extra: readonly string[] = [], instructions?: string): string {
  return buildStarterContext(readProjectClaudeMd(projectDir), extra, instructions)
}
