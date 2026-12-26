/** Keep a working caption legible when tools finish faster than someone can read it. */
export const WORKING_LINE_MIN_MS = 700
export const CODE_ACTIVITY_MIN_MS = 1200

export interface WorkingLineTiming {
  min?: number
  notBefore?: number | undefined
}

export interface HeldWorkingLine<T> {
  line: T
  since: number
}

export function holdWorkingLine<T>(
  prev: HeldWorkingLine<T> | null,
  next: T | null,
  now: number,
  label: (line: T) => string,
  same: (a: T, b: T) => boolean,
  { min = WORKING_LINE_MIN_MS, notBefore = 0 }: WorkingLineTiming = {}
): { held: HeldWorkingLine<T> | null; wakeAt?: number } {
  if (!prev) return { held: next ? { line: next, since: now } : null }
  if (next && label(next) === label(prev.line)) {
    return { held: same(prev.line, next) ? prev : { line: next, since: prev.since } }
  }
  const due = Math.max(prev.since + min, notBefore)
  if (now < due) return { held: prev, wakeAt: due }
  return { held: next ? { line: next, since: now } : null }
}
