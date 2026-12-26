/**
 * A brain's program that updates itself is gone for a moment. Before a turn says a program is missing, Helm looks for
 * it again, quietly, for a few seconds. Every look finds the program afresh (never a path kept from before).
 */

/** How long a turn keeps looking for a missing program before it says so. */
export const PROGRAM_WAIT_MS = 15_000

/** The pauses between looks: quick at first, then every 2 seconds. */
const PAUSES_MS = [250, 500, 1_000, 2_000]

export function pauseBefore(look: number): number {
  return PAUSES_MS[Math.min(look, PAUSES_MS.length - 1)]!
}

/** The program was not there: not found on this computer, or its file was gone when Helm started it. */
export class ProgramMissingError extends Error {
  override readonly name = 'ProgramMissingError'
}

/** A spawn's own error for "no such file" (the file vanished between finding it and starting it). */
export function isSpawnMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException | null | undefined)?.code === 'ENOENT'
}

export interface ProgramWaitOptions {
  /** Default PROGRAM_WAIT_MS. 0 = look once. */
  waitMs?: number
  /** False once nobody needs it any more (the turn was stopped, the chat closed): stop looking. */
  still?: () => boolean
  /** Tests. */
  sleep?: (ms: number) => Promise<void>
}

/**
 * Runs `attempt` until the program is there. `attempt` returns null or throws ProgramMissingError when it is
 * not; any other error goes straight through. When the time is up (or `still()` says stop), the last miss is
 * what comes out: null, or that ProgramMissingError thrown.
 */
export async function whenProgramThere<T>(attempt: () => Promise<T | null> | T | null, o: ProgramWaitOptions = {}): Promise<T | null> {
  const waitMs = o.waitMs ?? PROGRAM_WAIT_MS
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  let waited = 0
  for (let look = 0; ; look++) {
    let miss: ProgramMissingError | undefined
    try {
      const found = await attempt()
      if (found !== null && found !== undefined) return found
    } catch (e) {
      if (!(e instanceof ProgramMissingError)) throw e
      miss = e
    }
    const pause = Math.min(pauseBefore(look), waitMs - waited)
    if (pause <= 0 || (o.still && !o.still())) {
      if (miss) throw miss
      return null
    }
    await sleep(pause)
    waited += pause
    if (o.still && !o.still()) {
      if (miss) throw miss
      return null
    }
  }
}
