/**
 * <userData>/update.log: the raw reason behind every update failure, kept small,
 * in a file a friend can find and send.
 */
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const MAX_BYTES = 256 * 1024

export interface UpdateLog {
  path: string
  write(line: string): void
}

export function createUpdateLog(path: string, now: () => Date = () => new Date()): UpdateLog {
  let last = ''
  return {
    path,
    write(line) {
      // The same failure every hour is one line, not hundreds.
      if (line === last) return
      last = line
      try {
        mkdirSync(dirname(path), { recursive: true })
        let size = 0
        try {
          size = statSync(path).size
        } catch {
          // no log yet
        }
        if (size > MAX_BYTES) writeFileSync(path, readFileSync(path, 'utf8').slice(-Math.floor(MAX_BYTES / 2)))
        appendFileSync(path, `${now().toISOString()} ${line}\n`)
      } catch {
        // a log must never break an update
      }
    }
  }
}
