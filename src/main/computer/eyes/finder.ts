/** Parts of the picture, from 0 to 1. */
export interface Box { x: number; y: number; w: number; h: number }
/** The text beside the wanted thing, and where it is. */
export interface Beside { text: string; box?: Box }

/** How the answer begins when it found two. */
export const SEVERAL = 'More than one thing fits'

export interface Ask {
  beside?: Beside
  /** The picture is a sheet of cut-out buttons, not a window. */
  icons?: boolean
  /** What the next steps will look for in the same picture. It may be looked
   *  up at once and answered from memory then. */
  next?: string[]
  signal?: AbortSignal
}

/** Says where something is in a picture of a window, and nothing else. It never
 *  acts. The caller has read the window's text first, so no picture of private
 *  things gets here, and every click goes through Helm's own checks. */
export interface Finder {
  /** It can answer right now. If not, nobody waits for it. */
  readonly up: boolean
  /** A call began, a call ended, Helm quits. */
  open(): void
  close(): void
  stop(): void
  /** The picture before there is a question. */
  prime(jpeg: string): Promise<boolean>
  /** What will probably be asked about that picture. The answer is remembered
   *  for `find`. A new guess ends the last one. */
  guess?(words: string, beside?: string): void
  /** Everything that fits. [] = not visible. undefined = no answer in time. */
  find(words: string, jpeg: string, ask?: Ask): Promise<Box[] | undefined>
}
